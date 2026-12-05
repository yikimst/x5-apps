// SPDX-License-Identifier: GPL-3.0-or-later
// clip_inspect: offline check of a recorder .ts clip (a host tool, not for the unit).
// Splits the H.264 video of the TS into pictures (src/ts_demux), counts IDR pictures and
// pair tags, and with --every N writes every Nth picture as an Annex B file.
//
//   clip_inspect FILE.ts [--every N] [--dump DIR]
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include <vector>
#include <sys/stat.h>
#include "../src/ts_demux.h"

static std::vector<uint8_t> read_file(const char *path) {
    std::vector<uint8_t> d;
    FILE *f = std::fopen(path, "rb");
    if (!f) { std::perror(path); std::exit(1); }
    uint8_t buf[65536];
    size_t n;
    while ((n = std::fread(buf, 1, sizeof buf, f)) > 0) d.insert(d.end(), buf, buf + n);
    std::fclose(f);
    return d;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        std::fprintf(stderr, "usage: clip_inspect FILE.ts [--every N] [--dump DIR]\n");
        return 2;
    }
    size_t every = 0;
    const char *dump = nullptr;
    for (int i = 2; i < argc; ++i) {
        if (!std::strcmp(argv[i], "--every") && i + 1 < argc) every = (size_t)std::atoi(argv[++i]);
        else if (!std::strcmp(argv[i], "--dump") && i + 1 < argc) dump = argv[++i];
        else { std::fprintf(stderr, "bad argument: %s\n", argv[i]); return 2; }
    }

    std::vector<uint8_t> d = read_file(argv[1]);
    std::vector<DemuxPicture> pics = demux_pictures(d);
    if (pics.empty()) { std::fprintf(stderr, "no H.264 video PID found\n"); return 1; }

    size_t idr = 0, notag = 0;
    std::map<int, size_t> per_tag;
    for (const DemuxPicture &p : pics) {
        if (p.idr) idr++;
        if (p.tag < 0) notag++;
        per_tag[p.tag]++;
    }
    std::printf("pictures %zu, IDR pictures %zu, pictures without tag %zu\n", pics.size(), idr, notag);
    for (const auto &kv : per_tag) std::printf("tag %d: %zu pictures\n", kv.first, kv.second);

    if (every > 0) {
        if (dump) (void)mkdir(dump, 0755);
        std::map<int, size_t> sel;
        size_t total = 0;
        for (const DemuxPicture &p : pics) {
            if (p.index % every != 0) continue;
            total++;
            sel[p.tag]++;
            if (dump) {
                std::string name = std::string(dump) + "/pic_" + std::to_string(p.index) + "_tag" +
                                   std::to_string(p.tag) + ".h264";
                FILE *f = std::fopen(name.c_str(), "wb");
                if (!f) { std::perror(name.c_str()); return 1; }
                std::fwrite(p.annexb.data(), 1, p.annexb.size(), f);
                std::fclose(f);
            }
        }
        std::printf("every %zu: %zu pictures selected\n", every, total);
        for (const auto &kv : sel) std::printf("  selected tag %d: %zu\n", kv.first, kv.second);
    }
    return 0;
}
