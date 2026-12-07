// SPDX-License-Identifier: GPL-3.0-or-later
// Detector backend interface. Input: one RGB image, CHW float in [0, 1], w x h (0.1.35: rectangular inputs).
// Output: boxes in input pixels. The OpenVINO backend implements this where the OpenVINO
// C++ runtime is available (not in this container); tests use a file-based double.
#pragma once

#include <vector>
#include "yolo_decode.h"

class Detector {
public:
    virtual ~Detector() {}
    virtual std::vector<Detection> detect(const std::vector<float> &chw, int w, int h) = 0;
};
