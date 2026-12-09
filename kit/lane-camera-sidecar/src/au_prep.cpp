// SPDX-License-Identifier: GPL-3.0-or-later
#include "au_prep.h"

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

struct BitReader {
    const uint8_t *p;
    size_t n;
    size_t pos = 0;
    int bit() {
        if (pos / 8 >= n) return 0;
        int v = (p[pos / 8] >> (7 - pos % 8)) & 1;
        pos++;
        return v;
    }
    uint32_t ue() {
        int zeros = 0;
        while (bit() == 0 && zeros < 31) zeros++;
        uint32_t v = (1u << zeros) - 1;
        for (int i = 0; i < zeros; i++) v += (uint32_t)bit() << (zeros - 1 - i);
        return v;
    }
};

}  // namespace

bool is_intra_picture(const std::vector<uint8_t> &annexb) {
    std::vector<size_t> sc = start_codes(annexb);
    for (size_t k = 0; k < sc.size(); ++k) {
        size_t b = sc[k];
        size_t e = k + 1 < sc.size() ? sc[k + 1] - 3 : annexb.size();
        if (b >= e) continue;
        int type = annexb[b] & 0x1f;
        if (type != 1 && type != 5) continue;
        // slice header: first_mb_in_slice, then slice_type (the header bytes are read as-is)
        BitReader r{&annexb[b + 1], e - b - 1};
        r.ue();
        uint32_t st = r.ue();
        return st % 5 == 2;
    }
    return false;
}

std::vector<uint8_t> prepare_picture(const std::vector<uint8_t> &input) {
    // 0.1.67: an access unit delimiter (AUD) first, unless the picture has one. The camera's stream has no AUDs, so the
    // decoder could not tell where a picture ends; with the AUD each picture is complete when it is fed.
    static const uint8_t kAud[] = {0x00, 0x00, 0x00, 0x01, 0x09, 0xF0};
    std::vector<uint8_t> with_aud;
    {
        const std::vector<size_t> first = start_codes(input);
        const bool has_aud = !first.empty() && first[0] < input.size() && (input[first[0]] & 0x1f) == 9;
        if (has_aud) {
            with_aud = input;
        } else {
            with_aud.reserve(input.size() + sizeof kAud);
            with_aud.insert(with_aud.end(), kAud, kAud + sizeof kAud);
            with_aud.insert(with_aud.end(), input.begin(), input.end());
        }
    }
    const std::vector<uint8_t> &annexb = with_aud;
    if (!is_intra_picture(annexb)) return annexb;
    // recovery point SEI: 06 (SEI), 06 (recovery point), 01 (size), C4 (ue(0), exact=1, broken=0, slice group 0), 80
    static const uint8_t kRecoveryPoint[] = {0x00, 0x00, 0x00, 0x01, 0x06, 0x06, 0x01, 0xC4, 0x80};
    std::vector<size_t> sc = start_codes(annexb);
    // insert right before the first slice: an SEI must come after the AUD, SPS and PPS and before the first VCL NAL
    // (the camera's pictures are AUD, SPS, PPS, SEI, slice)
    size_t at = annexb.size();
    for (size_t k = 0; k < sc.size(); ++k) {
        const size_t b = sc[k];
        const size_t e = k + 1 < sc.size() ? sc[k + 1] - 3 : annexb.size();
        if (b < e && ((annexb[b] & 0x1f) == 1 || (annexb[b] & 0x1f) == 5)) { at = b - 3; break; }
    }
    if (at > 0 && annexb[at - 1] == 0) at--;   // keep a 4-byte start code of the slice intact
    std::vector<uint8_t> out;
    out.reserve(annexb.size() + sizeof kRecoveryPoint);
    out.insert(out.end(), annexb.begin(), annexb.begin() + at);
    out.insert(out.end(), kRecoveryPoint, kRecoveryPoint + sizeof kRecoveryPoint);
    out.insert(out.end(), annexb.begin() + at, annexb.end());
    return out;
}
