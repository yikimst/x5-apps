// SPDX-License-Identifier: GPL-3.0-or-later
// TS demux for the recorder clips: H.264 video of a .ts file split into pictures
// (access units). Each picture has its pair tag (the SEI byte, 9 or 10) and its Annex B bytes.
#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

struct DemuxPicture {
    size_t index = 0;
    int tag = -1;
    bool idr = false;
    int slices = 0;
    std::vector<uint8_t> annexb;   // SPS/PPS/SEI and the slices of this picture, Annex B
};

// All pictures of the video PID of a TS file (given as bytes). Empty if no H.264 video is found.
std::vector<DemuxPicture> demux_pictures(const std::vector<uint8_t> &ts);
