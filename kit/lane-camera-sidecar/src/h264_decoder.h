// SPDX-License-Identifier: GPL-3.0-or-later
// H.264 decoder on the unit's Intel Media SDK runtime (libmfxhw64.so, GPU), loaded with dlopen. Built only for the
// unit (LCS_DECODE). Input: one picture (access unit) in Annex B. Output: NV12 in system memory.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

struct DecodedFrame {
    const uint8_t *y;      // luma plane, row by row
    int linesize;          // bytes per luma row
    const uint8_t *uv;     // interleaved chroma plane (NV12), half height
    int uv_linesize;       // bytes per chroma row
    int width;             // cropped size
    int height;
};

typedef void (*FrameFn)(void *user, const DecodedFrame &f);

class H264Decoder {
public:
    H264Decoder() = default;
    ~H264Decoder();
    H264Decoder(const H264Decoder &) = delete;
    H264Decoder &operator=(const H264Decoder &) = delete;

    // Loads the runtime and opens a session. The decoder itself opens on the first picture that has an SPS.
    bool open(std::string *err);
    // Decodes one picture; fn is called for each frame it produces. Returns the number of frames.
    int decode(const uint8_t *data, size_t n, FrameFn fn, void *user);

    bool usable() const { return !failed_; }

private:
    bool init_decoder(void *bs, std::string *err);
    int decode_once(const uint8_t *data, size_t n, FrameFn fn, void *user);
    void reopen();                // closes the session and opens it again with the next settings variant
    void *session_ = nullptr;     // mfxSession
    void *lib_ = nullptr;         // dlopen handle of the runtime
    bool inited_ = false;         // MFXVideoDECODE_Init done
    bool failed_ = false;         // unrecoverable: the decoder is not used any more
    unsigned long errors_ = 0;    // pictures the runtime refused
    void *pool_ = nullptr;        // the frames: VaAllocator * (GPU) or SysPool * (software), see the .cpp
    int variant_ = 0;             // the GPU session's settings variant (see kVariants in the .cpp)
    bool refused_last_ = false;   // the last picture was refused by the runtime
    bool any_frame_ = false;      // a frame has been delivered: the first picture decoded
    std::vector<uint8_t> buf_;
};
