// SPDX-License-Identifier: GPL-3.0-or-later
// gpu_test: decodes an Annex B H.264 file on the unit's GPU with the same H264Decoder as the sidecar. The file is cut
// into access units at each AUD (NAL type 9), so a clip made with AUDs (ffmpeg aud=1) decodes picture by picture.
// Used to tell a stream problem from a surface problem: a standard IDR clip that decodes here means the GPU path works.
#include <cstdio>
#include <string>
#include <vector>

#include "../src/h264_decoder.h"

namespace {

unsigned long g_frames = 0;

void on_frame(void *, const DecodedFrame &f) {
    ++g_frames;
    if (g_frames == 1) std::fprintf(stderr, "gpu_test: first frame %dx%d\n", f.width, f.height);
}

}  // namespace

int main(int argc, char **argv) {
    if (argc < 2) {
        std::fprintf(stderr, "usage: gpu_test <file.h264>\n");
        return 2;
    }
    FILE *fp = std::fopen(argv[1], "rb");
    if (!fp) {
        std::fprintf(stderr, "gpu_test: cannot open %s\n", argv[1]);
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
    std::fprintf(stderr, "gpu_test: %zu bytes, %zu access units\n", all.size(), aud.size());

    H264Decoder dec;
    std::string err;
    if (!dec.open(&err)) {
        std::fprintf(stderr, "gpu_test: open failed: %s\n", err.c_str());
        return 1;
    }
    unsigned long pictures = 0;
    for (size_t k = 0; k < aud.size(); ++k) {
        const size_t begin = aud[k];
        const size_t end = k + 1 < aud.size() ? aud[k + 1] : all.size();
        dec.decode(all.data() + begin, end - begin, on_frame, nullptr);
        ++pictures;
    }
    std::fprintf(stderr, "gpu_test: %lu pictures, %lu frames, decoder %s\n", pictures, g_frames,
                 dec.usable() ? "usable" : "failed");
    return g_frames > 0 ? 0 : 1;
}
