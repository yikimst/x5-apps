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
    // software decode on the CPU (the VA-API route does not map on the unit)
    bool open(std::string *err) { return dec_.open(err, false); }
    bool decode(const std::vector<uint8_t> &annexb, Frame &out) override;

private:
    FfH264Decoder dec_;
};
