// SPDX-License-Identifier: GPL-3.0-or-later
// detect_test: the warning rule of the detect inferencer (host only, no model file needed).
// The detector answers with one list of boxes per half: the first picture half is dark (Y 60)
// and the second bright (Y 200), so the detector can tell which half it is given.
#include <cmath>
#include <cstdio>
#include <vector>
#include "../src/detect_inferencer.h"
#include "../src/nv12.h"
#include "../src/yolo_decode.h"

static int failures = 0;
static void check(bool ok, const char *what) {
    std::printf("%s: %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) failures++;
}

// boxes[0] for the dark (left) half, boxes[1] for the bright (right) half
class HalfDetector : public Detector {
public:
    HalfDetector(std::vector<Detection> left, std::vector<Detection> right)
        : left_(std::move(left)), right_(std::move(right)) {}
    std::vector<Detection> detect(const std::vector<float> &chw, int, int) override {
        return chw[0] < 0.5f ? left_ : right_;   // R of the first pixel: dark half 60 -> low, bright 200 -> high
    }
private:
    std::vector<Detection> left_, right_;
};

static Detection box(int cls, float x1, float y1, float x2, float y2, float score) {
    Detection d;
    d.cls = cls; d.x1 = x1; d.y1 = y1; d.x2 = x2; d.y2 = y2; d.score = score;
    return d;
}

static Frame picture(int tag) {
    Frame f;
    f.width = 1280;
    f.height = 480;
    f.nv12.assign(1280 * 480 * 3 / 2, 128);
    for (int y = 0; y < 480; ++y)
        for (int x = 0; x < 1280; ++x)
            f.nv12[y * 1280 + x] = x < 640 ? 60 : 200;   // Y plane: left half dark, right half bright
    f.tag = tag;
    return f;
}

int main() {
    const int S = 640;
    DetectRule one;  one.need_hits = 1;
    DetectRule two;  two.need_hits = 2;

    // rear (tag 9), right half: car with bottom-centre inside the LEFT zone (0.125, 0.70)
    const Detection rear_left_car = box(2, 50, 328, 110, 448, 0.85f);
    // rear: car in the right zone (0.80, 0.70)
    const Detection rear_right_car = box(2, 480, 328, 540, 448, 0.80f);
    // rear: car above the zones (bottom at 0.30)
    const Detection rear_far = box(2, 50, 100, 110, 192, 0.90f);
    // rear: a person in the left zone (not a vehicle)
    const Detection rear_person = box(0, 50, 328, 110, 448, 0.90f);

    // side (tag 10): car whose bottom-centre is in the band (y 0.80), left and right halves
    const Detection side_left_car = box(2, 50, 300, 110, 512, 0.80f);    // bottom 0.80
    const Detection side_right_car = box(2, 480, 300, 540, 512, 0.80f);  // bottom 0.80
    const Detection side_above = box(2, 50, 100, 110, 320, 0.90f);       // bottom 0.50, above the band
    const Detection side_bottom = box(2, 50, 300, 110, 620, 0.90f);      // bottom 0.97, inside the band

    // ---- rear zone checks (pictures tag 9)
    HalfDetector rear_det({}, {rear_left_car});
    DetectInferencer eng_rear(rear_det, S, 0.25f, 0.45f, one);
    check(eng_rear.infer({picture(9)}, Blinker::Left).warn, "rear: car in the left zone warns for the left signal");
    check(!eng_rear.infer({picture(9)}, Blinker::Right).warn, "rear: left-zone car does not warn for the right signal");

    HalfDetector rear_det_r({}, {rear_right_car});
    DetectInferencer eng_rear_r(rear_det_r, S, 0.25f, 0.45f, one);
    check(eng_rear_r.infer({picture(9)}, Blinker::Right).warn, "rear: car in the right zone warns for the right signal");
    check(!eng_rear_r.infer({picture(9)}, Blinker::Left).warn, "rear: right-zone car does not warn for the left signal");

    HalfDetector far_det({}, {rear_far});
    DetectInferencer eng_far(far_det, S, 0.25f, 0.45f, one);
    check(!eng_far.infer({picture(9)}, Blinker::Left).warn, "rear: bottom above the zone does not warn");

    HalfDetector person_det({}, {rear_person});
    DetectInferencer eng_person(person_det, S, 0.25f, 0.45f, one);
    check(!eng_person.infer({picture(9)}, Blinker::Left).warn, "rear: a person does not warn");

    DetectInferencer eng_two(rear_det, S, 0.25f, 0.45f, two);
    check(!eng_two.infer({picture(9)}, Blinker::Left).warn, "rear need 2: one picture does not warn");
    check(eng_two.infer({picture(9), picture(9)}, Blinker::Left).warn, "rear need 2: two pictures warn");

    // ---- side band checks (pictures tag 10)
    HalfDetector side_det({side_left_car}, {});
    DetectInferencer eng_side(side_det, S, 0.25f, 0.45f, one);
    check(eng_side.infer({picture(10)}, Blinker::Left).warn, "side: car in the band (left half) warns for the left signal");
    check(!eng_side.infer({picture(10)}, Blinker::Right).warn, "side: left-half car does not warn for the right signal");

    HalfDetector side_det_r({}, {side_right_car});
    DetectInferencer eng_side_r(side_det_r, S, 0.25f, 0.45f, one);
    check(eng_side_r.infer({picture(10)}, Blinker::Right).warn, "side: car in the band (right half) warns for the right signal");
    check(!eng_side_r.infer({picture(10)}, Blinker::Left).warn, "side: right-half car does not warn for the left signal");

    HalfDetector above_det({side_above}, {});
    DetectInferencer eng_above(above_det, S, 0.25f, 0.45f, one);
    check(!eng_above.infer({picture(10)}, Blinker::Left).warn, "side: bottom above the band does not warn");

    HalfDetector bottom_det({side_bottom}, {});
    DetectInferencer eng_bottom(bottom_det, S, 0.25f, 0.45f, one);
    check(eng_bottom.infer({picture(10)}, Blinker::Left).warn, "side: bottom inside the band near the bottom edge warns");

    // either check warns: rear empty, side car in band
    HalfDetector none_rear_side({side_left_car}, {});
    DetectInferencer eng_either(none_rear_side, S, 0.25f, 0.45f, one);
    check(eng_either.infer({picture(9), picture(10)}, Blinker::Left).warn, "rear and side pictures together: side check warns");

    // ---- pair selection and logging
    check(!eng_side.infer({picture(9)}, Blinker::Left).warn, "tag 9 only: no side pictures, no side warning");
    Verdict vs = eng_side.infer({picture(9), picture(10)}, Blinker::Left);
    check(!vs.side_detections.empty(), "side boxes are logged");
    Verdict vm = eng_rear.infer({picture(9)}, Blinker::Left);
    check(vm.detections.size() == 1 && std::fabs(vm.detections[0].x1 - (50 + 640)) < 1e-3f,
          "rear box is mapped into the right half of the mosaic");

    // ---- no signal, unmapped
    check(!eng_rear.infer({picture(9), picture(10)}, Blinker::None).warn, "no turn signal: no warning");
    DetectRule unmapped = one;
    unmapped.rear_half = -1;
    DetectInferencer eng_u(rear_det, S, 0.25f, 0.45f, unmapped);
    check(!eng_u.infer({picture(9)}, Blinker::Left).warn, "unmapped rear half: rear check never warns");

    std::printf(failures == 0 ? "detect_test: all checks passed\n" : "detect_test: %d check(s) failed\n", failures);
    return failures == 0 ? 0 : 1;
}
