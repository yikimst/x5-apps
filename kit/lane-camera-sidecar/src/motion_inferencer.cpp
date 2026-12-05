// SPDX-License-Identifier: GPL-3.0-or-later
#include "motion_inferencer.h"

#include <cstdlib>

namespace {

// Mean absolute luma change between consecutive pictures, over columns [x0, x1).
double region_score(const std::vector<Frame> &frames, int x0, int x1, bool &ok) {
    double sum = 0.0;
    size_t n = 0;
    for (size_t k = 1; k < frames.size(); ++k) {
        const Frame &a = frames[k - 1], &b = frames[k];
        if (a.width != b.width || a.height != b.height || a.nv12.size() != b.nv12.size()) continue;
        for (int y = 0; y < a.height; ++y)
            for (int x = x0; x < x1 && x < a.width; ++x) {
                size_t i = (size_t)y * a.width + x;
                sum += std::abs((int)a.nv12[i] - (int)b.nv12[i]);
                n++;
            }
    }
    ok = n > 0;
    return ok ? sum / (double)n : 0.0;
}

}  // namespace

Verdict MotionInferencer::infer(const std::vector<Frame> &frames, Blinker side) {
    Verdict v;
    if (side == Blinker::None || frames.size() < 2) return v;
    int w = frames[0].width;
    bool ok_l = false, ok_r = false, ok_all = false;
    v.score_left = region_score(frames, 0, w / 2, ok_l);
    v.score_right = region_score(frames, w / 2, w, ok_r);
    double all = region_score(frames, 0, w, ok_all);
    if (!ok_all) return v;
    v.score = region_ == 0 ? v.score_left : region_ == 1 ? v.score_right : all;
    v.warn = v.score > threshold_;
    return v;
}
