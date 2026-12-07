// SPDX-License-Identifier: GPL-3.0-or-later
// 0.1.28: the two recorder pairs run on their own threads, each with its own decoder, pipeline and motion
// engine (a pair's tracks only). This joins their results: a warning is 3 flags in 2 s on the signalled side,
// on the rear track or the side track, and each track's flags come from its pair's pipeline.
#pragma once

#include <algorithm>
#include <mutex>
#include "lane_logic.h"
#include "motion_flow.h"

class PairCombiner {
public:
    struct Joined {
        MotionVerdict v;          // the joined verdict
        bool log = false;         // write the analysis line to the log now
        unsigned long n = 0;      // analysis number (both pairs)
    };

    // A pair's verdict after one of its analyses: pv holds that pair's track in flags_rear (pair 0) or flags_side (pair 1).
    Joined report(int pair, const MotionVerdict &pv, double t_s, Blinker side) {
        std::lock_guard<std::mutex> g(m_);
        Slot &s = slot_[pair];
        s.t = t_s;
        s.flags = pair == 0 ? pv.flags_rear : pv.flags_side;
        s.samples = pv.samples;
        s.no_compare = pv.no_compare;

        const double newest = std::max(slot_[0].t, slot_[1].t);
        Joined j;
        MotionVerdict &v = j.v;
        for (int p = 0; p < 2; ++p) {
            // a pair that has not analysed for the window (no pictures, camera gone) counts for nothing
            if (slot_[p].t < 0.0 || newest - slot_[p].t > MotionEngine::kWindowS) continue;
            if (p == 0) v.flags_rear = slot_[p].flags;
            else v.flags_side = slot_[p].flags;
            v.samples = std::max(v.samples, slot_[p].samples);
            v.no_compare = std::max(v.no_compare, slot_[p].no_compare);
        }
        v.warn = v.flags_rear >= MotionEngine::kNeed || v.flags_side >= MotionEngine::kNeed;
        const int flags = std::max(v.flags_rear, v.flags_side);
        v.score = v.samples > 0 ? static_cast<double>(flags) / v.samples : 0.0;
        if (side == Blinker::Left) v.score_left = v.score;
        else if (side == Blinker::Right) v.score_right = v.score;

        ++analysed_;
        j.n = analysed_;
        j.log = v.warn != last_warn_ || t_s - last_log_s_ >= 1.0;
        if (j.log) {
            last_warn_ = v.warn;
            last_log_s_ = t_s;
        }
        return j;
    }

private:
    struct Slot {
        double t = -1.0;      // time of the pair's last analysis, -1 = none yet
        int flags = 0;
        int samples = 0;
        int no_compare = 0;
    };
    std::mutex m_;
    Slot slot_[2];
    unsigned long analysed_ = 0;
    bool last_warn_ = false;
    double last_log_s_ = -1.0;
};
