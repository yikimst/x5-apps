// SPDX-License-Identifier: GPL-3.0-or-later
// yolo_worker_test: runs the sidecar's two pair workers (src/yolo_worker.*) on a recorder clip, paced in real time
// (clip second = wall second). Host only; needs the FFmpeg and ncnn builds.
//   yolo_worker_test CLIP.ts MODEL_DIR left|right activate_s
// activate_s: the clip second at which the UI asks for detection (the backlog is the 1 s before it).
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

#include "detect_inferencer.h"
#include "ff_frame_decoder.h"
#include "input_state.h"
#include "ncnn_detector.h"
#include "ts_demux.h"
#include "yolo_worker.h"

static double wall() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

int main(int argc, char **argv) {
    if (argc < 5) {
        std::fprintf(stderr, "usage: yolo_worker_test CLIP.ts MODEL_DIR left|right activate_s\n");
        return 2;
    }
    const Blinker side = std::strcmp(argv[3], "right") == 0 ? Blinker::Right : Blinker::Left;
    const double activate_s = std::atof(argv[4]);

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

    NcnnDetector det[2];
    FfFrameDecoder dec[2];
    std::string err;
    for (int p = 0; p < 2; ++p) {
        if (!det[p].open(argv[2], 320, 160, 0.25f, 0.45f, 1, &err)) {
            std::fprintf(stderr, "detector: %s\n", err.c_str());
            return 1;
        }
        if (!dec[p].open(&err, true, false)) {   // colour, as the sidecar
            std::fprintf(stderr, "decoder: %s\n", err.c_str());
            return 1;
        }
    }
    DetectRule rule;
    rule.input_h = 160;
    rule.roi_r0 = 240;
    rule.roi_r1 = 480;
    DetectInferencer eng[2] = {DetectInferencer(det[0], 320, 0.25f, 0.45f, rule),
                               DetectInferencer(det[1], 320, 0.25f, 0.45f, rule)};

    InputState input;
    ResultQueue results;
    YoloPairWorker w_rear(0, -1, dec[0], eng[0], input, results);
    YoloPairWorker w_side(1, -1, dec[1], eng[1], input, results);
    std::thread tr([&w_rear]() { w_rear.run(); });
    std::thread ts_([&w_side]() { w_side.run(); });
    tr.detach();
    ts_.detach();

    std::atomic<bool> done(false);
    std::vector<std::string> lines;
    std::thread collector([&]() {
        const double start = wall();
        while (!done.load() || true) {
            SampleResult r;
            if (!results.pop(r, 100)) {
                if (done.load()) break;
                continue;
            }
            char line[160];
            std::snprintf(line, sizeof line, "%7.2f s  %s  %s  score %.2f  decode %.0f ms (%s)  infer %.1f ms",
                          r.t_s - start, r.pair == 0 ? "rear" : "side", r.hit ? "HIT " : "-   ", r.score, r.decode_ms,
                          r.decoded ? "ok" : "no", r.infer_ms);
            lines.push_back(line);
        }
    });

    // feed: every third picture of each pair (kSampleEvery), paced by the clip's time (picture i at i/30 s)
    const double start = wall();
    size_t cnt[2] = {0, 0};
    bool activated = false;
    unsigned long samples = 0;
    for (size_t i = 0; i < pics.size(); ++i) {
        const DemuxPicture &p = pics[i];
        if (p.tag != 9 && p.tag != 10) continue;
        const double t_clip = static_cast<double>(i) / 30.0;
        if (!activated && t_clip >= activate_s) {
            input.update(true, side, wall());
            activated = true;
            std::printf("request on at clip %.2f s\n", t_clip);
        }
        std::this_thread::sleep_until(std::chrono::steady_clock::time_point(
            std::chrono::duration_cast<std::chrono::steady_clock::duration>(std::chrono::duration<double>(start + t_clip))));
        if (activated) input.update(true, side, wall());   // the UI keeps asking (the control is stale after 1 s)
        const int k = p.tag == 9 ? 0 : 1;
        const size_t n = cnt[k]++;
        if (n % kSampleEvery != 0) continue;
        SampleJob job{wall(), i, p.annexb};
        (k == 0 ? w_rear : w_side).push(std::move(job));
        ++samples;
    }
    std::this_thread::sleep_for(std::chrono::seconds(2));   // let the queues drain
    done = true;
    collector.join();

    std::printf("samples %lu, results %zu\n", samples, lines.size());
    for (const std::string &l : lines) std::printf("%s\n", l.c_str());
    std::printf("dropped: rear %lu, side %lu\n", w_rear.dropped(), w_side.dropped());
    std::fflush(stdout);
    std::_Exit(0);
}
