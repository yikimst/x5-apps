// SPDX-License-Identifier: GPL-3.0-or-later
// Inferencer on a detector: runs on the newest decoded picture only, one camera half at a
// time, and maps the boxes back to mosaic coordinates. Warns when a vehicle is detected in
// the chosen half (region 0 = left, 1 = right, -1 = both). The side-to-half mapping is not
// known yet, so the caller picks the region.
#pragma once

#include "detector.h"
#include "inferencer.h"

class DetectInferencer : public Inferencer {
public:
    DetectInferencer(Detector &det, int size, float conf, float iou, int region);
    size_t frames_needed() const override { return 1; }
    Verdict infer(const std::vector<Frame> &frames, Blinker side) override;
private:
    Detector &det_;
    int size_;
    float conf_, iou_;
    int region_;
};
