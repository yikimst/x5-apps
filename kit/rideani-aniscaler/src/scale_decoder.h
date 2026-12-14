// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: the decoder (0.1.115): FFmpeg h264_qsv decodes (Intel Media SDK, owned by FFmpeg), FFmpeg's vpp_qsv
// scales to the output size, the NV12 picture is copied into the encoder's own input. One QSV device, shared with the
// encoder, so the scaler runs one Media SDK session.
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
    uint16_t corrupted;   // 0: decoded whole (FFmpeg does not report damage here)
    int64_t pts_ms;       // the timestamp fed with the access unit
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

    // out_w x out_h: even output size. Creates the QSV device and the h264_qsv decoder.
    bool init(uint32_t out_w, uint32_t out_h, std::string *err);
    // One access unit per call (end_of_au and picture are kept for the caller's interface; FFmpeg outputs every frame).
    bool feed(const uint8_t *data, size_t len, const FrameSink &cb, std::string *err, bool end_of_au = true,
              bool picture = true, int64_t pts_ms = -1);
    // End of stream: every buffered frame is delivered. The next feed starts a new stream.
    void flush(const FrameSink &cb);
    void shutdown();
    void set_buffers(BufferFn fn);
    // The QSV device (owned here); the encoder takes its own reference to share the Media SDK session.
    AVBufferRef *device() const;

private:
    bool drain(const FrameSink &cb, std::string *err);
    bool frame_in(const FrameSink &cb, std::string *err);
    bool pull_out(const FrameSink &cb, std::string *err);
    bool emit(const FrameSink &cb, std::string *err);
    bool build_graph(std::string *err);

    BufferFn buffers_;
    struct State;
    std::unique_ptr<State> s_;
};

}  // namespace woc
