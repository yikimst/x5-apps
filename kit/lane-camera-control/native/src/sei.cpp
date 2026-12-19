// SPDX-License-Identifier: GPL-3.0-or-later
#include "sei.h"

int sei_tag(const uint8_t *n, size_t len) {
    size_t i = 1;
    while (i < len) {
        int ptype = 0, psize = 0;
        while (i < len && n[i] == 0xff) { ptype += 255; i++; }
        if (i >= len) break;
        ptype += n[i++];
        while (i < len && n[i] == 0xff) { psize += 255; i++; }
        if (i >= len) break;
        psize += n[i++];
        if (i + (size_t)psize > len) break;
        if (ptype == 5 && psize > 16) {
            const uint8_t *u = n + i + 16;
            size_t ul = (size_t)psize - 16;
            for (size_t j = 0; j + 3 < ul; ++j)
                if (u[j] == 0x01 && u[j + 1] == 0x33 && u[j + 2] == 0x32) return u[j + 3];
        }
        i += psize;
    }
    return -1;
}
