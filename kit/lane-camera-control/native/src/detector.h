// SPDX-License-Identifier: GPL-3.0-or-later
// Detector backend interface. Input: one RGB image, CHW float in [0, 1], w x h (0.1.35: rectangular inputs).
// Output: boxes in input pixels. The OpenVINO backend implements this where the OpenVINO
// C++ runtime is available (not in this container); tests use a file-based double.
#pragma once

#include <string>
#include <vector>
#include "yolo_decode.h"

class Detector {
public:
    virtual ~Detector() {}
    virtual std::vector<Detection> detect(const std::vector<float> &chw, int w, int h) = 0;
    // 0.1.60: switch to the model in folder dir (the UI's INT8 / FP16 / FP32 choice). Called by the worker that owns
    // this detector, between two samples. On failure the previous model stays in use.
    virtual bool reload(const std::string &dir, std::string *err) {
        (void)dir;
        if (err) *err = "this detector cannot change its model";
        return false;
    }
};
