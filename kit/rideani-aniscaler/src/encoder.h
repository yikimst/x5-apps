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
    // shared_session: an mfxSession (as void *) to encode in, e.g. the decoder's; null opens a session of its own.
    bool open(uint32_t w, uint32_t h, uint32_t kbps, void *shared_session, std::string *err);

    // The next frame's NV12 buffers (pitch in bytes, w x h at the encoder's 16-aligned size): the encoder's own input, which
    // the caller fills (VPP writes here) before submit(). Frames already in flight are drained first when all are busy;
    // their bytes are appended to out, one frame reported to frames per drained frame. Each acquire needs one submit.
    bool acquire(uint8_t **y, uint8_t **uv, uint32_t *pitch, std::vector<uint8_t> &out, std::vector<EncFrame> &frames,
                 std::string *err);

    // Encodes the buffers of the oldest acquire() that has no submit yet. Its bytes come out of a later call.
    bool submit(std::string *err);

    // End of input: every buffered frame comes out.
    bool flush(std::vector<uint8_t> &out, std::vector<EncFrame> &frames, std::string *err);

    void close();

private:
    struct State;
    std::unique_ptr<State> s_;
};
