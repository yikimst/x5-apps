// SPDX-License-Identifier: GPL-3.0-or-later
#include "detect_inferencer.h"

#include "nv12.h"

namespace {
// COCO classes that count as a vehicle here: bicycle, car, motorcycle, bus, truck.
bool is_vehicle(int c) { return c == 1 || c == 2 || c == 3 || c == 5 || c == 7; }

// Mosaic pixels of a box found in one half of a picture.
Detection to_mosaic(const Detection &d, const Frame &f, int half, float sx, float sy) {
    Detection m = d;
    m.x1 = d.x1 * sx + half * (f.width / 2);
    m.x2 = d.x2 * sx + half * (f.width / 2);
    m.y1 = d.y1 * sy;
    m.y2 = d.y2 * sy;
    return m;
}
}  // namespace

DetectInferencer::DetectInferencer(Detector &det, int size, float conf, float iou, const DetectRule &rule)
    : det_(det), size_(size), conf_(conf), iou_(iou), rule_(rule) {}

// Ray casting (even-odd rule).
bool DetectInferencer::in_zone(float x, float y, const std::vector<Point> &poly) const {
    bool inside = false;
    const size_t n = poly.size();
    for (size_t i = 0, j = n - 1; i < n; j = i++) {
        const Point &a = poly[i], &b = poly[j];
        if ((a.y > y) != (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
}

bool DetectInferencer::in_band(const Detection &d) const {
    if (!is_vehicle(d.cls) || d.score < conf_) return false;
    const float by = d.y2 / (float)size_;
    return by >= rule_.band_y1 && by <= rule_.band_y2;
}

bool DetectInferencer::qualifies(const Detection &d, Blinker side) const {
    if (!is_vehicle(d.cls) || d.score < conf_) return false;
    const float s = (float)size_;
    if (d.y2 - d.y1 < rule_.min_h * s) return false;
    const float bx = (d.x1 + d.x2) * 0.5f / s;   // bottom-centre, fractions of the input
    const float by = d.y2 / s;
    const std::vector<Point> &zone = side == Blinker::Left ? rule_.zone_left : rule_.zone_right;
    return in_zone(bx, by, zone);
}

Verdict DetectInferencer::infer(const std::vector<Frame> &frames, Blinker side) {
    Verdict v;
    if (side == Blinker::None || rule_.rear_half < 0 || rule_.rear_half > 1) return v;   // no signal or not mapped

    // frames are oldest first; the engine's inputs are picked by pair tag
    std::vector<const Frame *> rear, sides;
    for (const Frame &f : frames) {
        if (f.tag == rule_.rear_tag) rear.push_back(&f);
        if (f.tag == rule_.side_tag) sides.push_back(&f);
    }
    const size_t need = rule_.need_hits ? rule_.need_hits : 1;
    const int side_half = side == Blinker::Left ? 0 : 1;

    // rear pictures: zone check on the rear half
    size_t rear_hits = 0;
    double rear_best = 0.0;
    for (size_t i = 0; i < rear.size(); ++i) {
        const Frame &f = *rear[i];
        const bool newest = i + 1 == rear.size();
        const float sx = (float)(f.width / 2) / size_;
        const float sy = (float)f.height / size_;
        bool hit = false;
        nv12_half_chw_into(f, rule_.rear_half, size_, chw_);
        for (const Detection &d : det_.detect(chw_, size_)) {
            if (qualifies(d, side)) {
                hit = true;
                if (d.score > rear_best) rear_best = d.score;
            }
            if (newest) v.detections.push_back(to_mosaic(d, f, rule_.rear_half, sx, sy));
        }
        if (hit) rear_hits++;
    }

    // side pictures: band check on the half of the signalled side
    size_t side_hits = 0;
    double side_best = 0.0;
    for (size_t i = 0; i < sides.size(); ++i) {
        const Frame &f = *sides[i];
        const bool newest = i + 1 == sides.size();
        const float sx = (float)(f.width / 2) / size_;
        const float sy = (float)f.height / size_;
        bool hit = false;
        // both halves of the side picture: the object's half says which camera (left or right) sees it;
        // the warning uses the signalled side's half only, the other half is for the position log
        for (int half = 0; half < 2; ++half) {
            nv12_half_chw_into(f, half, size_, chw_);
            for (const Detection &d : det_.detect(chw_, size_)) {
                if (half == side_half && in_band(d)) {
                    hit = true;
                    if (d.score > side_best) side_best = d.score;
                }
                if (newest) v.side_detections.push_back(to_mosaic(d, f, half, sx, sy));
            }
        }
        if (hit) side_hits++;
    }

    const bool rear_warn = rear_hits >= need;
    const bool side_warn = side_hits >= need;
    v.warn = rear_warn || side_warn;
    double best = 0.0;
    if (rear_warn) best = rear_best;
    if (side_warn && side_best > best) best = side_best;
    if (v.warn) v.score = best;
    if (side == Blinker::Left) v.score_left = v.score;
    else v.score_right = v.score;
    return v;
}
