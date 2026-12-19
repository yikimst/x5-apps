// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <cstddef>
#include <cstdint>

// The pair tag of a SEI NAL unit (n = the NAL bytes, header first): the byte after "01 33 32" in the
// user data of a user_data_unregistered message. -1 if there is none.
int sei_tag(const uint8_t *n, size_t len);
