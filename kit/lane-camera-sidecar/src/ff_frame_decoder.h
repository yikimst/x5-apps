// SPDX-License-Identifier: GPL-3.0-or-later
// FrameDecoder on FFmpeg's software H.264 decoder (FfH264Decoder). Built only for the unit (LCS_FFMPEG).
// The pictures are intra-only (see au_prep.h), so each picture decodes on its own.
#pragma once

#include <string>
#include <vector>
#include "ff_h264.h"
#include "frame_decoder.h"

class FfFrameDecoder : public FrameDecoder {
public:
    // software decode on the CPU (0.1.26: the VA-API path was removed; it did not map on the unit)
    // software decode on the CPU; skip_loop_filter and luma_only as in FfH264Decoder::open (0.1.23: on by default)
    bool open(std::string *err, bool skip_loop_filter = true, bool luma_only = true) {
        return dec_.open(err, skip_loop_filter, luma_only);
    }
    bool decode(const std::vector<uint8_t> &annexb, Frame &out) override;
    void reset() override { dec_.flush(); }

private:
    FfH264Decoder dec_;
};
