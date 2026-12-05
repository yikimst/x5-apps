// SPDX-License-Identifier: GPL-3.0-or-later
// YOLO (Ultralytics, anchor-free) output postprocessing: (1, 4 + classes, N) tensor -> boxes.
// Pure code, no runtime dependency; the detector backend hands over the raw float output.
#pragma once

#include <cstddef>
#include <vector>

struct Detection {
    int cls;            // class index (COCO for the stock model)
    float score;
    float x1, y1, x2, y2;   // in model input pixels
};

// out: channels-major floats, out[c * n + i] (c < 4 + classes, i < n).
// Keeps boxes with score >= conf, then class-wise NMS with IoU threshold iou.
std::vector<Detection> yolo_decode(const float *out, size_t channels, size_t n, size_t classes,
                                        float conf, float iou);
