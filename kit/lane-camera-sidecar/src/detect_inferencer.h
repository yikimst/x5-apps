// SPDX-License-Identifier: GPL-3.0-or-later
// Inferencer on a detector. The blinker side picks one camera half (left_half / right_half, the
// half that shows that side; -1 = not mapped yet, which never warns). Each given picture is run
// on that half only; a picture "hits" when a vehicle box passes the rule: confidence, inside the
// zone (its bottom edge), and at least min_h tall. Warn when need_hits pictures hit.
#pragma once

#include "detector.h"
#include "inferencer.h"

struct DetectRule {
    float zone_x1 = 0.0f, zone_y1 = 0.0f, zone_x2 = 1.0f, zone_y2 = 1.0f;   // zone in one half, fractions of the model input
    float min_h = 0.10f;      // box height, fraction of the model input
    size_t need_hits = 2;     // pictures (of the ones given) with a qualifying vehicle; 0 counts as 1
};

class DetectInferencer : public Inferencer {
public:
    DetectInferencer(Detector &det, int size, float conf, float iou, const DetectRule &rule,
                     int left_half, int right_half);
    size_t frames_needed() const override { return 0; }   // all selected pictures: one picture is not enough
    Verdict infer(const std::vector<Frame> &frames, Blinker side) override;
private:
    bool qualifies(const Detection &d) const;
    Detector &det_;
    int size_;
    float conf_, iou_;
    DetectRule rule_;
    int left_half_, right_half_;
};
