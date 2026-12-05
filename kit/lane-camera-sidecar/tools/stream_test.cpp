// SPDX-License-Identifier: GPL-3.0-or-later
// stream_test: the live H.264 path (host only): the splitter into pictures (AUD streams and streams without
// AUDs), and the RTP depacketizer (RFC 6184: single NAL, STAP-A, FU-A) that the camera's packets need.
#include <cstdio>
#include <vector>
#include "../src/au_stream.h"
#include "../src/rtp_h264.h"
#include "../src/sps.h"

static int failures = 0;
static void check(bool ok, const char *what) {
    std::printf("%s: %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) failures++;
}

static std::vector<uint8_t> build(int pictures) {
    std::vector<uint8_t> v;
    for (int k = 0; k < pictures; ++k) {
        v.insert(v.end(), {0, 0, 0, 1, 0x09, 0xf0});                       // AUD
        v.insert(v.end(), {0, 0, 0, 1, 0x06, 0x05, 0x14});                 // SEI, user data, 20 bytes
        for (int b = 0; b < 16; ++b) v.push_back(0x11);                    // UUID
        v.insert(v.end(), {0x01, 0x33, 0x32, (uint8_t)(k % 2 == 0 ? 9 : 10), 0x80});
        v.insert(v.end(), {0, 0, 0, 1, (uint8_t)(k == 0 ? 0x65 : 0x41), 0x9a, 0x00, 0x12});   // slice
    }
    return v;
}

static std::vector<StreamPicture> run(const std::vector<uint8_t> &s, size_t piece) {
    AnnexBStream st;
    std::vector<StreamPicture> all;
    for (size_t at = 0; at < s.size(); at += piece) {
        size_t n = s.size() - at < piece ? s.size() - at : piece;
        for (StreamPicture &p : st.feed(s.data() + at, n)) all.push_back(p);
    }
    return all;
}

typedef std::vector<uint8_t> Bytes;

static void put_nal(Bytes &v, const Bytes &nal) {
    v.insert(v.end(), {0, 0, 0, 1});
    v.insert(v.end(), nal.begin(), nal.end());
}

static Bytes sei_nal(int tag) {   // recorder pair SEI: user data unregistered, UUID then "01 33 32 <tag>"
    Bytes n = {0x06, 0x05, 0x14};
    for (int b = 0; b < 16; ++b) n.push_back(0x11);
    n.insert(n.end(), {0x01, 0x33, 0x32, (uint8_t)tag, 0x80});
    return n;
}

static Bytes slice_nal(bool first, size_t size) {   // first: first_mb_in_slice == 0 (first bit 1), no zero bytes
    Bytes n = {0x41, (uint8_t)(first ? 0x80 : 0x40)};
    for (size_t i = 2; i < size; ++i) n.push_back((uint8_t)(0x55 + i % 7));
    return n;
}

static Bytes make_rtp(uint16_t seq, const Bytes &payload) {
    Bytes p = {0x80, 0x60, (uint8_t)(seq >> 8), (uint8_t)seq, 0, 0, 0x39, 0x4a, 0x41, 0x20, 0xdb, 0x95};
    p.insert(p.end(), payload.begin(), payload.end());
    return p;
}

// NAL units to RTP packets: single NAL unit packets up to 1200 bytes, FU-A above that
static std::vector<Bytes> packetize(const std::vector<Bytes> &nals, uint16_t &seq) {
    std::vector<Bytes> out;
    for (const Bytes &nal : nals) {
        if (nal.size() <= 1200) {
            out.push_back(make_rtp(seq++, nal));
            continue;
        }
        size_t pos = 1;
        bool first = true;
        while (pos < nal.size()) {
            size_t len = nal.size() - pos < 1100 ? nal.size() - pos : 1100;
            const bool last = pos + len == nal.size();
            Bytes pl = {(uint8_t)((nal[0] & 0xe0) | 28),
                        (uint8_t)((first ? 0x80 : 0) | (last ? 0x40 : 0) | (nal[0] & 0x1f))};
            pl.insert(pl.end(), nal.begin() + pos, nal.begin() + pos + len);
            out.push_back(make_rtp(seq++, pl));
            pos += len;
            first = false;
        }
    }
    return out;
}

static Bytes annexb_of(const std::vector<Bytes> &nals) {
    Bytes v;
    for (const Bytes &n : nals) put_nal(v, n);
    return v;
}

static Bytes depacketize(const std::vector<Bytes> &packets, unsigned long *lost) {
    RtpH264 r;
    Bytes out;
    for (const Bytes &p : packets) r.feed(p.data(), p.size(), out);
    if (lost) *lost = r.lost();
    return out;
}

// pictures without AUDs: recorder SEI, first slice, second slice (the RTP camera stream has no AUDs)
static std::vector<Bytes> pictures_without_aud(int pictures) {
    std::vector<Bytes> nals;
    for (int k = 0; k < pictures; ++k) {
        nals.push_back(sei_nal(k % 2 == 0 ? 9 : 10));
        nals.push_back(slice_nal(true, 3000));
        nals.push_back(slice_nal(false, 200));
    }
    return nals;
}

static void rtp_tests() {
    // 1. the depacketized stream is the NAL units, Annex B, in order
    std::vector<Bytes> nals = pictures_without_aud(6);
    uint16_t seq = 100;
    std::vector<Bytes> pk = packetize(nals, seq);
    unsigned long lost = 99;
    Bytes out = depacketize(pk, &lost);
    check(out == annexb_of(nals) && lost == 0, "RTP: FU-A and single NAL units come back as the same Annex B, no loss");

    // 2. the splitter cuts the pictures without AUDs: five complete (the last waits), tags alternate, two slices each
    AnnexBStream st;
    std::vector<StreamPicture> pics = st.feed(out.data(), out.size());
    bool good = pics.size() == 5;
    for (size_t k = 0; good && k < pics.size(); ++k)
        good = pics[k].tag == (k % 2 == 0 ? 9 : 10) && pics[k].slices == 2;
    check(good, "RTP: pictures without AUDs: five out, tags 9,10,9,10,9, two slices each");

    // 3. STAP-A: SPS and PPS in one packet
    Bytes sps = {0x67, 0x42, 0x40, 0x1f}, pps = {0x68, 0xce, 0x3c, 0x80};
    Bytes stap = {0x78, 0, (uint8_t)sps.size()};
    stap.insert(stap.end(), sps.begin(), sps.end());
    stap.push_back(0);
    stap.push_back((uint8_t)pps.size());
    stap.insert(stap.end(), pps.begin(), pps.end());
    unsigned long l3 = 99;
    Bytes o3 = depacketize({make_rtp(1, stap)}, &l3);
    check(o3 == annexb_of({sps, pps}), "RTP: STAP-A gives the SPS and the PPS");

    // 4. a lost fragment: the rest of that NAL unit is dropped, the loss is counted, the next NAL unit is intact
    uint16_t s4 = 500;
    std::vector<Bytes> big = packetize({slice_nal(true, 3000)}, s4);
    std::vector<Bytes> next = packetize({sei_nal(9)}, s4);
    big.erase(big.begin() + 1);   // drop the middle fragment
    big.insert(big.end(), next.begin(), next.end());
    unsigned long l4 = 0;
    Bytes o4 = depacketize(big, &l4);
    check(l4 == 1 && o4.size() == 4 + 1 + 1100 + annexb_of({sei_nal(9)}).size(),
          "RTP: lost fragment: the rest of its NAL unit is dropped, one packet counted lost");

    // 5. a packet that is not RTP is refused
    RtpH264 r;
    Bytes junk = {0, 0, 0, 1, 0x09, 0xf0}, sink;
    check(!r.feed(junk.data(), junk.size(), sink), "RTP: not version 2 is refused");
}

static void sps_tests() {
    // a 1920x1080 High profile SPS (cropped from 1088 lines), with a VUI frame rate
    const uint8_t sps[] = {0x67, 0x64, 0x00, 0x28, 0xac, 0xd9, 0x40, 0x78, 0x02, 0x27, 0xe5, 0xc0, 0x44, 0x00, 0x00,
                           0x03, 0x00, 0x04, 0x00, 0x00, 0x03, 0x00, 0xf0, 0x3c, 0x60, 0xc6, 0x58};
    SpsInfo s;
    check(parse_sps(sps, sizeof sps, s), "SPS: parses");
    check(s.profile == 100 && s.level == 40, "SPS: High profile, level 4.0");
    check(s.width == 1920 && s.height == 1080, "SPS: 1920x1080 after cropping");
    // the same SPS behind an AUD, as find_sps sees it in the Annex B bytes
    Bytes annexb = {0, 0, 0, 1, 0x09, 0xf0};
    put_nal(annexb, Bytes(sps, sps + sizeof sps));
    SpsInfo f;
    check(find_sps(annexb.data(), annexb.size(), f) && f.width == 1920, "SPS: found in Annex B after an AUD");
    check(!parse_sps(sps, 3, f), "SPS: a cut NAL unit is refused");
}

int main() {
    sps_tests();
    rtp_tests();
    std::vector<uint8_t> s = build(6);
    std::vector<StreamPicture> whole = run(s, s.size());
    check(whole.size() == 5, "six pictures in: five out (the last waits for the next AUD)");
    bool tags = whole.size() == 5;
    for (size_t k = 0; tags && k < whole.size(); ++k) tags = whole[k].tag == (k % 2 == 0 ? 9 : 10) && whole[k].slices == 1;
    check(tags, "tags 9,10,9,10,9 and one slice each");
    check(whole.size() > 0 && whole[0].annexb.size() > 6 && whole[0].annexb[4] == 0x09, "picture starts with its AUD");

    bool same = true;
    for (size_t piece = 1; piece <= 13; ++piece) {
        std::vector<StreamPicture> p = run(s, piece);
        if (p.size() != whole.size()) { same = false; break; }
        for (size_t k = 0; k < p.size(); ++k)
            if (p[k].tag != whole[k].tag || p[k].annexb != whole[k].annexb) same = false;
    }
    check(same, "the same pictures whatever the size of the pieces (1..13 bytes)");

    std::printf(failures == 0 ? "stream_test: all checks passed\n" : "stream_test: %d check(s) failed\n", failures);
    return failures == 0 ? 0 : 1;
}
