// SPDX-License-Identifier: GPL-3.0-or-later
// FrameDecoder on the unit's Intel Media SDK (the GPU), with the settings of ridetube's native/ytdec, which plays
// H.264 on the car: MFXInitEx with VA-API and GPU copy, DecodedOrder 0, opaque surfaces, one frame in flight, and VPP
// that copies the decoded frame to system memory as NV12. No scaling: the picture keeps its size (1280x480 on the
// clips). Built with LCS_MSDK. The runtime is loaded with dlopen, so the build needs the headers (third_party/mfx)
// and no link to the dispatcher. Replaces FfFrameDecoder (ffmpeg, LCS_FFMPEG) in the unit build.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <vector>
#include "frame_decoder.h"

class MsdkFrameDecoder : public FrameDecoder {
public:
    MsdkFrameDecoder();
    ~MsdkFrameDecoder() override;
    MsdkFrameDecoder(const MsdkFrameDecoder &) = delete;
    MsdkFrameDecoder &operator=(const MsdkFrameDecoder &) = delete;

    // Loads libmfxhw64 and the VA display (/dev/dri/renderD128) and opens the session. The decoder itself starts
    // on the first picture that carries an SPS.
    bool open(std::string *err);
    // Decodes one picture (access unit, Annex B). Returns false when no frame came out of it.
    bool decode(const std::vector<uint8_t> &annexb, Frame &out) override;
    // False when the session did not open. A picture that fails does not make it unusable (0.1.58).
    bool usable() const override;
    // True when the last picture hit an error (not just "no frame yet").
    bool failed_last() const override;
    // 0.1.63: why the last picture gave no frame (MORE_DATA, VPP holding the frame, decoder not started)
    const char *no_frame_reason() const override;
    // Closes the decoder and VPP so the next picture starts clean (the session stays open).
    void reset() override;
    // 0.1.93: drops the frames the decoder and VPP still hold (no new input); the session stays open.
    void drain() override;

    const std::string &last_error() const;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};
