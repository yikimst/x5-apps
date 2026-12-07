// SPDX-License-Identifier: GPL-3.0-or-later
// relative_motion_test: side-camera motion test WITHOUT a speed model (experiment, host only, not in the build).
// Each textured block of the zone is matched to the previous side picture of the same camera (integer search on
// a half-resolution image). A block whose motion differs from the median motion of its neighbours is flagged, so
// the road's own motion (any speed, any scale) cancels out. Needs the FFmpeg build (LCS_FFMPEG).
//   relative_motion_test CLIP.ts left|right [gt=1-3,15-20] [thr=4] [nb=2] [rx=24] [ry=6]
// gt: seconds with a known vehicle in the zone (ground truth from the user's own viewing).
// thr: residual (half-resolution pixels) that flags a block; nb: flagged blocks that make a flagged frame.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <utility>
#include <vector>
#include "ff_frame_decoder.h"
#include "ts_demux.h"

namespace {
// Zone polygons, fractions of the 640x640 square (as motion_flow.cpp); the square is stretched to 480 rows.
const double kZone[2][5][2] = {
    {{0.0024, 0.6391}, {0.2422, 0.5683}, {0.4223, 0.5723}, {0.3994, 0.5908}, {0.0000, 0.9518}},
    {{0.5849, 0.5796}, {0.7416, 0.5748}, {0.9994, 0.6519}, {0.9994, 0.9992}, {0.9494, 0.9992}},
};
const int kW = 320, kH = 240;   // half-resolution half image (640x480 downsampled by 2)
const int kB = 16;              // block size (half-resolution pixels)
const int kGW = kW / kB, kGH = kH / kB;

bool inside(const double poly[5][2], double x, double y) {
    bool in = false;
    for (int i = 0, j = 4; i < 5; j = i++) {
        const bool cross = (poly[i][1] > y) != (poly[j][1] > y);
        if (cross && x < (poly[j][0] - poly[i][0]) * (y - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) in = !in;
    }
    return in;
}

struct Blk {
    bool in_zone = false;   // block centre inside the zone polygon
    bool tex = false;       // enough texture in the previous picture
    bool ok = false;        // matched with a low error
    int dx = 0, dy = 0;
    double err = 0.0;       // mean absolute difference at the best shift
};

// Half-resolution Y of one half of the mosaic (640x480 -> 320x240, 2x2 mean).
std::vector<uint8_t> half_image(const std::vector<uint8_t> &nv12, int width, int half) {
    std::vector<uint8_t> out(kW * kH);
    const int base = half * 640;
    for (int y = 0; y < kH; ++y)
        for (int x = 0; x < kW; ++x) {
            const int s = (2 * y) * width + base + 2 * x;
            const int v = nv12[s] + nv12[s + 1] + nv12[s + width] + nv12[s + width + 1];
            out[y * kW + x] = static_cast<uint8_t>((v + 2) / 4);
        }
    return out;
}

void block_stats(const std::vector<uint8_t> &img, int bx, int by, double &mean, double &sd) {
    double s = 0.0, s2 = 0.0;
    for (int y = 0; y < kB; ++y)
        for (int x = 0; x < kB; ++x) {
            const double v = img[(by + y) * kW + bx + x];
            s += v;
            s2 += v * v;
        }
    const double n = kB * kB;
    mean = s / n;
    sd = std::sqrt(std::max(0.0, s2 / n - mean * mean));
}

// Blocks of the current image matched to the previous image (block (i,j) at (16i, 16j)).
std::vector<Blk> match(const std::vector<uint8_t> &prev, const std::vector<uint8_t> &cur, int zone, int rx, int ry,
                       double min_sd, double max_err) {
    std::vector<Blk> out(kGW * kGH);
    for (int j = 0; j < kGH; ++j)
        for (int i = 0; i < kGW; ++i) {
            Blk &b = out[j * kGW + i];
            const double cx = (i * kB + kB / 2 + 0.5) / kW, cy = (j * kB + kB / 2 + 0.5) / kH;
            b.in_zone = inside(kZone[zone], cx, cy);
            if (!b.in_zone) continue;
            const int x0 = i * kB, y0 = j * kB;
            double mean, sd;
            block_stats(prev, x0, y0, mean, sd);
            b.tex = sd >= min_sd;
            if (!b.tex) continue;
            double best = -1.0;
            int bdx = 0, bdy = 0;
            for (int dy = -ry; dy <= ry; ++dy) {
                if (y0 + dy < 0 || y0 + dy + kB > kH) continue;
                for (int dx = -rx; dx <= rx; ++dx) {
                    if (x0 + dx < 0 || x0 + dx + kB > kW) continue;
                    double acc = 0.0;
                    for (int y = 0; y < kB; ++y) {
                        const uint8_t *p = &prev[(y0 + y) * kW + x0];
                        const uint8_t *c = &cur[(y0 + dy + y) * kW + x0 + dx];
                        for (int x = 0; x < kB; ++x) acc += std::abs(static_cast<int>(p[x]) - static_cast<int>(c[x]));
                    }
                    if (best < 0.0 || acc < best) {
                        best = acc;
                        bdx = dx;
                        bdy = dy;
                    }
                }
            }
            if (best < 0.0) continue;
            b.dx = bdx;
            b.dy = bdy;
            b.err = best / (kB * kB);
            b.ok = b.err <= max_err;
        }
    return out;
}

// Flags: blocks whose shift differs from the median shift of the valid neighbours (radius 2 blocks).
int flagged(const std::vector<Blk> &g, int thr, int &valid_out) {
    int flags = 0, valid = 0;
    for (int j = 0; j < kGH; ++j)
        for (int i = 0; i < kGW; ++i) {
            const Blk &b = g[j * kGW + i];
            if (!b.ok) continue;
            ++valid;
            std::vector<int> nx, ny;
            for (int q = std::max(0, j - 2); q <= std::min(kGH - 1, j + 2); ++q)
                for (int p = std::max(0, i - 2); p <= std::min(kGW - 1, i + 2); ++p) {
                    if (p == i && q == j) continue;
                    const Blk &n = g[q * kGW + p];
                    if (n.ok) {
                        nx.push_back(n.dx);
                        ny.push_back(n.dy);
                    }
                }
            if (nx.size() < 4) continue;
            std::nth_element(nx.begin(), nx.begin() + nx.size() / 2, nx.end());
            std::nth_element(ny.begin(), ny.begin() + ny.size() / 2, ny.end());
            const int mx = nx[nx.size() / 2], my = ny[ny.size() / 2];
            const int res = std::max(std::abs(b.dx - mx), std::abs(b.dy - my));
            if (res >= thr) ++flags;
        }
    valid_out = valid;
    return flags;
}

// Area under the ROC curve of score for positives (in GT) against negatives.
double auc(const std::vector<double> &pos, const std::vector<double> &neg) {
    if (pos.empty() || neg.empty()) return -1.0;
    double s = 0.0;
    for (double p : pos)
        for (double n : neg) s += p > n ? 1.0 : (p == n ? 0.5 : 0.0);
    return s / (static_cast<double>(pos.size()) * static_cast<double>(neg.size()));
}

std::vector<std::pair<double, double>> parse_gt(const std::string &s) {
    std::vector<std::pair<double, double>> out;
    size_t pos = 0;
    while (pos < s.size()) {
        const size_t comma = s.find(',', pos);
        const std::string part = s.substr(pos, comma == std::string::npos ? std::string::npos : comma - pos);
        const size_t dash = part.find('-');
        if (dash != std::string::npos) out.push_back({std::atof(part.substr(0, dash).c_str()), std::atof(part.substr(dash + 1).c_str())});
        if (comma == std::string::npos) break;
        pos = comma + 1;
    }
    return out;
}
}  // namespace

int main(int argc, char **argv) {
    if (argc < 3) {
        std::fprintf(stderr, "usage: relative_motion_test CLIP.ts left|right [gt=1-3,15-20] [thr=4] [nb=2] [rx=24] [ry=6]\n");
        return 2;
    }
    const int zone = std::strcmp(argv[2], "right") == 0 ? 1 : 0;
    std::string gt_s;
    int thr = 4, nb = 2, rx = 24, ry = 6;
    for (int a = 3; a < argc; ++a) {
        if (!std::strncmp(argv[a], "gt=", 3)) gt_s = argv[a] + 3;
        else if (!std::strncmp(argv[a], "thr=", 4)) thr = std::atoi(argv[a] + 4);
        else if (!std::strncmp(argv[a], "nb=", 3)) nb = std::atoi(argv[a] + 3);
        else if (!std::strncmp(argv[a], "rx=", 3)) rx = std::atoi(argv[a] + 3);
        else if (!std::strncmp(argv[a], "ry=", 3)) ry = std::atoi(argv[a] + 3);
    }
    const auto gt = parse_gt(gt_s);

    std::vector<uint8_t> ts;
    if (FILE *f = std::fopen(argv[1], "rb")) {
        uint8_t buf[65536];
        size_t n;
        while ((n = std::fread(buf, 1, sizeof buf, f)) > 0) ts.insert(ts.end(), buf, buf + n);
        std::fclose(f);
    } else {
        std::fprintf(stderr, "cannot read %s\n", argv[1]);
        return 1;
    }
    const std::vector<DemuxPicture> pics = demux_pictures(ts);
    FfFrameDecoder dec;
    std::string err;
    if (!dec.open(&err, true, true)) {
        std::fprintf(stderr, "decoder: %s\n", err.c_str());
        return 1;
    }

    // side pictures (tag 10) in order; the zone's camera is the half of the mosaic with the same index
    std::vector<double> times, score;
    std::vector<int> valid;
    std::vector<uint8_t> prev;
    int k = 0, fails = 0;
    // both pairs go through the one decoder: a decoder fed one pair alone fails on most of its pictures
    // (frame_num gaps), see the README 0.1.32 note; only the side pictures are analysed
    for (const DemuxPicture &p : pics) {
        if (p.tag != 9 && p.tag != 10) continue;
        Frame fr;
        const bool ok = dec.decode(p.annexb, fr);
        if (p.tag != 10) continue;
        if (!ok) {
            ++fails;
            continue;
        }
        const std::vector<uint8_t> cur = half_image(fr.nv12, fr.width, zone);
        const double t = static_cast<double>(k) / 15.0;
        if (!prev.empty()) {
            const std::vector<Blk> g = match(prev, cur, zone, rx, ry, 6.0, 10.0);
            int v = 0;
            const int f = flagged(g, thr, v);
            times.push_back(t);
            score.push_back(static_cast<double>(f));
            valid.push_back(v);
        }
        prev = cur;
        ++k;
    }
    std::printf("clip %s side %s: %d side pictures, %d decode failures, %zu analysed frames, thr %d nb %d rx %d ry %d\n",
                argv[1], argv[2], k, fails, times.size(), thr, nb, rx, ry);

    // per second: mean/max flags, flagged frames, mean valid blocks
    const int secs = times.empty() ? 0 : static_cast<int>(times.back()) + 1;
    for (int s = 0; s < secs; ++s) {
        double sum = 0.0, mx = 0.0, vs = 0.0;
        int n = 0, fl = 0;
        for (size_t i = 0; i < times.size(); ++i) {
            if (static_cast<int>(times[i]) != s) continue;
            sum += score[i];
            mx = std::max(mx, score[i]);
            vs += valid[i];
            fl += score[i] >= nb;
            ++n;
        }
        bool in_gt = false;
        for (const auto &w : gt) in_gt = in_gt || (s + 0.5 >= w.first && s + 0.5 <= w.second);
        if (n) std::printf("  %2d s%s: frames %2d, mean flags %5.2f, max %3.0f, flagged frames %2d, valid blocks %5.1f\n", s,
                           in_gt ? " [GT]" : "    ", n, sum / n, mx, fl, vs / n);
    }

    // warning rule as in the sidecar: >= 3 flagged frames in the trailing 2 s
    int warns = 0;
    std::vector<double> pos, neg;
    for (size_t i = 0; i < times.size(); ++i) {
        int c = 0;
        for (size_t j = 0; j <= i; ++j)
            if (times[j] > times[i] - 2.0 && score[j] >= nb) ++c;
        if (c >= 3) ++warns;
        bool in_gt = false;
        for (const auto &w : gt) in_gt = in_gt || (times[i] >= w.first && times[i] <= w.second);
        (in_gt ? pos : neg).push_back(score[i]);
    }
    std::printf("warning frames %d of %zu; AUC of flags (GT vs not) %.3f (GT frames %zu, other %zu)\n", warns, times.size(),
                auc(pos, neg), pos.size(), neg.size());
    return 0;
}
