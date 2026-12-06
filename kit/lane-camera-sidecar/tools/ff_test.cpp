// SPDX-License-Identifier: GPL-3.0-or-later
// ff_test: decodes an Annex B H.264 file on the unit with the sidecar's FFmpeg decoder. The file is cut into access
// units at each AUD (NAL type 9). Usage: ff_test <file.h264> [sw]   (sw: software decoding, no VA-API)
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include <time.h>

#include "../src/ff_h264.h"

namespace {

unsigned long g_frames = 0;

void on_frame(void *, const DecodedFrame &f) {
    ++g_frames;
    if (g_frames == 1) std::fprintf(stderr, "ff_test: first frame %dx%d\n", f.width, f.height);
}

double ms_between(const timespec &a, const timespec &b) {
    return (double)(b.tv_sec - a.tv_sec) * 1e3 + (double)(b.tv_nsec - a.tv_nsec) / 1e6;
}

}  // namespace

int main(int argc, char **argv) {
    if (argc < 2) {
        std::fprintf(stderr, "usage: ff_test <file.h264> [sw]\n");
        return 2;
    }
    const bool vaapi = !(argc > 2 && std::strcmp(argv[2], "sw") == 0);
    FILE *fp = std::fopen(argv[1], "rb");
    if (!fp) {
        std::fprintf(stderr, "ff_test: cannot open %s\n", argv[1]);
        return 2;
    }
    std::vector<uint8_t> all;
    uint8_t chunk[65536];
    size_t r;
    while ((r = std::fread(chunk, 1, sizeof chunk, fp)) > 0) all.insert(all.end(), chunk, chunk + r);
    std::fclose(fp);

    std::vector<size_t> aud;   // the offsets of the AUD start codes
    for (size_t i = 0; i + 4 <= all.size(); ++i)
        if (all[i] == 0 && all[i + 1] == 0 && all[i + 2] == 1 && (all[i + 3] & 0x1f) == 9) aud.push_back(i);
    std::fprintf(stderr, "ff_test: %zu bytes, %zu access units, %s\n", all.size(), aud.size(),
                 vaapi ? "VA-API" : "software");

    FfH264Decoder dec;
    std::string err;
    if (!dec.open(&err, vaapi)) {
        std::fprintf(stderr, "ff_test: open failed: %s\n", err.c_str());
        return 1;
    }
    unsigned long pictures = 0;
    double sum_ms = 0.0, max_ms = 0.0;
    for (size_t k = 0; k < aud.size(); ++k) {
        const size_t begin = aud[k];
        const size_t end = k + 1 < aud.size() ? aud[k + 1] : all.size();
        timespec t0, t1;
        clock_gettime(CLOCK_MONOTONIC, &t0);
        dec.decode(all.data() + begin, end - begin, on_frame, nullptr);
        clock_gettime(CLOCK_MONOTONIC, &t1);
        const double ms = ms_between(t0, t1);
        sum_ms += ms;
        if (ms > max_ms) max_ms = ms;
        ++pictures;
    }
    std::fprintf(stderr, "ff_test: %lu pictures, %lu frames, decoder %s\n", pictures, g_frames,
                 dec.usable() ? "usable" : "failed");
    if (pictures > 0)
        std::fprintf(stderr, "ff_test: %.2f ms per picture on average, max %.2f ms\n", sum_ms / (double)pictures, max_ms);
    return g_frames > 0 ? 0 : 1;
}
