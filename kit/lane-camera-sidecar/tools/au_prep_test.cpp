// SPDX-License-Identifier: GPL-3.0-or-later
// au_prep_test: prepare every picture in a dump folder (clip_inspect --dump), then decode
// each one with ffmpeg WITHOUT showall. All intra pictures should come out.
//
//   au_prep_test DIR
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <dirent.h>
#include <string>
#include <vector>
#include "../src/au_prep.h"

int main(int argc, char **argv) {
    if (argc != 2) { std::fprintf(stderr, "usage: au_prep_test DIR\n"); return 2; }
    std::string dir = argv[1];
    std::vector<std::string> files;
    DIR *d = opendir(dir.c_str());
    if (!d) { std::perror(dir.c_str()); return 1; }
    while (struct dirent *e = readdir(d)) {
        std::string n = e->d_name;
        if (n.size() > 5 && n.substr(n.size() - 5) == ".h264") files.push_back(n);
    }
    closedir(d);
    std::sort(files.begin(), files.end());

    size_t intra = 0, decoded = 0, failed = 0;
    const std::string tmp = "/tmp/au_prep_one.h264";
    for (const std::string &n : files) {
        std::vector<uint8_t> in;
        FILE *f = std::fopen((dir + "/" + n).c_str(), "rb");
        if (!f) { failed++; continue; }
        uint8_t buf[65536];
        size_t r;
        while ((r = std::fread(buf, 1, sizeof buf, f)) > 0) in.insert(in.end(), buf, buf + r);
        std::fclose(f);

        if (is_intra_picture(in)) intra++;
        std::vector<uint8_t> out = prepare_picture(in);
        FILE *w = std::fopen(tmp.c_str(), "wb");
        if (!w) { failed++; continue; }
        std::fwrite(out.data(), 1, out.size(), w);
        std::fclose(w);
        std::string cmd = "ffmpeg -v error -f h264 -i " + tmp + " -frames:v 1 -f rawvideo -pix_fmt nv12 - | wc -c";
        FILE *p = popen(cmd.c_str(), "r");
        size_t bytes = 0;
        if (p) { if (std::fscanf(p, "%zu", &bytes) != 1) bytes = 0; pclose(p); }
        if (bytes == 1280UL * 480 * 3 / 2) decoded++;
        else { failed++; std::printf("no frame: %s\n", n.c_str()); }
    }
    std::printf("pictures %zu, intra %zu, decoded without showall %zu, failed %zu\n",
                files.size(), intra, decoded, failed);
    return failed == 0 ? 0 : 1;
}
