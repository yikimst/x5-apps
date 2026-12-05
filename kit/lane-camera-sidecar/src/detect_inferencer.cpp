// SPDX-License-Identifier: GPL-3.0-or-later
#include "detect_inferencer.h"

#include "nv12.h"

namespace {
// COCO classes that count as a vehicle here: bicycle, car, motorcycle, bus, truck.
bool is_vehicle(int c) { return c == 1 || c == 2 || c == 3 || c == 5 || c == 7; }
}  // namespace

DetectInferencer::DetectInferencer(Detector &det, int size, float conf, float iou, const DetectRule &rule,
                                   int left_half, int right_half)
    : det_(det), size_(size), conf_(conf), iou_(iou), rule_(rule), left_half_(left_half), right_half_(right_half) {}

bool DetectInferencer::qualifies(const Detection &d) const {
    if (!is_vehicle(d.cls) || d.score < conf_) return false;
    const float s = (float)size_;
    if (d.y2 - d.y1 < rule_.min_h * s) return false;
    const float cx = (d.x1 + d.x2) * 0.5f;
    return cx >= rule_.zone_x1 * s && cx <= rule_.zone_x2 * s &&
           d.y2 >= rule_.zone_y1 * s && d.y2 <= rule_.zone_y2 * s;
}

Verdict DetectInferencer::infer(const std::vector<Frame> &frames, Blinker side) {
    Verdict v;
    const int half = side == Blinker::Left ? left_half_ : side == Blinker::Right ? right_half_ : -1;
    if (half < 0 || half > 1 || frames.empty()) return v;   // side or half not known: no warning
    const size_t need = rule_.need_hits ? rule_.need_hits : 1;
    if (frames.size() < need) return v;

    size_t hits = 0;
    double best = 0.0;
    for (size_t i = 0; i < frames.size(); ++i) {
        const Frame &f = frames[i];
        const bool newest = i + 1 == frames.size();
        const float sx = (float)(f.width / 2) / size_;
        const float sy = (float)f.height / size_;
        std::vector<float> chw = nv12_half_chw(f, half, size_);
        bool hit = false;
        for (const Detection &d : det_.detect(chw, size_)) {
            if (qualifies(d)) {
                hit = true;
                if (d.score > best) best = d.score;
            }
            if (newest) {   // boxes of the newest picture, in mosaic pixels, for logs and tuning
                Detection m = d;
                m.x1 = d.x1 * sx + half * (f.width / 2);
                m.x2 = d.x2 * sx + half * (f.width / 2);
                m.y1 = d.y1 * sy;
                m.y2 = d.y2 * sy;
                v.detections.push_back(m);
            }
        }
        if (hit) hits++;
    }
    v.warn = hits >= need;
    if (v.warn) v.score = best;
    if (side == Blinker::Left) v.score_left = v.score;
    else v.score_right = v.score;
    return v;
}
