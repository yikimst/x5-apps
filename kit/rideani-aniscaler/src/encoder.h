// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: the Intel Media SDK H.264 encoder (system memory in and out). One Encoder encodes one chunk: the
// first frame is an IDR, so the chunk starts a decodable sequence on its own.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

// One encoded frame, as it came out: its bytes' length in the output, and whether it is an IDR (a decodable start).
struct EncFrame {
    uint32_t size;
    uint8_t key;
};

class Encoder {
public:
    Encoder();
    ~Encoder();
    Encoder(const Encoder &) = delete;
    Encoder &operator=(const Encoder &) = delete;

    // w x h: even, the frames' size. kbps: the video bitrate (CBR, 800 for 480p).
    bool open(uint32_t w, uint32_t h, uint32_t kbps, std::string *err);

    // One NV12 frame of w x h (its planes as the decoder hands them out, pitch in bytes). The Annex-B bytes that come
    // out of this call are appended to out (none, some, or the ones from earlier frames, as the encoder buffers).
    bool encode(const uint8_t *y, const uint8_t *uv, uint32_t pitch, std::vector<uint8_t> &out,
                std::vector<EncFrame> &frames, std::string *err);

    // End of input: every buffered frame comes out.
    bool flush(std::vector<uint8_t> &out, std::vector<EncFrame> &frames, std::string *err);

    void close();

private:
    struct State;
    std::unique_ptr<State> s_;
};
