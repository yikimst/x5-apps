// SPDX-License-Identifier: GPL-3.0-or-later
#include "au_frame_num.h"

#include <cstddef>

namespace {

// Start code positions (index of the byte after 00 00 01).
std::vector<size_t> start_codes(const std::vector<uint8_t> &b) {
    std::vector<size_t> out;
    for (size_t i = 0; i + 3 <= b.size();) {
        if (b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1) { out.push_back(i + 3); i += 3; }
        else i++;
    }
    return out;
}

// Removes the emulation prevention bytes (00 00 03 -> 00 00) of a NAL payload.
std::vector<uint8_t> unescape(const uint8_t *p, size_t n) {
    std::vector<uint8_t> out;
    out.reserve(n);
    int zeros = 0;
    for (size_t i = 0; i < n; ++i) {
        if (zeros >= 2 && p[i] == 3) { zeros = 0; continue; }
        out.push_back(p[i]);
        zeros = p[i] == 0 ? zeros + 1 : 0;
    }
    return out;
}

// Inserts the emulation prevention bytes into an RBSP.
std::vector<uint8_t> escape(const std::vector<uint8_t> &r) {
    std::vector<uint8_t> out;
    out.reserve(r.size() + 16);
    int zeros = 0;
    for (uint8_t v : r) {
        if (zeros >= 2 && v <= 3) { out.push_back(3); zeros = 0; }
        out.push_back(v);
        zeros = v == 0 ? zeros + 1 : 0;
    }
    return out;
}

struct Bits {
    const std::vector<uint8_t> &b;
    size_t pos = 0;
    bool bad = false;

    int bit() {
        if (pos / 8 >= b.size()) { pos++; bad = true; return 0; }
        int v = (b[pos / 8] >> (7 - pos % 8)) & 1;
        pos++;
        return v;
    }
    uint32_t u(unsigned n) {
        uint32_t v = 0;
        for (unsigned i = 0; i < n; ++i) v = (v << 1) | (uint32_t)bit();
        return v;
    }
    uint32_t ue() {
        unsigned zeros = 0;
        while (bit() == 0) {
            if (bad || ++zeros > 31) { bad = true; return 0; }
        }
        uint64_t v = ((uint64_t)1 << zeros) - 1 + u(zeros);
        return (uint32_t)v;
    }
};

bool high_profile(unsigned p) {
    return p == 100 || p == 110 || p == 122 || p == 244 || p == 44 || p == 83 || p == 86 || p == 118 ||
           p == 128 || p == 138 || p == 139 || p == 134 || p == 135;
}

// log2(MaxFrameNum) of an SPS NAL (header byte first); 0 when it is cut short, has a separate colour plane,
// or a scaling matrix (not handled here).
unsigned sps_frame_num_bits(const uint8_t *nal, size_t len) {
    if (len < 5) return 0;
    std::vector<uint8_t> r = unescape(nal + 1, len - 1);
    Bits b{r};
    unsigned profile = b.u(8);
    b.u(8);                       // constraint flags and reserved bits
    b.u(8);                       // level_idc
    b.ue();                       // seq_parameter_set_id
    if (high_profile(profile)) {
        uint32_t chroma = b.ue();
        if (chroma == 3) return 0;    // separate_colour_plane_flag would be read here; not handled
        b.ue();                       // bit_depth_luma_minus8
        b.ue();                       // bit_depth_chroma_minus8
        b.u(1);                       // qpprime_y_zero_transform_bypass_flag
        if (b.u(1)) return 0;         // seq_scaling_matrix_present_flag
    }
    uint32_t lg = b.ue() + 4;         // log2_max_frame_num_minus4 + 4
    if (b.bad || lg > 16) return 0;
    return lg;
}

void put_bits(std::vector<uint8_t> &r, size_t pos, unsigned n, uint32_t v) {
    for (unsigned i = 0; i < n; ++i) {
        size_t p = pos + i;
        uint8_t m = (uint8_t)(0x80 >> (p % 8));
        if ((v >> (n - 1 - i)) & 1) r[p / 8] |= m;
        else r[p / 8] &= (uint8_t)~m;
    }
}

}  // namespace

std::vector<uint8_t> FrameNumRenumber::apply(const std::vector<uint8_t> &in) {
    std::vector<size_t> sc = start_codes(in);

    // an SPS in the picture sets the frame_num length (the stream repeats it)
    for (size_t k = 0; k < sc.size(); ++k) {
        size_t b = sc[k];
        size_t e = k + 1 < sc.size() ? sc[k + 1] - 3 : in.size();
        if (b < e && (in[b] & 0x1f) == 7) bits_ = sps_frame_num_bits(&in[b], e - b);
    }
    if (bits_ == 0) { unchanged_++; return in; }

    const uint32_t max = (uint32_t)1 << bits_;
    std::vector<uint8_t> out;
    out.reserve(in.size() + 16);
    size_t done = 0;                  // bytes of `in` already copied
    bool have_value = false;
    uint32_t value = 0;
    bool is_ref = false;

    for (size_t k = 0; k < sc.size(); ++k) {
        size_t b = sc[k];
        size_t e = k + 1 < sc.size() ? sc[k + 1] - 3 : in.size();
        while (e > b && in[e - 1] == 0) e--;   // zeros before the next start code are copied as they are
        if (b >= e) continue;
        int type = in[b] & 0x1f;
        if (type != 1 && type != 5) continue;
        if (e - b < 3) { unchanged_++; return in; }

        if (!have_value) {
            have_value = true;
            is_ref = ((in[b] >> 5) & 3) != 0;
            value = type == 5 ? 0 : next_;   // an IDR picture is frame_num 0
        }

        std::vector<uint8_t> r = unescape(&in[b + 1], e - b - 1);
        Bits hb{r};
        hb.ue();                             // first_mb_in_slice
        hb.ue();                             // slice_type
        hb.ue();                             // pic_parameter_set_id
        size_t pos = hb.pos;
        if (hb.bad || pos + bits_ > r.size() * 8) { unchanged_++; return in; }
        put_bits(r, pos, bits_, value);

        out.insert(out.end(), in.begin() + done, in.begin() + b);
        out.push_back(in[b]);
        std::vector<uint8_t> esc = escape(r);
        out.insert(out.end(), esc.begin(), esc.end());
        done = e;
    }

    if (!have_value) { unchanged_++; return in; }   // no slice in the picture: nothing to number
    out.insert(out.end(), in.begin() + done, in.end());
    if (is_ref) next_ = (value + 1) % max;
    rewritten_++;
    return out;
}
