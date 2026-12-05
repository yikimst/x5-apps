// SPDX-License-Identifier: GPL-3.0-or-later
// The H.264 sequence parameter set (SPS) of the camera stream: profile, level, picture size after cropping,
// and the frame rate when the VUI carries timing. Only read, for the log; the decoder is not chosen from it.
#pragma once

#include <cstddef>
#include <cstdint>

struct SpsInfo {
    int profile = 0;
    int level = 0;          // level_idc, e.g. 40 is level 4.0
    int chroma = 1;         // chroma_format_idc
    int width = 0;          // luma samples, after cropping
    int height = 0;
    double fps = 0.0;       // from the VUI timing info, 0 if none
};

// Parses one NAL unit (nal = the bytes with the header first). false if it is not an SPS or is cut short.
bool parse_sps(const uint8_t *nal, size_t len, SpsInfo &out);

// Finds the first SPS in Annex B bytes and parses it. false if there is none (complete) in them.
bool find_sps(const uint8_t *annexb, size_t n, SpsInfo &out);
