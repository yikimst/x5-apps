// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: the decoder (0.1.134): the Intel Media SDK called directly, as anidec does (decoder_msdk.cpp):
// h264 decode with opaque surfaces and GPU copy, VPP scale to out_w x out_h (system NV12 out), and the NV12 picture
// copied into the encoder's own input. The encoder (FFmpeg h264_qsv) takes device(), a QSV device on the same VA display.
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>

struct AVBufferRef;

namespace woc {

struct VideoFrame {
    uint32_t w, h;        // the output size
    uint16_t corrupted;   // the decoder's Corrupted flag of the frame
    int64_t pts_ms;       // the timestamp fed with the access unit (-1: none)
    const uint8_t *y, *uv;   // NV12 planes, valid until the sink returns
    uint32_t pitch;
};

class Decoder {
public:
    using FrameSink = std::function<void(const VideoFrame &)>;
    // Where the NV12 picture goes: called once per frame before it is handed on; returns the caller's buffers.
    using BufferFn = std::function<bool(uint8_t **y, uint8_t **uv, uint32_t *pitch)>;

    Decoder();
    ~Decoder();
    Decoder(const Decoder &) = delete;
    Decoder &operator=(const Decoder &) = delete;

    // out_w x out_h: even output size. Opens the VA display, the Media SDK session and the device for the encoder.
    bool init(uint32_t out_w, uint32_t out_h, std::string *err);
    // One access unit per call. A stream starts at an access unit with an SPS; before that the units are skipped.
    bool feed(const uint8_t *data, size_t len, const FrameSink &cb, std::string *err, bool end_of_au = true,
              bool picture = true, int64_t pts_ms = -1);
    // End of stream: every buffered frame is delivered. The next feed starts a new stream.
    void flush(const FrameSink &cb);
    void shutdown();
    void set_buffers(BufferFn fn);
    // The QSV device (owned here); the encoder takes its own reference.
    AVBufferRef *device() const;

private:
    struct State;
    std::unique_ptr<State> s_;
};

}  // namespace woc
