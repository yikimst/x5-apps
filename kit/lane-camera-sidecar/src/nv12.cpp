// SPDX-License-Identifier: GPL-3.0-or-later
#include "nv12.h"

#include <algorithm>

namespace {
float clamp255(float v) { return std::min(255.0f, std::max(0.0f, v)); }
}  // namespace

std::vector<float> nv12_half_chw(const Frame &f, int half, int size) {
    std::vector<float> out;
    nv12_half_chw_into(f, half, size, out);
    return out;
}

void nv12_half_chw_into(const Frame &f, int half, int size, std::vector<float> &out) {
    out.assign(3 * (size_t)size * size, 0.0f);
    const int w = f.width, h = f.height, hw = w / 2;
    const size_t uv0 = (size_t)w * h;
    for (int y = 0; y < size; ++y) {
        int sy = (int)((long)y * h / size);
        for (int x = 0; x < size; ++x) {
            int sx = half * hw + (int)((long)x * hw / size);
            float Y = f.nv12[(size_t)sy * w + sx];
            size_t uvi = uv0 + (size_t)(sy / 2) * w + (size_t)(sx / 2) * 2;
            float U = f.nv12[uvi], V = f.nv12[uvi + 1];
            float C = Y - 16.0f, D = U - 128.0f, E = V - 128.0f;
            float r = clamp255(1.164f * C + 1.596f * E);
            float g = clamp255(1.164f * C - 0.392f * D - 0.813f * E);
            float b = clamp255(1.164f * C + 2.017f * D);
            size_t p = (size_t)y * size + x, plane = (size_t)size * size;
            out[p] = r / 255.0f;
            out[plane + p] = g / 255.0f;
            out[2 * plane + p] = b / 255.0f;
        }
    }
}
