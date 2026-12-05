// SPDX-License-Identifier: GPL-3.0-or-later
// pipeline_test: feeds the pictures of a dump folder (clip_inspect --dump, names
// pic_<index>_tag<tag>.h264) to LaneLogic in stream order at 30 pictures/s, with the speed
// above the threshold and the left blinker on. Each Ready decision is decoded: the picks go
// through prepare_picture (recovery point SEI for intra pictures) and the host decoder.
// Host only; needs ffmpeg in PATH.
//
//   pipeline_test DIR          (dumped pictures, clip_inspect --dump)
//   pipeline_test FILE.ts      (a recorder clip, demuxed in order)
#include <algorithm>
#include <cstdio>
#include <dirent.h>
#include <map>
#include <string>
#include <vector>
#include "../src/pipeline.h"
#include "../src/ts_demux.h"
#include "../src/frame_decoder.h"
#include "../src/lane_logic.h"
#include "../src/motion_inferencer.h"

namespace {

class FfmpegPrepDecoder : public FrameDecoder {
public:
    FfmpegPrepDecoder(int w, int h) : w_(w), h_(h) {}
    bool decode(const std::vector<uint8_t> &annexb, Frame &out) override {
        // No showall: the SEI added by prepare_picture is what lets ffmpeg start on each intra picture.
        FILE *f = std::fopen("/tmp/pipeline_one.h264", "wb");
        if (!f) return false;
        std::fwrite(annexb.data(), 1, annexb.size(), f);
        std::fclose(f);
        FILE *p = popen("ffmpeg -v error -f h264 -i /tmp/pipeline_one.h264 -frames:v 1 -f rawvideo -pix_fmt nv12 -", "r");
        if (!p) return false;
        size_t need = (size_t)w_ * h_ * 3 / 2;
        out.width = w_;
        out.height = h_;
        out.nv12.assign(need, 0);
        size_t got = std::fread(out.nv12.data(), 1, need, p);
        int rc = pclose(p);
        return got == need && rc == 0;
    }
private:
    int w_, h_;
};

bool read_file(const std::string &path, std::vector<uint8_t> &out) {
    FILE *f = std::fopen(path.c_str(), "rb");
    if (!f) return false;
    uint8_t buf[65536];
    size_t r;
    while ((r = std::fread(buf, 1, sizeof buf, f)) > 0) out.insert(out.end(), buf, buf + r);
    std::fclose(f);
    return true;
}

}  // namespace

int main(int argc, char **argv) {
    if (argc != 2) { std::fprintf(stderr, "usage: pipeline_test DIR|FILE.ts\n"); return 2; }
    std::string input = argv[1];

    // one picture = (tag, index, Annex B bytes), in stream order; 30 pictures/s is assumed for the time
    struct Item { int tag; size_t index; std::vector<uint8_t> bytes; };
    std::vector<Item> items;
    if (input.size() > 3 && input.substr(input.size() - 3) == ".ts") {
        std::vector<uint8_t> ts;
        if (!read_file(input, ts)) { std::perror(input.c_str()); return 1; }
        for (DemuxPicture &p : demux_pictures(ts)) items.push_back({p.tag, p.index, std::move(p.annexb)});
    } else {
        std::map<size_t, std::pair<int, std::string>> pics;
        DIR *d = opendir(input.c_str());
        if (!d) { std::perror(input.c_str()); return 1; }
        while (struct dirent *e = readdir(d)) {
            unsigned long idx = 0; int tag = 0;
            if (std::sscanf(e->d_name, "pic_%lu_tag%d.h264", &idx, &tag) == 2)
                pics[(size_t)idx] = {tag, e->d_name};
        }
        closedir(d);
        for (const auto &kv : pics) {
            std::vector<uint8_t> in;
            if (!read_file(input + "/" + kv.second.second, in)) continue;
            items.push_back({kv.second.first, kv.first, std::move(in)});
        }
    }
    if (items.empty()) { std::fprintf(stderr, "no pictures\n"); return 1; }

    LogicConfig cfg;
    cfg.left_pair_tag = 10;
    cfg.right_pair_tag = 9;
    FfmpegPrepDecoder dec(1280, 480);
    MotionInferencer eng(4.0, -1);
    Pipeline pipe(cfg, dec, eng);
    pipe.set_control(true, Blinker::Left);

    size_t ready = 0, decoded = 0, failed = 0, picks_total = 0, warns = 0, inferred = 0;
    for (Item &it : items) {
        double t = (double)it.index / 30.0;
        PipelineResult r = pipe.on_picture(it.tag, t, it.index, std::move(it.bytes));
        if (r.phase == Phase::Ready) ready++;
        picks_total += r.picks;
        decoded += r.decoded;
        failed += r.picks - r.decoded;
        if (!r.analysed) continue;
        inferred++;
        if (r.verdict.warn) warns++;
        std::printf("score %.2f left %.2f right %.2f%s\n", r.verdict.score, r.verdict.score_left,
                    r.verdict.score_right, r.verdict.warn ? " WARN" : "");
    }
    std::printf("pictures %zu, ready %zu, picks %zu, decoded %zu, failed %zu, inferred %zu, warnings %zu\n",
                items.size(), ready, picks_total, decoded, failed, inferred, warns);
    return failed == 0 ? 0 : 1;
}
