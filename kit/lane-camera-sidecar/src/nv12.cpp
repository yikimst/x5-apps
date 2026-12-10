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
// 0.1.110 (tuning): the same conversion with the per-pixel work moved to tables. Every output value is written, so
// the output is not zero-filled first. The source column and row indices are computed once per call. The result
// equals the 0.1.35 conversion to float rounding (tools/nv12_test.cpp checks it).
namespace {
struct YuvTables {
    float yc[256], rv[256], gu[256], gv[256], bu[256];
    YuvTables() {
        for (int i = 0; i < 256; ++i) {
            yc[i] = 1.164f * (i - 16.0f);
            rv[i] = 1.596f * (i - 128.0f);
            gu[i] = -0.392f * (i - 128.0f);
            gv[i] = -0.813f * (i - 128.0f);
            bu[i] = 2.017f * (i - 128.0f);
        }
    }
};
const YuvTables &yuv_tables() {
    static const YuvTables t;   // built once; a function-local static is initialised thread-safely
    return t;
}
}  // namespace

void nv12_roi_chw_into(const Frame &f, int half, int w, int h, int r0, int r1, std::vector<float> &out) {
    out.resize(3 * (size_t)w * h);
    const YuvTables &T = yuv_tables();
    const int fw = f.width, fh = f.height, hw = fw / 2;
    const size_t uv0 = (size_t)fw * fh;
    const bool has_uv = f.nv12.size() >= uv0 + (size_t)(fw / 2) * (fh / 2) * 2;
    const size_t plane = (size_t)w * h;
    std::vector<int> cx(w);
    for (int x = 0; x < w; ++x) {
        int sx = half * hw + (int)((long)x * hw / w);
        cx[x] = std::min(std::max(sx, 0), fw - 1);
    }
    for (int y = 0; y < h; ++y) {
        int sy = r0 + (int)((long)y * (r1 - r0) / h);
        sy = std::min(std::max(sy, 0), fh - 1);
        const uint8_t *yrow = f.nv12.data() + (size_t)sy * fw;
        const uint8_t *uvrow = has_uv ? f.nv12.data() + uv0 + (size_t)(sy / 2) * fw : nullptr;
        float *R = out.data() + (size_t)y * w;
        float *G = R + plane;
        float *B = G + plane;
        for (int x = 0; x < w; ++x) {
            const int sx = cx[x];
            const int Y = yrow[sx];
            int U = 128, V = 128;
            if (uvrow) {
                const int uvi = (sx / 2) * 2;
                U = uvrow[uvi];
                V = uvrow[uvi + 1];
            }
            const float yc = T.yc[Y];
            R[x] = clamp255(yc + T.rv[V]) / 255.0f;
            G[x] = clamp255(yc + T.gu[U] + T.gv[V]) / 255.0f;
            B[x] = clamp255(yc + T.bu[U]) / 255.0f;
        }
    }
}
