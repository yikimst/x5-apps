// SPDX-License-Identifier: GPL-3.0-or-later
#include "yolo_decode.h"

#include <algorithm>

namespace {

float iou_of(const Detection &a, const Detection &b) {
    float ix1 = std::max(a.x1, b.x1), iy1 = std::max(a.y1, b.y1);
    float ix2 = std::min(a.x2, b.x2), iy2 = std::min(a.y2, b.y2);
    float iw = std::max(0.0f, ix2 - ix1), ih = std::max(0.0f, iy2 - iy1);
    float inter = iw * ih;
    float ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return ua > 0.0f ? inter / ua : 0.0f;
}

}  // namespace

std::vector<Detection> yolo_decode(const float *out, size_t channels, size_t n, size_t classes,
                                        float conf, float iou) {
    std::vector<Detection> cand;
    if (channels < 4 + classes) return cand;
    for (size_t i = 0; i < n; ++i) {
        size_t best = 0;
        float bs = -1.0f;
        for (size_t c = 0; c < classes; ++c) {
            float s = out[(4 + c) * n + i];
            if (s > bs) { bs = s; best = c; }
        }
        if (bs < conf) continue;
        float cx = out[0 * n + i], cy = out[1 * n + i], w = out[2 * n + i], h = out[3 * n + i];
        cand.push_back({(int)best, bs, cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2});
    }
    std::sort(cand.begin(), cand.end(), [](const Detection &a, const Detection &b) { return a.score > b.score; });

    std::vector<Detection> keep;
    for (const Detection &d : cand) {
        bool drop = false;
        for (const Detection &k : keep)
            if (k.cls == d.cls && iou_of(k, d) > iou) { drop = true; break; }
        if (!drop) keep.push_back(d);
    }
    return keep;
}
