// SPDX-License-Identifier: GPL-3.0-or-later
// detect_test: wiring and warning rule of the detect inferencer (host only).
//  - NV12 gray frame -> RGB halves: the value is what BT.601 limited range gives.
//  - a file-based detector returns the Ultralytics output of one half (f_015_L_out.bin is the
//    left camera, f_015_R_out.bin the right one; 320x320 input). Boxes come back in mosaic pixels.
//  - the warning rule: side -> half, confidence, zone, minimum height, number of hitting pictures.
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

// Always returns the postprocessed output of one file (one camera half).
class FileDetector : public Detector {
public:
    explicit FileDetector(std::vector<float> out) : out_(std::move(out)) {}
    std::vector<Detection> detect(const std::vector<float> &, int) override {
        return yolo_decode(out_.data(), 84, 2100, 80, 0.25f, 0.45f);
    }
private:
    std::vector<float> out_;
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
    const std::vector<float> left_out = load(argv[1]), right_out = load(argv[2]);

    // gray mosaic: Y 128, U 128, V 128 -> R = G = B = 1.164 * 112 = 130.4
    Frame gray;
    gray.width = 1280;
    gray.height = 480;
    gray.nv12.assign(1280 * 480 * 3 / 2, 128);
    std::vector<float> g = nv12_half_chw(gray, 1, 64);
    bool gray_ok = true;
    for (float v : g) if (std::fabs(v * 255.0f - 130.4f) > 1.0f) gray_ok = false;
    check(gray_ok, "NV12 gray -> RGB (BT.601 limited)");

    const Frame f = gray;   // the picture content does not matter here: the detector is a file
    DetectRule one;  one.need_hits = 1;
    DetectRule two;  two.need_hits = 2;

    // left side: half 0 holds the left car (mosaic x 101..395, score 0.90)
    FileDetector left_det(left_out);
    DetectInferencer left_eng(left_det, 320, 0.25f, 0.45f, one, 0, 1);
    Verdict l = left_eng.infer({f}, Blinker::Left);
    check(l.detections.size() == 1, "left side: one box, from the left half");
    if (l.detections.size() == 1)
        check(std::fabs(l.detections[0].x1 - 101.0f) < 2 && std::fabs(l.detections[0].x2 - 395.0f) < 2 &&
              l.detections[0].x2 < 640, "left box is mapped into the left half of the mosaic");
    check(l.warn && std::fabs(l.score_left - 0.90f) < 0.02f, "left side: warn with the left car's score");

    // need_hits 2: one picture is not enough, two are
    DetectInferencer two_eng(left_det, 320, 0.25f, 0.45f, two, 0, 1);
    check(!two_eng.infer({f}, Blinker::Left).warn, "need 2 hits: one picture does not warn");
    check(two_eng.infer({f, f}, Blinker::Left).warn, "need 2 hits: two pictures warn");

    // right side: half 1 holds the right car (mosaic x 806..1191, score 0.85)
    FileDetector right_det(right_out);
    DetectInferencer right_eng(right_det, 320, 0.25f, 0.45f, one, 0, 1);
    Verdict r = right_eng.infer({f}, Blinker::Right);
    check(r.warn && std::fabs(r.score_right - 0.85f) < 0.02f, "right side: warn from the right car only");

    // side not mapped yet (-1): never warns, even with a car in view
    DetectInferencer unmapped(left_det, 320, 0.25f, 0.45f, one, -1, -1);
    check(!unmapped.infer({f}, Blinker::Left).warn, "unmapped half never warns");

    // no turn signal: no analysis
    check(!left_eng.infer({f}, Blinker::None).warn, "no blinker: no warning");

    // zone: the car's bottom edge is at x 0.39 of the input width, so a zone to the left of it misses it
    DetectRule zone_left = one;
    zone_left.zone_x2 = 0.2f;
    DetectInferencer zone_eng(left_det, 320, 0.25f, 0.45f, zone_left, 0, 1);
    check(!zone_eng.infer({f}, Blinker::Left).warn, "zone: car outside the zone does not warn");

    // minimum height: the car is about 0.35 of the input height
    DetectRule tall = one;
    tall.min_h = 0.9f;
    DetectInferencer tall_eng(left_det, 320, 0.25f, 0.45f, tall, 0, 1);
    check(!tall_eng.infer({f}, Blinker::Left).warn, "min height: a small box does not warn");

    std::printf(failures == 0 ? "detect_test: all checks passed\n" : "detect_test: %d check(s) failed\n", failures);
    return failures == 0 ? 0 : 1;
}
