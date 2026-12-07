// SPDX-License-Identifier: GPL-3.0-or-later
// NV12 mosaic -> one camera half as RGB, CHW float in [0, 1], resized to w x h (nearest neighbour).
// BT.601 limited range, as the H.264 recorder stream uses.
#pragma once

#include <vector>
#include "frame_decoder.h"

// half: 0 = left (x 0..w/2), 1 = right (x w/2..w). Output: 3 * size * size floats, channel-major.
std::vector<float> nv12_half_chw(const Frame &f, int half, int size);

// Same, into out (resized to 3 * size * size; its storage is reused between calls).
void nv12_half_chw_into(const Frame &f, int half, int size, std::vector<float> &out);

// 0.1.35: a region of one half. The output is w x h; its rows sample rows r0..r1 of the half (0..480), its
// columns the whole half. out: 3 * w * h floats, channel-major.
void nv12_roi_chw_into(const Frame &f, int half, int w, int h, int r0, int r1, std::vector<float> &out);
