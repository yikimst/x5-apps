// SPDX-License-Identifier: GPL-3.0-or-later
// Decoder interface for the sidecar. The caller gives one access unit (one picture:
// SPS, PPS, SEI and the slice, as Annex B) and gets back the decoded frame as NV12.
// Implementations: host (PC) and the head unit (MSDK/VA-API, to be written).
#pragma once

#include <cstdint>
#include <vector>

struct Frame {
    int width = 0;
    int height = 0;
    std::vector<uint8_t> nv12;   // Y plane, then interleaved UV; width * height * 3 / 2 bytes
    int tag = -1;                // pair tag of the picture (9 or 10 on the clips); -1 = unknown
};

class FrameDecoder {
public:
    virtual ~FrameDecoder() {}
    // Returns false if the picture could not be decoded.
    virtual bool decode(const std::vector<uint8_t> &annexb, Frame &out) = 0;
    // Drops the decoder's state after a failed picture, so the next picture starts clean (0.1.20).
    virtual void reset() {}
    // 0.1.93: the input stopped. Give the frames the decoder still holds and throw them away, so none comes out later.
    // The session stays open (unlike reset).
    virtual void drain() {}
    // False when the decoder cannot be used at all (not opened).
    virtual bool usable() const { return true; }
    // True when the last picture hit an error (a real failure, not "no frame yet").
    virtual bool failed_last() const { return false; }
    // 0.1.63: why the last picture gave no frame, as short text for the log ("" = not known)
    virtual const char *no_frame_reason() const { return ""; }
};
