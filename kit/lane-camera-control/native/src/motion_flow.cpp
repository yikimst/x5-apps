// SPDX-License-Identifier: GPL-3.0-or-later
#include "motion_flow.h"

#include <algorithm>
#include <cmath>

namespace {
// Zone polygons, fractions of the 640x640 square (the same as detect_inferencer.cpp).
const double kZonePts[2][5][2] = {
    {{0.0024, 0.6391}, {0.2422, 0.5683}, {0.4223, 0.5723}, {0.3994, 0.5908}, {0.0000, 0.9518}},
    {{0.5849, 0.5796}, {0.7416, 0.5748}, {0.9994, 0.6519}, {0.9994, 0.9992}, {0.9494, 0.9992}},
};
const int kHalfW = 640, kHalfH = 480, kSquare = 640;
const int kMinOverlap = 40;     // a shift that leaves fewer columns to compare is not used
const int kWindow = 3;          // search +-3 columns around the expected shift
const double kDtMin = 0.05, kDtMax = 1.0;   // the sample interval is clamped to this (seconds)

// Point in polygon (even-odd rule).
bool inside(const double poly[5][2], double x, double y) {
    bool in = false;
    for (int i = 0, j = 4; i < 5; j = i++) {
        const bool cross = (poly[i][1] > y) != (poly[j][1] > y);
        if (cross && x < (poly[j][0] - poly[i][0]) * (y - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) in = !in;
    }
    return in;
}

// Mean absolute difference between prev and curr at shift s: prev[i] against curr[i + s] (s < 0: the other way),
// over the columns that have zone pixels in both. Returns -1 when fewer than kMinOverlap columns are compared.
double sad_at(const std::vector<double> &prev, const std::vector<uint8_t> &pok,
              const std::vector<double> &curr, const std::vector<uint8_t> &cok, int s) {
    double acc = 0.0;
    int n = 0;
    for (int i = 0; i < kProj; ++i) {
        const int j = i + s;
        if (j < 0 || j >= kProj) continue;
        if (!pok[i] || !cok[j]) continue;
        acc += std::fabs(prev[i] - curr[j]);
        ++n;
    }
    return n >= kMinOverlap ? acc / n : -1.0;
}
}  // namespace

ZoneProjector::ZoneProjector(int zone) {
    for (int c = 0; c < kProj; ++c) cnt_[c] = 0.0;
    for (int y = 0; y < kSquare; ++y) {
        for (int x = 0; x < kSquare; ++x) {
            const double fx = (x + 0.5) / kSquare, fy = (y + 0.5) / kSquare;
            if (!inside(kZonePts[zone], fx, fy)) continue;
            const int sy = y * kHalfH / kSquare;   // nearest row of the half for this square row
            const int pc = x * kProj / kSquare;    // projection column
            row_.push_back(static_cast<uint16_t>(sy));
            col_.push_back(static_cast<uint16_t>(x));
            proj_col_.push_back(static_cast<uint8_t>(pc));
            cnt_[pc] += 1.0;
        }
    }
    for (int c = 0; c < kProj; ++c) ok_[c] = cnt_[c] > 0.0 ? 1 : 0;
}

void ZoneProjector::project(const uint8_t *y, size_t stride, int half, double out[kProj]) const {
    double sum[kProj];
    for (int c = 0; c < kProj; ++c) sum[c] = 0.0;
    const size_t base = static_cast<size_t>(half) * kHalfW;
    for (size_t i = 0; i < row_.size(); ++i) {
        const size_t off = static_cast<size_t>(row_[i]) * stride + base + col_[i];
        sum[proj_col_[i]] += y[off];
    }
    for (int c = 0; c < kProj; ++c) out[c] = cnt_[c] > 0.0 ? sum[c] / cnt_[c] : 0.0;
}

int ZoneProjector::ok(int c) const { return ok_[c]; }

MotionEngine::MotionEngine() : zones_{ZoneProjector(0), ZoneProjector(1)} {}

void MotionEngine::reset() {
    for (auto &p : tracks_)
        for (Track &t : p) t = Track();
    last_t_ = -1.0;
}

int MotionEngine::count(const Track &t) const {
    int n = 0;
    for (const auto &h : t.hist)
        if (h.first > last_t_ - kWindowS && h.second == 1) ++n;
    return n;
}

int MotionEngine::no_compare(const Track &t) const {
    int n = 0;
    for (const auto &h : t.hist)
        if (h.first > last_t_ - kWindowS && h.second == 2) ++n;
    return n;
}

int MotionEngine::samples(const Track &t) const {
    int n = 0;
    for (const auto &h : t.hist)
        if (h.first > last_t_ - kWindowS) ++n;
    return n;
}

void MotionEngine::on_picture(int tag, const uint8_t *y, size_t stride, double t_s, double speed_kmh, Blinker side) {
    int pair;
    if (tag == 9) pair = 0;
    else if (tag == 10) pair = 1;
    else return;
    int zone;
    if (side == Blinker::Left) zone = 0;
    else if (side == Blinker::Right) zone = 1;
    else return;
    // side pair: the blinker side's half (left half = left camera, right half = right camera);
    // rear pair: the right half (rear camera), with the zone of the blinker side
    const int half = pair == 1 ? zone : 1;

    Track &t = tracks_[pair][zone];
    double cur[kProj];
    zones_[zone].project(y, stride, half, cur);
    std::vector<double> curv(cur, cur + kProj);
    std::vector<uint8_t> curok(kProj);
    for (int c = 0; c < kProj; ++c) curok[c] = static_cast<uint8_t>(zones_[zone].ok(c));

    if (t.has_prev && speed_kmh >= 0.0) {
        double dt = std::min(std::max(t_s - t.prev_t, kDtMin), kDtMax);
        // road motion expected since the previous sample (sign: as fitted on the empty-zone clip frames)
        const int e = static_cast<int>(std::lround(kColPerMetre * (speed_kmh / 3.6) * dt));
        const int lim = kProj - kMinOverlap;
        double best = -1.0;
        for (int s = std::max(-lim, e - kWindow); s <= std::min(lim, e + kWindow); ++s) {
            const double v = sad_at(t.prev, t.prev_ok, curv, curok, s);
            if (v >= 0.0 && (best < 0.0 || v < best)) best = v;
        }
        // no shift in the window leaves enough columns to compare: the sample is counted, not flagged
        const uint8_t state = best < 0.0 ? 2 : (best > kSadThr ? 1 : 0);
        t.hist.push_back({t_s, state});
    }
    // drop what is older than the window (relative to this sample)
    while (!t.hist.empty() && t_s - t.hist.front().first > kWindowS) t.hist.pop_front();
    t.prev = curv;
    t.prev_ok = curok;
    t.prev_t = t_s;
    t.has_prev = true;
    last_t_ = std::max(last_t_, t_s);
}

MotionVerdict MotionEngine::verdict(Blinker side) const {
    MotionVerdict v;
    if (side != Blinker::Left && side != Blinker::Right) return v;
    const int zone = side == Blinker::Left ? 0 : 1;
    const Track &rear = tracks_[0][zone];
    const Track &sd = tracks_[1][zone];
    v.flags_rear = count(rear);
    v.flags_side = count(sd);
    v.no_compare = std::max(no_compare(rear), no_compare(sd));
    v.samples = std::max(samples(rear), samples(sd));
    v.score = v.samples > 0 ? static_cast<double>(std::max(v.flags_rear, v.flags_side)) / v.samples : 0.0;
    if (zone == 0) v.score_left = v.score;
    else v.score_right = v.score;
    v.warn = v.flags_rear >= kNeed || v.flags_side >= kNeed;
    return v;
}
