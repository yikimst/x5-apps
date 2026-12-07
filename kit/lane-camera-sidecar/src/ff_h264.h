// SPDX-License-Identifier: GPL-3.0-or-later
// H.264 decoder on FFmpeg's software libavcodec (LCS_FFMPEG). 0.1.26: the VA-API path is gone (it did not map on the
// unit, see the README); only the CPU decoder is built. Input: one picture (access unit) in Annex B.
// Output: NV12 in system memory, or the Y plane only (luma_only).
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

struct DecodedFrame {
    const uint8_t *y;      // luma plane, row by row
    int linesize;          // bytes per luma row
    const uint8_t *uv;     // interleaved chroma plane (NV12), half height; null with luma_only
    int uv_linesize;       // bytes per chroma row
    int width;             // cropped size
    int height;
};

typedef void (*FrameFn)(void *user, const DecodedFrame &f);

class FfH264Decoder {
public:
    FfH264Decoder() = default;
    ~FfH264Decoder();
    FfH264Decoder(const FfH264Decoder &) = delete;
    FfH264Decoder &operator=(const FfH264Decoder &) = delete;

    // skip_loop_filter (0.1.23): no deblocking filter (the luma is only used for the motion check; the stream is intra-only).
    // luma_only (0.1.23): the frame has the Y plane only (w x h bytes, uv is null); the motion check needs no chroma.
    bool open(std::string *err, bool skip_loop_filter = false, bool luma_only = false);
    // Decodes one picture; fn is called for each frame it produces. Returns the number of frames.
    int decode(const uint8_t *data, size_t n, FrameFn fn, void *user);

    bool usable() const { return codec_ != nullptr; }
    // Drops buffered state (libavcodec avcodec_flush_buffers), used after a failed picture (0.1.20).
    void flush();

private:
    void *codec_ = nullptr;   // AVCodecContext *
    void *pkt_ = nullptr;     // AVPacket *
    void *frame_ = nullptr;   // AVFrame *, as decoded
    unsigned long errors_ = 0;
    bool luma_only_ = false;
    std::vector<uint8_t> nv_;   // a decoded frame as NV12 (or Y only)
    // 0.1.33: frame_num of each picture is this decoder's own count (see rewrite_frame_num in ff_h264.cpp)
    unsigned frame_count_ = 0;
    int fn_log2_ = 0;           // log2_max_frame_num of the SPS (0 = no SPS seen yet)
    int fn_sep_ = 0;            // separate_colour_plane_flag of the SPS
    std::vector<uint8_t> rw_;   // the picture after the frame_num rewrite
};
