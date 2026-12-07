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
    nv12_roi_chw_into(f, half, size, size, 0, f.height, out);
}

// 0.1.34: a frame decoded luma-only (nv12.size() == w*h, see FfH264Decoder luma_only) has no chroma. The colour
// is then grey (U = V = 128): the chroma planes are not read past the end of the buffer.
void nv12_roi_chw_into(const Frame &f, int half, int w, int h, int r0, int r1, std::vector<float> &out) {
    out.assign(3 * (size_t)w * h, 0.0f);
    const int fw = f.width, fh = f.height, hw = fw / 2;
    const size_t uv0 = (size_t)fw * fh;
    const bool has_uv = f.nv12.size() >= uv0 + (size_t)(fw / 2) * (fh / 2) * 2;
    for (int y = 0; y < h; ++y) {
        int sy = r0 + (int)((long)y * (r1 - r0) / h);
        sy = std::min(std::max(sy, 0), fh - 1);
        for (int x = 0; x < w; ++x) {
            int sx = half * hw + (int)((long)x * hw / w);
            sx = std::min(std::max(sx, 0), fw - 1);
            float Y = f.nv12[(size_t)sy * fw + sx];
            float U = 128.0f, V = 128.0f;
            if (has_uv) {
                const size_t uvi = uv0 + (size_t)(sy / 2) * fw + (size_t)(sx / 2) * 2;
                U = f.nv12[uvi];
                V = f.nv12[uvi + 1];
            }
            float C = Y - 16.0f, D = U - 128.0f, E = V - 128.0f;
            float r = clamp255(1.164f * C + 1.596f * E);
            float g = clamp255(1.164f * C - 0.392f * D - 0.813f * E);
            float b = clamp255(1.164f * C + 2.017f * D);
            size_t p = (size_t)y * w + x, plane = (size_t)w * h;
            out[p] = r / 255.0f;
            out[plane + p] = g / 255.0f;
            out[2 * plane + p] = b / 255.0f;
        }
    }
}
