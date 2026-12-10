// SPDX-License-Identifier: GPL-3.0-or-later
// yolo_clip_test: the detector mode of the pipeline (LaneLogic picks, the YOLO detector, DetectInferencer's warning
// rule) on a recorder clip. Host only; needs the FFmpeg build and the ncnn build.
//   yolo_clip_test CLIP.ts MODEL_DIR size[xH] left|right [r0-r1] [stride] [pick_every] [phase]
// phase P: the kept pairs start at pair P (0 by default); used to check how much the start offset matters.
// pick_every: LaneLogic pick spacing in pictures (default 3 at 15 fps); set it to scale the picks with the stride.
// stride N: keep one picture pair in N (15 fps -> 15/N fps input); both pictures of a kept pair are fed.
// size: the square input (320), or WxH (320x128) for a rectangular ROI input; r0-r1: the rows of the half it covers
// (default 0-480; the ROI for 320x128 is 270-480). Only the square 640/320 models were run before 0.1.35.
// MODEL_DIR: a folder with model.ncnn.param and model.ncnn.bin (models/yolo11n_320_int8_ncnn for the car's model).
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include "detect_inferencer.h"
#include "ff_frame_decoder.h"
#include "inferencer.h"
#include "lane_logic.h"
#include "ncnn_detector.h"
#ifdef LCS_OPENVINO
#include "ov_detector.h"
#endif
#include <memory>
#include "pipeline.h"
#include "ts_demux.h"

int main(int argc, char **argv) {
    if (argc < 5) {
        std::fprintf(stderr, "usage: yolo_clip_test CLIP.ts MODEL_DIR size[xH] left|right [r0-r1]\n");
        return 2;
    }
    const Blinker side = std::strcmp(argv[4], "right") == 0 ? Blinker::Right : Blinker::Left;
    const int size = std::atoi(argv[3]);
    const char *xh = std::strchr(argv[3], 'x');
    const int H = xh ? std::atoi(xh + 1) : size;
    int roi0 = 0, roi1 = 480;
    if (argc > 5) std::sscanf(argv[5], "%d-%d", &roi0, &roi1);
    const size_t stride = argc > 6 ? static_cast<size_t>(std::atoi(argv[6])) : 1;
    const size_t pick_every = argc > 7 ? static_cast<size_t>(std::atoi(argv[7])) : 3;
    const size_t phase = argc > 8 ? static_cast<size_t>(std::atoi(argv[8])) : 0;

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
    std::printf("clip: %zu pictures, model %s (%d), side %s, stride %zu\n", pics.size(), argv[2], size, argv[4], stride);

    // A model folder whose name contains "_ov" is an OpenVINO IR (build with -DLCS_OPENVINO); others are ncnn.
    std::unique_ptr<Detector> det;
    std::string err;
#ifdef LCS_OPENVINO
    if (std::strstr(argv[2], "_ov") != nullptr) {
        auto ov = std::unique_ptr<OvDetector>(new OvDetector());
        if (!ov->open(argv[2], size, H, 0.25f, 0.45f, 4, &err)) {
            std::fprintf(stderr, "detector: %s\n", err.c_str());
            return 1;
        }
        det = std::move(ov);
    } else
#endif
    {
        auto nc = std::unique_ptr<NcnnDetector>(new NcnnDetector());
        if (!nc->open(argv[2], size, H, 0.25f, 0.45f, 4, &err)) {
            std::fprintf(stderr, "detector: %s\n", err.c_str());
            return 1;
        }
        det = std::move(nc);
    }
    FfFrameDecoder dec;
    if (!dec.open(&err, true, false)) {   // colour decode: nv12_half_chw_into reads the chroma planes
        std::fprintf(stderr, "decoder: %s\n", err.c_str());
        return 1;
    }
    DetectRule rule;
    rule.input_h = H;
    rule.roi_r0 = roi0;
    rule.roi_r1 = roi1;
    DetectInferencer engine(*det, size, 0.25f, 0.45f, rule);
    LogicConfig cfg;
    cfg.pick_every = pick_every;
    Pipeline pipe(cfg, dec, engine, false);   // detector mode: LaneLogic picks, then the detector
    pipe.set_control(true, side);

    size_t analyses = 0, warns = 0, decoded = 0, tagged = 0;
    double infer_ms = 0.0, decode_ms = 0.0;
    std::vector<std::string> warn_lines;
    for (size_t i = 0; i < pics.size(); ++i) {
        const DemuxPicture &p = pics[i];
        if (p.tag != 9 && p.tag != 10) continue;
        const size_t pidx = tagged++;
        if ((pidx / 2 + phase) % stride != 0) continue;
        const double t = static_cast<double>(i) / 30.0;
        const PipelineResult r = pipe.on_picture(p.tag, t, i, p.annexb, -1.0);
        if (!r.analysed) continue;
        ++analyses;
        decoded += r.decoded;
        infer_ms += r.infer_ms;
        decode_ms += r.decode_ms;
        if (r.verdict.warn) {
            ++warns;
            if (warn_lines.size() < 1000) {
                char line[120];
                std::snprintf(line, sizeof line, "  warn at %.2f s (pair %d, picture %zu)", t, p.tag, i);
                warn_lines.push_back(line);
            }
        }
    }
    std::printf("analyses %zu, decoded pictures %zu, mean decode %.1f ms, mean detector %.1f ms per analysis\n",
                analyses, decoded, analyses ? decode_ms / static_cast<double>(analyses) : 0.0,
                analyses ? infer_ms / static_cast<double>(analyses) : 0.0);
    std::printf("warnings %zu\n", warns);
    for (const std::string &l : warn_lines) std::printf("%s\n", l.c_str());
    return 0;
}
