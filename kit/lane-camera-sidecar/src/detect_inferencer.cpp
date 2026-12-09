// SPDX-License-Identifier: GPL-3.0-or-later
#include "detect_inferencer.h"

#include "nv12.h"

namespace {
const float kHalfH = 480.0f;   // rows of one half of the mosaic (the zones and the band are fractions of it)

// COCO classes that count as a vehicle here: bicycle, car, motorcycle, bus, truck.
bool is_vehicle(int c) { return c == 1 || c == 2 || c == 3 || c == 5 || c == 7; }

// A box found in one half, in mosaic pixels (0.1.35: the ROI rows are added back).
Detection to_mosaic(const Detection &d, const Frame &f, int half, int w, int h, int r0, int r1) {
    Detection m = d;
    const float hw = (float)(f.width / 2);
    m.x1 = d.x1 * hw / w + half * hw;
    m.x2 = d.x2 * hw / w + half * hw;
    m.y1 = r0 + d.y1 * (float)(r1 - r0) / h;
    m.y2 = r0 + d.y2 * (float)(r1 - r0) / h;
    return m;
}
}  // namespace

DetectInferencer::DetectInferencer(Detector &det, int size, float conf, float iou, const DetectRule &rule)
    : det_(det), w_(size), h_(rule.input_h > 0 ? rule.input_h : size), conf_(conf), iou_(iou), rule_(rule) {}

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

float DetectInferencer::bottom_frac(const Detection &d) const {
    const float row = rule_.roi_r0 + d.y2 * (float)(rule_.roi_r1 - rule_.roi_r0) / (float)h_;
    return row / kHalfH;
}

float DetectInferencer::height_rows(const Detection &d) const {
    return (d.y2 - d.y1) * (float)(rule_.roi_r1 - rule_.roi_r0) / (float)h_;
}

bool DetectInferencer::in_band(const Detection &d, int half) const {
    if (!is_vehicle(d.cls) || d.score < conf_) return false;
    const float bx = (d.x1 + d.x2) * 0.5f / (float)w_;   // bottom-centre, fraction of the width
    const std::vector<Point> &zone = half == 0 ? rule_.side_zone_left : rule_.side_zone_right;
    return in_zone(bx, bottom_frac(d), zone);
}

bool DetectInferencer::qualifies(const Detection &d, Blinker side) const {
    if (!is_vehicle(d.cls) || d.score < conf_) return false;
    if (height_rows(d) < rule_.min_h * kHalfH) return false;
    const float bx = (d.x1 + d.x2) * 0.5f / (float)w_;   // bottom-centre, fraction of the width
    const std::vector<Point> &zone = side == Blinker::Left ? rule_.zone_left : rule_.zone_right;
    return in_zone(bx, bottom_frac(d), zone);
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
        bool hit = false;
        nv12_roi_chw_into(f, rule_.rear_half, w_, h_, rule_.roi_r0, rule_.roi_r1, chw_);
        for (const Detection &d : det_.detect(chw_, w_, h_)) {
            if (qualifies(d, side)) {
                hit = true;
                if (d.score > rear_best) rear_best = d.score;
            }
            if (newest) v.detections.push_back(to_mosaic(d, f, rule_.rear_half, w_, h_, rule_.roi_r0, rule_.roi_r1));
        }
        if (hit) rear_hits++;
    }

    // side pictures: side-zone check on the half of the signalled side
    size_t side_hits = 0;
    double side_best = 0.0;
    for (size_t i = 0; i < sides.size(); ++i) {
        const Frame &f = *sides[i];
        const bool newest = i + 1 == sides.size();
        bool hit = false;
        // both halves of the side picture: the object's half says which camera (left or right) sees it;
        // the warning uses the signalled side's half only, the other half is for the position log
        for (int half = 0; half < 2; ++half) {
            nv12_roi_chw_into(f, half, w_, h_, rule_.roi_r0, rule_.roi_r1, chw_);
            for (const Detection &d : det_.detect(chw_, w_, h_)) {
                if (half == side_half && in_band(d, half)) {
                    hit = true;
                    if (d.score > side_best) side_best = d.score;
                }
                if (newest) v.side_detections.push_back(to_mosaic(d, f, half, w_, h_, rule_.roi_r0, rule_.roi_r1));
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

// 0.1.36: the per-picture checks of the rear and the side pictures (the same tests as infer(), one picture each).
bool DetectInferencer::rear_hit(const Frame &f, Blinker side, double *score) {
    if (score) *score = 0.0;
    if (side == Blinker::None || rule_.rear_half < 0 || rule_.rear_half > 1) return false;
    nv12_roi_chw_into(f, rule_.rear_half, w_, h_, rule_.roi_r0, rule_.roi_r1, chw_);
    bool hit = false;
    double best = 0.0;
    for (const Detection &d : det_.detect(chw_, w_, h_)) {
        if (!qualifies(d, side)) continue;
        hit = true;
        if (d.score > best) best = d.score;
    }
    if (score) *score = best;
    return hit;
}

bool DetectInferencer::side_hit(const Frame &f, Blinker side, double *score) {
    if (score) *score = 0.0;
    if (side == Blinker::None) return false;
    const int half = side == Blinker::Left ? 0 : 1;
    nv12_roi_chw_into(f, half, w_, h_, rule_.roi_r0, rule_.roi_r1, chw_);
    bool hit = false;
    double best = 0.0;
    for (const Detection &d : det_.detect(chw_, w_, h_)) {
        if (!in_band(d, half)) continue;
        hit = true;
        if (d.score > best) best = d.score;
    }
    if (score) *score = best;
    return hit;
}
