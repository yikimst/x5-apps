// SPDX-License-Identifier: GPL-3.0-or-later
#include "detect_inferencer.h"

#include "nv12.h"

namespace {
// COCO classes that count as a vehicle here: bicycle, car, motorcycle, bus, truck.
bool is_vehicle(int c) { return c == 1 || c == 2 || c == 3 || c == 5 || c == 7; }
}  // namespace

DetectInferencer::DetectInferencer(Detector &det, int size, float conf, float iou, int region)
    : det_(det), size_(size), conf_(conf), iou_(iou), region_(region) {}

Verdict DetectInferencer::infer(const std::vector<Frame> &frames, Blinker) {
    Verdict v;
    if (frames.empty()) return v;
    const Frame &f = frames.back();   // newest picture only
    const float sx = (float)(f.width / 2) / size_;
    const float sy = (float)f.height / size_;
    for (int half = 0; half < 2; ++half) {
        std::vector<float> chw = nv12_half_chw(f, half, size_);
        for (const Detection &d : det_.detect(chw, size_)) {
            Detection m = d;
            m.x1 = d.x1 * sx + half * (f.width / 2);
            m.x2 = d.x2 * sx + half * (f.width / 2);
            m.y1 = d.y1 * sy;
            m.y2 = d.y2 * sy;
            v.detections.push_back(m);
            bool in_region = region_ < 0 || region_ == half;
            if (in_region && is_vehicle(d.cls) && d.score >= conf_) {
                v.warn = true;
                if (d.score > v.score) v.score = d.score;
            }
        }
    }
    v.score_left = v.score_right = v.score;   // per-half scores are not used by this engine
    return v;
}
