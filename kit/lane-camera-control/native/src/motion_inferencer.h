// SPDX-License-Identifier: GPL-3.0-or-later
// Placeholder engine: mean absolute luma change between consecutive decoded pictures.
// No model, no ROI yet (the whole Y plane is used). The threshold is a guess, not tuned.
#pragma once

#include "inferencer.h"

class MotionInferencer : public Inferencer {
public:
    // region: 0 = mosaic left half, 1 = right half, -1 = whole picture (used for warn)
    MotionInferencer(double threshold, int region) : threshold_(threshold), region_(region) {}
    Verdict infer(const std::vector<Frame> &frames, Blinker side) override;
private:
    double threshold_;
    int region_;
};
