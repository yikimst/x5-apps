// SPDX-License-Identifier: GPL-3.0-or-later
// H.264 decoder on FFmpeg's libavcodec with VA-API hardware acceleration (h264_vaapi). Built only for the unit
// (LCS_FFMPEG). Input: one picture (access unit) in Annex B. Output: NV12 in system memory, the same DecodedFrame
// as the Media SDK decoder, so the sidecar's frame handling does not change.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "h264_decoder.h"  // DecodedFrame and FrameFn

class FfH264Decoder {
public:
    FfH264Decoder() = default;
    ~FfH264Decoder();
    FfH264Decoder(const FfH264Decoder &) = delete;
    FfH264Decoder &operator=(const FfH264Decoder &) = delete;

    // Opens the H.264 decoder: with VA-API hardware acceleration (vaapi) or in software.
    bool open(std::string *err, bool vaapi = true);
    // Decodes one picture; fn is called for each frame it produces. Returns the number of frames.
    int decode(const uint8_t *data, size_t n, FrameFn fn, void *user);

    bool usable() const { return codec_ != nullptr; }

private:
    void *codec_ = nullptr;   // AVCodecContext *
    void *hw_dev_ = nullptr;  // AVBufferRef *, the VA-API device
    void *pkt_ = nullptr;     // AVPacket *
    void *frame_ = nullptr;   // AVFrame *, as decoded (VA-API surface)
    void *sw_ = nullptr;      // AVFrame *, NV12 in system memory
    unsigned long errors_ = 0;
    bool vaapi_ = true;
    std::vector<uint8_t> nv_;   // a software frame as NV12
};
