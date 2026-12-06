// SPDX-License-Identifier: GPL-3.0-or-later
#include "ff_frame_decoder.h"

#include <cstring>

namespace {

struct Grab {
    Frame *out;
    bool got;
};

// Copies the first frame of the picture into out as NV12 (Y rows, then interleaved UV rows).
void on_frame(void *user, const DecodedFrame &f) {
    Grab *g = static_cast<Grab *>(user);
    if (g->got || f.width <= 0 || f.height <= 0) return;
    Frame &o = *g->out;
    const int w = f.width, h = f.height;
    o.width = w;
    o.height = h;
    // luma only (0.1.23): w x h bytes, no chroma (f.uv is null)
    o.nv12.resize(f.uv ? static_cast<size_t>(w) * static_cast<size_t>(h) * 3 / 2 : static_cast<size_t>(w) * static_cast<size_t>(h));
    for (int y = 0; y < h; ++y)
        std::memcpy(&o.nv12[static_cast<size_t>(y) * w], f.y + static_cast<size_t>(y) * f.linesize, static_cast<size_t>(w));
    if (f.uv) {
        uint8_t *uv = &o.nv12[static_cast<size_t>(w) * h];
        for (int y = 0; y < h / 2; ++y)
            std::memcpy(uv + static_cast<size_t>(y) * w, f.uv + static_cast<size_t>(y) * f.uv_linesize, static_cast<size_t>(w));
    }
    g->got = true;
}

}  // namespace

bool FfFrameDecoder::decode(const std::vector<uint8_t> &annexb, Frame &out) {
    Grab g{&out, false};
    dec_.decode(annexb.data(), annexb.size(), on_frame, &g);
    return g.got;
}
