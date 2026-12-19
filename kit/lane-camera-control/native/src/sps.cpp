// SPDX-License-Identifier: GPL-3.0-or-later
#include "sps.h"

#include <vector>

namespace {

// Reads bits from RBSP bytes; a read past the end sets ok to false.
struct Bits {
    const uint8_t *p;
    size_t n;
    size_t pos = 0;
    bool ok = true;

    uint32_t bit() {
        if (pos >= n * 8) { ok = false; return 0; }
        const uint32_t b = (p[pos >> 3] >> (7 - (pos & 7))) & 1;
        pos++;
        return b;
    }
    uint32_t u(int k) {
        uint32_t v = 0;
        for (int i = 0; i < k; ++i) v = (v << 1) | bit();
        return v;
    }
    uint32_t ue() {   // unsigned Exp-Golomb
        int zeros = 0;
        while (bit() == 0) {
            if (!ok || zeros > 31) { ok = false; return 0; }
            zeros++;
        }
        if (zeros == 0) return 0;
        return (1u << zeros) - 1 + u(zeros);
    }
    int32_t se() {   // signed Exp-Golomb
        const uint32_t k = ue();
        return (k & 1) ? (int32_t)((k + 1) / 2) : -(int32_t)(k / 2);
    }
};

void scaling_list(Bits &b, int size) {
    int last = 8, next = 8;
    for (int j = 0; j < size; ++j) {
        if (next != 0) {
            const int delta = b.se();
            next = (last + delta + 256) % 256;
        }
        if (next != 0) last = next;
    }
}

bool is_high_profile(int p) {
    switch (p) {
        case 100: case 110: case 122: case 244: case 44: case 83: case 86:
        case 118: case 128: case 138: case 139: case 134: case 135:
            return true;
        default:
            return false;
    }
}

}  // namespace

bool parse_sps(const uint8_t *nal, size_t len, SpsInfo &o) {
    if (len < 4 || (nal[0] & 0x1f) != 7) return false;
    // RBSP: the emulation prevention bytes (00 00 03 -> 00 00) out
    std::vector<uint8_t> rbsp;
    for (size_t i = 1; i < len; ++i) {
        if (i + 2 < len && nal[i] == 0 && nal[i + 1] == 0 && nal[i + 2] == 3) {
            rbsp.push_back(0);
            rbsp.push_back(0);
            i += 2;
            continue;
        }
        rbsp.push_back(nal[i]);
    }
    Bits b{rbsp.data(), rbsp.size()};
    o = SpsInfo();
    o.profile = (int)b.u(8);
    b.u(8);                       // constraint flags
    o.level = (int)b.u(8);
    b.ue();                       // seq_parameter_set_id
    if (is_high_profile(o.profile)) {
        o.chroma = (int)b.ue();
        if (o.chroma == 3) b.u(1);            // separate_colour_plane_flag
        b.ue();                               // bit_depth_luma_minus8
        b.ue();                               // bit_depth_chroma_minus8
        b.u(1);                               // qpprime_y_zero_transform_bypass_flag
        if (b.u(1)) {                         // seq_scaling_matrix_present_flag
            const int lists = o.chroma != 3 ? 8 : 12;
            for (int i = 0; i < lists; ++i)
                if (b.u(1)) scaling_list(b, i < 6 ? 16 : 64);
        }
    }
    b.ue();                                   // log2_max_frame_num_minus4
    const uint32_t poc = b.ue();              // pic_order_cnt_type
    if (poc == 0) {
        b.ue();
    } else if (poc == 1) {
        b.u(1);
        b.se();
        b.se();
        const uint32_t cycle = b.ue();
        for (uint32_t i = 0; i < cycle && i < 256 && b.ok; ++i) b.se();
    }
    b.ue();                                   // max_num_ref_frames
    b.u(1);                                   // gaps_in_frame_num_value_allowed_flag
    const int wmbs = (int)b.ue() + 1;
    const int hmap = (int)b.ue() + 1;
    const int frame_mbs_only = (int)b.u(1);
    if (!frame_mbs_only) b.u(1);              // mb_adaptive_frame_field_flag
    b.u(1);                                   // direct_8x8_inference_flag
    int cl = 0, cr = 0, ct = 0, cb = 0;
    if (b.u(1)) {                             // frame_cropping_flag
        cl = (int)b.ue();
        cr = (int)b.ue();
        ct = (int)b.ue();
        cb = (int)b.ue();
    }
    const int sub_w = (o.chroma == 1 || o.chroma == 2) ? 2 : 1;
    const int sub_h = o.chroma == 1 ? 2 : 1;
    const int unit_x = o.chroma == 0 ? 1 : sub_w;
    const int unit_y = (o.chroma == 0 ? 1 : sub_h) * (2 - frame_mbs_only);
    o.width = wmbs * 16 - unit_x * (cl + cr);
    o.height = hmap * 16 * (2 - frame_mbs_only) - unit_y * (ct + cb);

    if (b.u(1)) {                             // vui_parameters_present_flag
        if (b.u(1) && b.u(8) == 255) { b.u(16); b.u(16); }   // aspect ratio, Extended_SAR
        if (b.u(1)) b.u(1);                   // overscan
        if (b.u(1)) {                         // video signal type
            b.u(3);
            b.u(1);
            if (b.u(1)) b.u(24);              // colour description
        }
        if (b.u(1)) { b.ue(); b.ue(); }       // chroma location
        if (b.u(1)) {                         // timing info
            const uint32_t units = b.u(32);
            const uint32_t scale = b.u(32);
            if (units) o.fps = scale / (2.0 * units);
        }
    }
    return b.ok && o.width > 0 && o.height > 0;
}

bool find_sps(const uint8_t *s, size_t n, SpsInfo &out) {
    for (size_t i = 0; i + 3 < n; ++i) {
        if (!(s[i] == 0 && s[i + 1] == 0 && s[i + 2] == 1)) continue;
        const size_t start = i + 3;
        size_t end = n;
        for (size_t k = start; k + 2 < n; ++k)
            if (s[k] == 0 && s[k + 1] == 0 && (s[k + 2] == 1 || s[k + 2] == 0)) { end = k; break; }
        if (start < n && (s[start] & 0x1f) == 7) return parse_sps(s + start, end - start, out);
        i = start;
    }
    return false;
}
