// SPDX-License-Identifier: GPL-3.0-or-later
// Prepares one access unit (picture) for the decoder: for an intra picture, inserts a
// recovery point SEI (recovery_frame_cnt 0) right after the AUD, so the decoder can start
// at any picture. Inter pictures are returned unchanged.
#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

// True if the first slice of the picture is an I slice (slice_type 2 or 7 modulo 5).
bool is_intra_picture(const std::vector<uint8_t> &annexb);

// Annex B picture with the recovery point SEI added after the AUD when the picture is intra.
std::vector<uint8_t> prepare_picture(const std::vector<uint8_t> &annexb);
