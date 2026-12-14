// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: one chunk of Annex-B H.264 (its MGYI index says where each access unit is and its time) -> the same
// picture at 480p, 800 kbit/s, Annex-B, with its own MGYI index (the new records' times are the source's).
// Usage: rideani-aniscaler <in.h264> <in.idx> <out.h264> <out.idx> [--h 480] [--kbps 800]
#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include <execinfo.h>
#include <unistd.h>

#include "scale_decoder.h"
#include "encoder.h"

using woc::Decoder;
using woc::VideoFrame;

namespace {

struct Rec {
    uint32_t pts_ms;
    uint64_t pos;
    uint32_t size;
    uint8_t key;
};

/* 0.1.98: a crash prints its signal and a backtrace to stderr (the daemon logs every stderr line), then ends. */
void on_fatal(int sig)
{
    const char head[] = "rideani-aniscaler: fatal signal ";
    ssize_t r = write(2, head, sizeof head - 1);
    char num[8];
    int k = 0;
    int v = sig;
    do { num[k++] = (char)('0' + v % 10); v /= 10; } while (v && k < 7);
    while (k) { char c = num[--k]; r = write(2, &c, 1); }
    r = write(2, "\n", 1);
    void *bt[32];
    int nbt = backtrace(bt, 32);
    backtrace_symbols_fd(bt, nbt, 2);
    (void)r;
    _exit(128 + sig);
}

/* Milliseconds since t0, for the timing log. */
double elapsed_ms(std::chrono::steady_clock::time_point t0)
{
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
}

bool read_file(const char *path, std::vector<uint8_t> &out)
{
    std::ifstream f(path, std::ios::binary);
    if (!f) return false;
    out.assign((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
    return true;
}

uint32_t le32(const uint8_t *p) { return p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t)p[3] << 24); }
uint16_t le16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
void put16(std::vector<uint8_t> &b, uint16_t v) { b.push_back(v & 0xff); b.push_back(v >> 8); }
void put32(std::vector<uint8_t> &b, uint32_t v)
{
    for (int i = 0; i < 4; i++) b.push_back((v >> (8 * i)) & 0xff);
}

// MGYI (yt/proxy/mgyi.py): 32-byte header ("MGYI", u16 version 1, u16 w, h, fps_num, fps_den, pad, u32 count at 16,
// u32 codec at 20 (0 = H.264 Annex-B), pad), then 17-byte records: u32 pts_ms, u64 pos, u32 size, u8 key.
bool read_index(const char *path, uint16_t &fps_num, uint16_t &fps_den, std::vector<Rec> &recs, std::string &err)
{
    std::vector<uint8_t> b;
    if (!read_file(path, b) || b.size() < 32) { err = std::string("index: cannot read ") + path; return false; }
    if (memcmp(b.data(), "MGYI", 4) != 0 || le16(b.data() + 4) != 1) { err = "index: not an MGYI v1 file"; return false; }
    if (le32(b.data() + 20) != 0) { err = "index: not H.264"; return false; }
    fps_num = le16(b.data() + 10);   // header: magic 0, version 4, w 6, h 8, fps_num 10, fps_den 12, count 16, codec 20
    fps_den = le16(b.data() + 12);
    const uint32_t n = le32(b.data() + 16);
    if (b.size() < 32 + (size_t)n * 17) { err = "index: truncated"; return false; }
    recs.clear();
    for (uint32_t i = 0; i < n; i++) {
        const uint8_t *r = b.data() + 32 + (size_t)i * 17;
        recs.push_back(Rec{le32(r), (uint64_t)le32(r + 4) | ((uint64_t)le32(r + 8) << 32), le32(r + 12), r[16]});
    }
    return true;
}

// 0.1.135: NAL unit types present in an Annex-B buffer, as a bit mask (1 << type)
uint32_t nal_types(const uint8_t *p, size_t n)
{
    uint32_t m = 0;
    for (size_t i = 0; i + 3 < n; i++) {
        if (p[i] == 0 && p[i + 1] == 0 && p[i + 2] == 1) {
            m |= 1u << (p[i + 3] & 0x1f);
            i += 2;
        }
    }
    return m;
}

// 0.1.135: every keyframe of the written chunk: its index record, and the NAL types of its bytes (SPS 7, PPS 8, IDR 5)
void log_keyframes(const char *path, const std::vector<Rec> &recs)
{
    std::ifstream rf(path, std::ios::binary);
    size_t nk = 0, nsps = 0, npps = 0;
    std::vector<uint8_t> kb;
    for (size_t i = 0; i < recs.size(); i++) {
        const Rec &r = recs[i];
        if (!r.key) continue;
        nk++;
        kb.assign(r.size, 0);
        rf.clear();
        rf.seekg((std::streamoff)r.pos);
        rf.read((char *)kb.data(), (std::streamsize)r.size);
        const size_t got = (size_t)rf.gcount();
        const uint32_t m = nal_types(kb.data(), got);
        if (m & (1u << 7)) nsps++;
        if (m & (1u << 8)) npps++;
        fprintf(stderr, "rideani-aniscaler: keyframe rec %zu: pts %u ms, pos %llu, size %u (read %zu), NAL types 0x%x (SPS %d PPS %d IDR %d)\n",
                i, r.pts_ms, (unsigned long long)r.pos, r.size, got, m, (m >> 7) & 1, (m >> 8) & 1, (m >> 5) & 1);
    }
    fprintf(stderr, "rideani-aniscaler: keyframes in chunk %zu, with SPS %zu, with PPS %zu (of %zu records)\n",
            nk, nsps, npps, recs.size());
}

bool write_index(const char *path, uint16_t w, uint16_t h, uint16_t fps_num, uint16_t fps_den,
                 const std::vector<Rec> &recs, std::string &err)
{
    std::vector<uint8_t> b;
    b.insert(b.end(), {'M', 'G', 'Y', 'I'});
    put16(b, 1);
    put16(b, w);
    put16(b, h);
    put16(b, fps_num);
    put16(b, fps_den);
    b.push_back(0);
    b.push_back(0);
    put32(b, (uint32_t)recs.size());
    b.insert(b.end(), {0, 0, 0, 0});   // codec 0: H.264 Annex-B
    b.insert(b.end(), 8, 0);
    for (const Rec &r : recs) {
        put32(b, r.pts_ms);
        put32(b, (uint32_t)(r.pos & 0xffffffffu));
        put32(b, (uint32_t)(r.pos >> 32));
        put32(b, r.size);
        b.push_back(r.key);
    }
    std::ofstream f(path, std::ios::binary | std::ios::trunc);
    if (!f) { err = std::string("index: cannot write ") + path; return false; }
    f.write((const char *)b.data(), (std::streamsize)b.size());
    return (bool)f;
}

}  // namespace

