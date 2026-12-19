// SPDX-License-Identifier: GPL-3.0-or-later
// Blind-spot check without a neural network (sidecar 0.1.22).
// For each zone (left, right) the Y plane of the zone is projected to 160 columns: the mean of the zone's
// Y values per column (nearest sampling, as nv12.cpp does on the car). The projection of the previous
// sample is shifted by the road motion expected from the car speed, and the mean absolute difference
// (SAD) at the best shift in a +-3 column window is the match score. A vehicle that does not move with the
// road gives a large SAD, which is a flag. Samples are 5 fps per recorder pair, the history is 2 s, and a
// warning is 3 flags in 2 s on the signalled side (rear or side track). All thresholds are provisional.
#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <vector>
#include "lane_logic.h"

constexpr int kProj = 160;   // projection columns (4 square pixels per column)

class ZoneProjector {
public:
    // zone 0 = left, 1 = right (the zone polygons of detect_inferencer.cpp, fractions of the 640x640 square)
    explicit ZoneProjector(int zone);
    // Column means of the zone's Y values in one half of a mosaic: half 0 = x 0..639, half 1 = x 640..1279.
    // stride = width of the mosaic (1280); the mosaic has 480 rows; the 640x640 square is stretched to 480 rows.
    void project(const uint8_t *y, size_t stride, int half, double out[kProj]) const;
    // 1 when projection column c has zone pixels
    int ok(int c) const;
private:
    std::vector<uint16_t> row_, col_;   // source row (0..479) and column (0..639) of each zone pixel
    std::vector<uint8_t> proj_col_;     // projection column (0..159) of each zone pixel
    double cnt_[kProj];                 // zone pixels per projection column
    uint8_t ok_[kProj];                 // 1 when the column has zone pixels (a column without them is not compared)
};

struct MotionVerdict {
    bool warn = false;
    double score = 0.0;         // share of flagged samples in the last 2 s, the larger of the two tracks
    double score_left = 0.0;    // the same share for the left zone (0 when that side is not signalled)
    double score_right = 0.0;   // the same share for the right zone
    int flags_rear = 0;         // flags in the last 2 s, rear track of the signalled side
    int flags_side = 0;         // flags in the last 2 s, side track of the signalled side
    int samples = 0;            // samples in the last 2 s of the signalled side (the larger track)
    int no_compare = 0;         // samples in the last 2 s with too little overlap to compare (not flagged)
};

class MotionEngine {
public:
    MotionEngine();
    // a new trigger: the history starts again (the pipeline backfills the last 2 s after this)
    void reset();
    // one sampled picture (tag 9 rear pair, tag 10 side pair) of the mosaic Y plane (stride = width),
    // its arrival time, the car speed (km/h; < 0 = unknown: the sample is kept as the base but not flagged)
    // and the signalling side
    void on_picture(int tag, const uint8_t *y, size_t stride, double t_s, double speed_kmh, Blinker side);
    // the warning for the signalling side from the samples of the last 2 s
    MotionVerdict verdict(Blinker side) const;

    // tuning (provisional: see the sidecar README, 0.1.22)
    static constexpr double kColPerMetre = 30.5;   // projection columns of road motion per metre travelled
    static constexpr double kSadThr = 45.0;        // SAD above this: flag
    static constexpr int kNeed = 3;                // flags in the last 2 s that make a warning
    static constexpr double kWindowS = 2.0;

private:
    struct Track {
        std::vector<double> prev;
        std::vector<uint8_t> prev_ok;
        double prev_t = -1.0;
        bool has_prev = false;
        std::deque<std::pair<double, uint8_t>> hist;   // (time, state: 0 clear, 1 flag, 2 no comparison), last kWindowS
    };
    Track tracks_[2][2];          // [pair: 0 rear (9), 1 side (10)][zone: 0 left, 1 right]
    ZoneProjector zones_[2];
    double last_t_ = -1.0;        // time of the newest sample, -1 = none since the last reset
    int count(const Track &t) const;
    int samples(const Track &t) const;
    int no_compare(const Track &t) const;
};
