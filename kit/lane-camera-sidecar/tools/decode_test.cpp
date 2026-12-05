// SPDX-License-Identifier: GPL-3.0-or-later
// decode_test: decodes every picture file in a folder (from clip_inspect --dump) with
// the host decoder and reports size and time per picture. Host only; needs ffmpeg in PATH.
//
//   decode_test DIR WIDTH HEIGHT
#include <chrono>
#include <utility>
#include <cstdio>
#include <cstdlib>
#include <algorithm>
#include <dirent.h>
#include <string>
#include <vector>
#include "../src/frame_decoder.h"

// Host decoder: writes the picture to a temp file and runs the ffmpeg CLI for one frame.
class FfmpegCliDecoder : public FrameDecoder {
public:
    FfmpegCliDecoder(int w, int h, std::string tmp) : w_(w), h_(h), tmp_(std::move(tmp)) {}
    bool decode(const std::vector<uint8_t> &annexb, Frame &out) override {
        FILE *f = std::fopen(tmp_.c_str(), "wb");
        if (!f) return false;
        std::fwrite(annexb.data(), 1, annexb.size(), f);
        std::fclose(f);
        // showall: the stream has no IDR or recovery point, so ffmpeg would otherwise drop non-key I pictures.
        std::string cmd = "ffmpeg -v error -flags2 showall -f h264 -i " + tmp_ + " -frames:v 1 -f rawvideo -pix_fmt nv12 -";
        FILE *p = popen(cmd.c_str(), "r");
        if (!p) return false;
        size_t need = (size_t)w_ * h_ * 3 / 2;
        out.width = w_;
        out.height = h_;
        out.nv12.assign(need, 0);
        size_t got = std::fread(out.nv12.data(), 1, need, p);
        int rc = pclose(p);
        return got == need && rc == 0;
    }
private:
    int w_, h_;
    std::string tmp_;
};

int main(int argc, char **argv) {
    if (argc != 4) {
        std::fprintf(stderr, "usage: decode_test DIR WIDTH HEIGHT\n");
        return 2;
    }
    std::string dir = argv[1];
    int w = std::atoi(argv[2]), h = std::atoi(argv[3]);
    std::vector<std::string> files;
    DIR *d = opendir(dir.c_str());
    if (!d) { std::perror(dir.c_str()); return 1; }
    while (struct dirent *e = readdir(d)) {
        std::string n = e->d_name;
        if (n.size() > 5 && n.substr(n.size() - 5) == ".h264") files.push_back(n);
    }
    closedir(d);
    std::sort(files.begin(), files.end());

    FfmpegCliDecoder dec(w, h, "/tmp/decode_test_pic.h264");
    size_t ok = 0, bad = 0;
    double total_ms = 0.0;
    for (const std::string &n : files) {
        std::vector<uint8_t> bytes;
        FILE *f = std::fopen((dir + "/" + n).c_str(), "rb");
        if (!f) { bad++; continue; }
        uint8_t buf[65536];
        size_t r;
        while ((r = std::fread(buf, 1, sizeof buf, f)) > 0) bytes.insert(bytes.end(), buf, buf + r);
        std::fclose(f);

        Frame fr;
        auto t0 = std::chrono::steady_clock::now();
        bool good = dec.decode(bytes, fr);
        auto t1 = std::chrono::steady_clock::now();
        double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
        total_ms += ms;
        if (good) ok++; else { bad++; std::printf("FAIL %s\n", n.c_str()); }
    }
    std::printf("decoded %zu of %zu pictures, avg %.1f ms each (PC, ffmpeg CLI: includes process start)\n",
                ok, files.size(), files.empty() ? 0.0 : total_ms / files.size());
    return bad == 0 ? 0 : 1;
}