int main(int argc, char **argv)
{
    signal(SIGSEGV, on_fatal);
    signal(SIGBUS, on_fatal);
    signal(SIGABRT, on_fatal);
    signal(SIGFPE, on_fatal);
    signal(SIGILL, on_fatal);
    if (argc < 5) {
        fprintf(stderr, "usage: rideani-aniscaler <in.h264> <in.idx> <out.h264> <out.idx> [--h 480] [--kbps 800]\n");
        return 2;
    }
    const char *in_path = argv[1], *in_idx = argv[2], *out_path = argv[3], *out_idx = argv[4];
    uint32_t out_h = 480, kbps = 800;
    for (int i = 5; i + 1 < argc; i += 2) {
        if (!strcmp(argv[i], "--h")) out_h = (uint32_t)atoi(argv[i + 1]);
        else if (!strcmp(argv[i], "--kbps")) kbps = (uint32_t)atoi(argv[i + 1]);
        else { fprintf(stderr, "rideani-aniscaler: unknown option %s\n", argv[i]); return 2; }
    }
    const uint32_t out_w = (out_h * 16 / 9) & ~1u;   // 16:9 at 480: 852 x 480 (fit, bars when the shape differs)

    std::string err;
    std::vector<uint8_t> data;
    std::vector<Rec> recs;
    uint16_t fps_num = 0, fps_den = 0;
    if (!read_file(in_path, data)) { fprintf(stderr, "rideani-aniscaler: cannot read %s\n", in_path); return 1; }
    if (!read_index(in_idx, fps_num, fps_den, recs, err)) { fprintf(stderr, "rideani-aniscaler: %s\n", err.c_str()); return 1; }
    for (const Rec &r : recs)
        if (r.pos + r.size > data.size()) { fprintf(stderr, "rideani-aniscaler: index past the end of %s\n", in_path); return 1; }
    // 0.1.139: the input chunk, to compare with the output (bytes, access units, keyframes, bitrate)
    {
        size_t nk = 0;
        uint32_t t_min = 0xffffffffu, t_max = 0;
        for (const Rec &r : recs) {
            if (r.key) nk++;
            if (r.pts_ms < t_min) t_min = r.pts_ms;
            if (r.pts_ms > t_max) t_max = r.pts_ms;
        }
        const double dur_s = recs.empty() ? 0.0 : (double)(t_max - t_min) / 1000.0;
        fprintf(stderr, "rideani-aniscaler: input: %zu bytes, %zu access units, %zu keyframes, %.1f s, %.0f kbit/s, mean AU %.0f bytes\n",
                data.size(), recs.size(), nk, dur_s, dur_s > 0 ? data.size() * 8.0 / dur_s / 1000.0 : 0.0,
                recs.empty() ? 0.0 : (double)data.size() / (double)recs.size());
    }

    const auto t_start = std::chrono::steady_clock::now();
    Decoder dec;
    if (!dec.init(out_w, out_h, &err)) { fprintf(stderr, "rideani-aniscaler: decoder: %s\n", err.c_str()); return 1; }

    Encoder enc;
    bool opened = false, ok = true;
    std::vector<uint8_t> chunk;
    std::vector<EncFrame> efs;
    std::deque<uint32_t> pending;   // the time of each frame submitted to the encoder, in order (its output's time)
    std::vector<Rec> out_recs;
    std::ofstream fout(out_path, std::ios::binary | std::ios::trunc);
    if (!fout) { fprintf(stderr, "rideani-aniscaler: cannot write %s\n", out_path); return 1; }
    uint64_t out_pos = 0;
    double t_encode = 0, t_write = 0;   // ms: the encoder, and writing the chunk out

    // the frames the encoder has finished: each one's time is the next pending one (the order is kept)
    auto take = [&]() {
        size_t off = 0;
        for (const EncFrame &e : efs) {
            if (pending.empty()) { ok = false; err = "encoder gave a frame with no time"; break; }
            out_recs.push_back(Rec{pending.front(), out_pos, e.size, e.key});
            pending.pop_front();
            out_pos += e.size;
            off += e.size;
        }
        fout.write((const char *)chunk.data(), (std::streamsize)chunk.size());
        chunk.clear();
        efs.clear();
    };

    if (!enc.open(out_w, out_h, kbps, dec.device(), &err)) { fprintf(stderr, "rideani-aniscaler: encoder: %s\n", err.c_str()); return 1; }
    // VPP writes each picture into the encoder's own input (no copy): the encoder hands out its next buffer
    dec.set_buffers([&](uint8_t **y, uint8_t **uv, uint32_t *pitch) {
        std::string e;
        const auto t0 = std::chrono::steady_clock::now();
        const bool acq = enc.acquire(y, uv, pitch, chunk, efs, &e);
        t_encode += elapsed_ms(t0);
        if (!acq) { err = "encoder: " + e; ok = false; return false; }
        take();
        return true;
    });

    auto sink = [&](const VideoFrame &f) {
        if (!ok || !f.y) return;   // a frame without a picture is not encoded
        opened = true;
        pending.push_back(f.pts_ms < 0 ? 0 : (uint32_t)f.pts_ms);   // its bytes come out with its encoder slot
        std::string e;
        const auto te = std::chrono::steady_clock::now();
        const bool sub = enc.submit(&e);
        t_encode += elapsed_ms(te);
        if (!sub) { err = "encode: " + e; ok = false; }
    };

    for (size_t i = 0; i < recs.size(); i++) {
        const Rec &r = recs[i];
        if (!ok) break;
        // 0.1.65: progress for the daemon (its log and the preparing ring): records done of all
        if (i % 30 == 0) fprintf(stderr, "rideani-aniscaler: progress %zu %zu\n", i, recs.size());
        if (!dec.feed(data.data() + r.pos, r.size, sink, &err, /*end_of_au*/ true, /*picture*/ true, r.pts_ms)) {
            err = "decode: " + err;
            ok = false;
        }
    }
    if (ok) dec.flush(sink);
    if (ok && opened) {
        std::string e;
        if (!enc.flush(chunk, efs, &e)) { err = "flush: " + e; ok = false; }
        else take();
    }
    fprintf(stderr, "rideani-aniscaler: chunk bytes %llu, index records %zu\n",
            (unsigned long long)out_pos, out_recs.size());
    fout.close();
    enc.close();
    dec.shutdown();
    if (!ok) { fprintf(stderr, "rideani-aniscaler: %s\n", err.c_str()); return 1; }
    if (!opened) { fprintf(stderr, "rideani-aniscaler: no picture decoded\n"); return 1; }
    log_keyframes(out_path, out_recs);
    if (!write_index(out_idx, (uint16_t)out_w, (uint16_t)out_h, fps_num, fps_den, out_recs, err)) {
        fprintf(stderr, "rideani-aniscaler: %s\n", err.c_str());
        return 1;
    }
    fprintf(stderr, "rideani-aniscaler: timing: wall %.0f ms, encode %.0f ms, write %.0f ms\n",
            elapsed_ms(t_start), t_encode, t_write);
    fprintf(stderr, "rideani-aniscaler: %zu frames, %ux%u, %u kbit/s\n", out_recs.size(), out_w, out_h, kbps);
    return 0;
}
