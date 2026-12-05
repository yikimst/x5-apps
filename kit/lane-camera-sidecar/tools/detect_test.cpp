// SPDX-License-Identifier: GPL-3.0-or-later
// detect_test: wiring of the detect inferencer (host only).
//  - NV12 gray frame -> RGB halves: the value is what BT.601 limited range gives.
//  - a file-based detector returns the Ultralytics output of the left and right half
//    (f_015_L_out.bin, f_015_R_out.bin, 320x320 input); the boxes must come back in mosaic pixels.
//
//   detect_test LEFT_OUT.bin RIGHT_OUT.bin
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include "../src/detect_inferencer.h"
#include "../src/nv12.h"
#include "../src/yolo_decode.h"

static int failures = 0;
static void check(bool ok, const char *what) {
    std::printf("%s: %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) failures++;
}

// Returns the postprocessed output of each queued file in turn (one per half).
class FileDetector : public Detector {
public:
    explicit FileDetector(std::vector<std::vector<float>> outs) : outs_(std::move(outs)) {}
    std::vector<Detection> detect(const std::vector<float> &, int) override {
        const std::vector<float> &o = outs_[next_++ % outs_.size()];
        return yolo_decode(o.data(), 84, 2100, 80, 0.25f, 0.45f);
    }
private:
    std::vector<std::vector<float>> outs_;
    size_t next_ = 0;
};

static std::vector<float> load(const char *path) {
    std::vector<float> v(84 * 2100);
    FILE *f = std::fopen(path, "rb");
    if (!f || std::fread(v.data(), sizeof(float), v.size(), f) != v.size()) {
        std::fprintf(stderr, "cannot read %s\n", path);
        std::exit(1);
    }
    std::fclose(f);
    return v;
}

int main(int argc, char **argv) {
    if (argc != 3) { std::fprintf(stderr, "usage: detect_test LEFT_OUT.bin RIGHT_OUT.bin\n"); return 2; }

    // gray mosaic: Y 128, U 128, V 128 -> R = G = B = 1.164 * 112 = 130.4
    Frame gray;
    gray.width = 1280;
    gray.height = 480;
    gray.nv12.assign(1280 * 480 * 3 / 2, 128);
    std::vector<float> g = nv12_half_chw(gray, 1, 64);
    bool gray_ok = true;
    for (float v : g) if (std::fabs(v * 255.0f - 130.4f) > 1.0f) gray_ok = false;
    check(gray_ok, "NV12 gray -> RGB (BT.601 limited)");

    // detections: left car (320 px box 50.5..197.5 x 132..243.8) -> mosaic x 101..395; right car -> x 806..1191
    Frame f = gray;
    f.nv12.assign(1280 * 480 * 3 / 2, 128);
    FileDetector det({load(argv[1]), load(argv[2])});
    DetectInferencer eng(det, 320, 0.25f, 0.45f, -1);
    Verdict v = eng.infer({f}, Blinker::Left);
    check(v.detections.size() == 2, "two cars, one per half");
    if (v.detections.size() == 2) {
        const Detection &a = v.detections[0], &b = v.detections[1];
        check(std::fabs(a.x1 - 101.0f) < 2 && std::fabs(a.x2 - 395.0f) < 2 && a.x2 < 640, "left car in left half");
        check(std::fabs(b.x1 - 806.0f) < 2 && std::fabs(b.x2 - 1191.0f) < 2 && b.x1 >= 640, "right car in right half");
    }
    check(v.warn, "warn when a vehicle is in the region");
    check(std::fabs(v.score - 0.90f) < 0.02f, "score is the best vehicle score");

    FileDetector det2({load(argv[1]), load(argv[2])});
    DetectInferencer right_only(det2, 320, 0.25f, 0.45f, 1);
    Verdict r = right_only.infer({f}, Blinker::Right);
    check(r.warn && std::fabs(r.score - 0.85f) < 0.02f, "right region: warn from the right car only");

    std::printf(failures == 0 ? "detect_test: all checks passed\n" : "detect_test: %d check(s) failed\n", failures);
    return failures == 0 ? 0 : 1;
}
