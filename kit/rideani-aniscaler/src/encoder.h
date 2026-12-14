// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: the H.264 encoder (0.1.115): FFmpeg h264_qsv (Intel Media SDK via FFmpeg), system-memory NV12 in,
// Annex-B out. One Encoder encodes one chunk: the first frame is an IDR, so the chunk starts a decodable sequence.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

struct AVBufferRef;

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

    // w x h: even, the frames' size. kbps: the video bitrate (0: CQP qp28). dev: the decoder's QSV device (shared
    // session); null: the encoder makes its own.
    bool open(uint32_t w, uint32_t h, uint32_t kbps, AVBufferRef *dev, std::string *err);

    // The next frame's NV12 buffers (pitch in bytes): the encoder's own input, which the caller fills before submit().
    // Bytes of frames already drained are appended to out, one EncFrame per frame to frames.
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
