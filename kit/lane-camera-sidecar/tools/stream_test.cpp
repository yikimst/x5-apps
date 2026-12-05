// SPDX-License-Identifier: GPL-3.0-or-later
// stream_test: the live H.264 splitter (host only). A synthetic stream of AUD + recorder SEI + slice
// pictures, fed whole and in odd-sized pieces, must give the same pictures with the same tags.
#include <cstdio>
#include <vector>
#include "../src/au_stream.h"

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

int main() {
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
