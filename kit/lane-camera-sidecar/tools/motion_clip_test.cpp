// SPDX-License-Identifier: GPL-3.0-or-later
// motion_clip_test: the sidecar's motion check (0.1.31 path: one pipeline per recorder pair, each with its own
// FFmpeg decoder, joined by PairCombiner) on a recorder clip. Host only; needs the FFmpeg build (LCS_FFMPEG).
//   motion_clip_test CLIP.ts SPEEDS.txt left|right
// SPEEDS.txt: lines "t_s km_h" (the car speed by time; the last value before t is used).
// Picture time = position in the clip / 30 s (the two pairs interleave at ~15 pictures/s each).
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <utility>
#include <vector>
#include "ff_frame_decoder.h"
#include "inferencer.h"
#include "lane_logic.h"
#include "motion_flow.h"
#include "pair_verdict.h"
#include "pipeline.h"
#include "ts_demux.h"

namespace {
class NullInferencer : public Inferencer {
public:
    Verdict infer(const std::vector<Frame> &, Blinker) override { return Verdict(); }
};

double speed_at(const std::vector<std::pair<double, double>> &sp, double t) {
    double v = -1.0;
    for (const auto &p : sp) {
        if (p.first > t) break;
        v = p.second;
    }
    return v;
}
}  // namespace

int main(int argc, char **argv) {
    if (argc < 4) {
        std::fprintf(stderr, "usage: motion_clip_test CLIP.ts SPEEDS.txt left|right\n");
        return 2;
    }
    const Blinker side = std::strcmp(argv[3], "right") == 0 ? Blinker::Right : Blinker::Left;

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
    std::vector<std::pair<double, double>> sp;
    if (FILE *g = std::fopen(argv[2], "r")) {
        double t, k;
        while (std::fscanf(g, "%lf %lf", &t, &k) == 2) sp.push_back({t, k});
        std::fclose(g);
    }

    const std::vector<DemuxPicture> pics = demux_pictures(ts);
    std::printf("clip %s: %zu pictures, side %s, %zu speed points\n", argv[1], pics.size(), argv[3], sp.size());

    FfFrameDecoder dec_rear, dec_side;
    std::string err;
    if (!dec_rear.open(&err, true, true) || !dec_side.open(&err, true, true)) {
        std::fprintf(stderr, "decoder: %s\n", err.c_str());
        return 1;
    }
    NullInferencer engine;
    LogicConfig cfg;
    Pipeline pipe_rear(cfg, dec_rear, engine, true);
    Pipeline pipe_side(cfg, dec_side, engine, true);
    pipe_rear.set_pair(9);
    pipe_side.set_pair(10);
    pipe_rear.set_control(true, side);
    pipe_side.set_control(true, side);
    PairCombiner combiner;

    size_t analyses = 0, warns = 0, decoded = 0, picks = 0;
    double decode_ms = 0.0, skip_sum = 0.0;
    struct Bucket { size_t n = 0, warn = 0; double skip = 0.0; };
    std::map<int, Bucket> by_speed;   // 10 km/h buckets
    std::vector<std::string> warn_lines;

    for (size_t i = 0; i < pics.size(); ++i) {
        const DemuxPicture &p = pics[i];
        if (p.tag != 9 && p.tag != 10) continue;
        const double t = static_cast<double>(i) / 30.0;
        const double kmh = speed_at(sp, t);
        Pipeline &pipe = p.tag == 9 ? pipe_rear : pipe_side;
        const PipelineResult r = pipe.on_picture(p.tag, t, i, p.annexb, kmh);
        if (!r.analysed) continue;
        const PairCombiner::Joined j = combiner.report(p.tag == 9 ? 0 : 1, r.motion, t, side);
        ++analyses;
        picks += r.picks;
        decoded += r.decoded;
        decode_ms += r.decode_ms;
        const double samples = j.v.samples > 0 ? static_cast<double>(j.v.samples) : 1.0;
        const double skip = static_cast<double>(j.v.no_compare) / samples;
        skip_sum += skip;
        const int bucket = kmh < 0.0 ? -10 : static_cast<int>(kmh / 10.0) * 10;
        Bucket &b = by_speed[bucket];
        ++b.n;
        b.skip += skip;
        if (j.v.warn) {
            ++warns;
            ++b.warn;
            if (warn_lines.size() < 12) {
                char line[160];
                std::snprintf(line, sizeof line, "  warn at %.2f s, speed %.0f km/h, flags rear %d side %d, score %.2f",
                              t, kmh, j.v.flags_rear, j.v.flags_side, j.v.score);
                warn_lines.push_back(line);
            }
        }
    }

    std::printf("analyses %zu, picks %zu, decoded %zu, mean decode %.1f ms per analysis\n", analyses, picks, decoded,
                analyses ? decode_ms / static_cast<double>(analyses) : 0.0);
    std::printf("mean skip share in the 2 s window %.2f, warnings %zu\n", analyses ? skip_sum / analyses : 0.0, warns);
    std::printf("by speed (km/h):\n");
    for (const auto &kv : by_speed) {
        const Bucket &b = kv.second;
        if (kv.first < 0) std::printf("  unknown: analyses %zu, skip %.2f, warn %zu\n", b.n, b.skip / b.n, b.warn);
        else std::printf("  %3d-%3d: analyses %5zu, skip %.2f, warn %zu\n", kv.first, kv.first + 9, b.n, b.skip / b.n, b.warn);
    }
    for (const std::string &l : warn_lines) std::printf("%s\n", l.c_str());
    return 0;
}
