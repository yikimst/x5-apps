// SPDX-License-Identifier: GPL-3.0-or-later
// Gives the pictures that go to one decoder consecutive frame_num values. The worker decodes only sampled pictures,
// so the frame_num of the stream jumps; a decoder reads that as lost reference frames. Here the frame_num of every
// picture is rewritten to the next value of the sequence (0, 1, 2, ... modulo MaxFrameNum; an IDR picture is 0).
// Only the frame_num bits of the slice headers change (the same length), the rest of the picture is unchanged.
#pragma once

#include <cstdint>
#include <vector>

class FrameNumRenumber {
public:
    // Annex B picture -> the same picture with its frame_num set to the next value. The input is returned unchanged
    // when it cannot be rewritten (no usable SPS yet, unsupported SPS, or a slice header that is cut short).
    std::vector<uint8_t> apply(const std::vector<uint8_t> &annexb);

    unsigned long rewritten() const { return rewritten_; }
    unsigned long unchanged() const { return unchanged_; }

private:
    unsigned bits_ = 0;          // log2(MaxFrameNum) from the last SPS seen; 0 = none usable yet
    uint32_t next_ = 0;          // frame_num of the next picture (PrevRefFrameNum + 1)
    unsigned long rewritten_ = 0;
    unsigned long unchanged_ = 0;
};
