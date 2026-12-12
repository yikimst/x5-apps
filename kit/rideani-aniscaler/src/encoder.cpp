// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: see encoder.h. The MSDK headers in ../include/mfx are Intel's (MSDK API 1.35); the car's libmfxhw64 is
// API 1.24, and the calls used here exist in both (the anidec stub library exports them, abi/libmfx.symbols).
#include "encoder.h"

#include <cstdio>
#include <cstring>
#include <unistd.h>

#include "mfx/mfxvideo.h"

// Annex-B: an IDR slice (nal_unit_type 5) in these bytes
static bool idr_in(const uint8_t *p, uint32_t n)
{
    for (uint32_t i = 0; i + 3 < n; i++) {
        if (p[i] == 0 && p[i + 1] == 0 && p[i + 2] == 1) {
            if ((p[i + 3] & 0x1f) == 5) return true;
            i += 2;
        }
    }
    return false;
}

struct Encoder::State {
    mfxSession session = nullptr;
    bool initialised = false;
    uint32_t w = 0, h = 0, aw = 0, ah = 0;   // output size, and the size the encoder works on (16-aligned)
    std::vector<uint8_t> frame;               // one NV12 frame, aw x ah
    std::vector<uint8_t> stream;              // the encoder's output bytes
    mfxBitstream bs;
    mfxFrameSurface1 surf;
    uint64_t frames = 0;

    bool fail(std::string *err, const char *what, mfxStatus sts)
    {
        if (err) *err = std::string(what) + ": status " + std::to_string((int)sts);
        return false;
    }

    // Waits for one encode and moves its bytes to out; one frame is reported to frames.
    bool drain(mfxSyncPoint sync, std::vector<uint8_t> &out, std::vector<EncFrame> &frames, std::string *err)
    {
        mfxStatus sts = MFXVideoCORE_SyncOperation(session, sync, 60000);
        if (sts != MFX_ERR_NONE) return fail(err, "MFXVideoCORE_SyncOperation", sts);
        const uint8_t *p = bs.Data + bs.DataOffset;
        const uint32_t n = bs.DataLength;
        frames.push_back(EncFrame{n, (uint8_t)(idr_in(p, n) ? 1 : 0)});
        out.insert(out.end(), p, p + n);
        bs.DataOffset = 0;
        bs.DataLength = 0;
        return true;
    }
};

Encoder::Encoder() : s_(new State) {}
Encoder::~Encoder() { close(); }

bool Encoder::open(uint32_t w, uint32_t h, uint32_t kbps, std::string *err)
{
    close();
    if (w == 0 || h == 0 || (w & 1) || (h & 1) || kbps == 0) {
        if (err) *err = "encoder: bad size or bitrate";
        return false;
    }
    State &s = *s_;
    s.w = w;
    s.h = h;
    s.aw = (w + 15) & ~15u;
    s.ah = (h + 15) & ~15u;

    // MSDK 1.24: the car's runtime.
    mfxInitParam ip;
    memset(&ip, 0, sizeof ip);
    ip.Implementation = MFX_IMPL_HARDWARE | MFX_IMPL_VIA_VAAPI;
    ip.Version.Major = 1;
    ip.Version.Minor = 24;
    mfxStatus sts = MFXInitEx(ip, &s.session);
    // a positive status is a warning, not a failure: MFX_WRN_PARTIAL_ACCELERATION (4) means software is used for part of it
    if (sts < MFX_ERR_NONE) return s.fail(err, "MFXInitEx", sts);
    if (sts > MFX_ERR_NONE) fprintf(stderr, "rideani-aniscaler: MFXInitEx warning %d\n", (int)sts);

    mfxVideoParam par;
    memset(&par, 0, sizeof par);
    par.mfx.CodecId = MFX_CODEC_AVC;
    par.mfx.CodecProfile = MFX_PROFILE_AVC_MAIN;
    par.mfx.TargetUsage = MFX_TARGETUSAGE_BALANCED;
    par.mfx.RateControlMethod = MFX_RATECONTROL_CBR;
    par.mfx.TargetKbps = (mfxU16)kbps;
    par.mfx.MaxKbps = (mfxU16)kbps;
    par.mfx.GopPicSize = 30;     // every I frame is an IDR: a seek lands on a frame that starts the decoding
    par.mfx.GopRefDist = 1;      // no B frames: output order is input order
    par.mfx.NumRefFrame = 1;
    par.mfx.IdrInterval = 1;
    par.mfx.FrameInfo.FourCC = MFX_FOURCC_NV12;
    par.mfx.FrameInfo.ChromaFormat = MFX_CHROMAFORMAT_YUV420;
    par.mfx.FrameInfo.PicStruct = MFX_PICSTRUCT_PROGRESSIVE;
    par.mfx.FrameInfo.FrameRateExtN = 24000;
    par.mfx.FrameInfo.FrameRateExtD = 1001;
    par.mfx.FrameInfo.Width = (mfxU16)s.aw;
    par.mfx.FrameInfo.Height = (mfxU16)s.ah;
    par.mfx.FrameInfo.CropX = 0;
    par.mfx.FrameInfo.CropY = 0;
    par.mfx.FrameInfo.CropW = (mfxU16)w;
    par.mfx.FrameInfo.CropH = (mfxU16)h;
    par.IOPattern = MFX_IOPATTERN_IN_SYSTEM_MEMORY | MFX_IOPATTERN_OUT_SYSTEM_MEMORY;
    par.AsyncDepth = 1;

    sts = MFXVideoENCODE_Init(s.session, &par);
    if (sts < MFX_ERR_NONE) {
        close();
        return s.fail(err, "MFXVideoENCODE_Init", sts);
    }
    if (sts > MFX_ERR_NONE) fprintf(stderr, "rideani-aniscaler: MFXVideoENCODE_Init warning %d (software used for part of it)\n", (int)sts);

    s.frame.assign((size_t)s.aw * s.ah * 3 / 2, 0);
    s.stream.assign((size_t)4 << 20, 0);
    memset(&s.bs, 0, sizeof s.bs);
    s.bs.Data = s.stream.data();
    s.bs.MaxLength = (mfxU32)s.stream.size();

    memset(&s.surf, 0, sizeof s.surf);
    s.surf.Info = par.mfx.FrameInfo;
    s.surf.Data.Y = s.frame.data();
    s.surf.Data.UV = s.frame.data() + (size_t)s.aw * s.ah;
    s.surf.Data.Pitch = (mfxU16)s.aw;

    s.frames = 0;
    s.initialised = true;
    return true;
}

bool Encoder::encode(const uint8_t *y, const uint8_t *uv, uint32_t pitch, std::vector<uint8_t> &out,
                     std::vector<EncFrame> &frames, std::string *err)
{
    State &s = *s_;
    if (!s.initialised) {
        if (err) *err = "encoder: not open";
        return false;
    }
    // the decoder's planes into the encoder's surface (the rows are the frame's own width)
    for (uint32_t r = 0; r < s.h; r++) memcpy(s.surf.Data.Y + (size_t)r * s.aw, y + (size_t)r * pitch, s.w);
    for (uint32_t r = 0; r < s.h / 2; r++) memcpy(s.surf.Data.UV + (size_t)r * s.aw, uv + (size_t)r * pitch, s.w);
    s.surf.Data.TimeStamp = s.frames;
    s.surf.Data.FrameOrder = (mfxU32)s.frames;

    mfxEncodeCtrl ctrl;
    memset(&ctrl, 0, sizeof ctrl);
    ctrl.FrameType = MFX_FRAMETYPE_I | MFX_FRAMETYPE_IDR | MFX_FRAMETYPE_REF;
    mfxEncodeCtrl *ctrlp = s.frames == 0 ? &ctrl : nullptr;   // the chunk's first frame is an IDR

    mfxSyncPoint sync = nullptr;
    mfxStatus sts;
    for (;;) {
        sts = MFXVideoENCODE_EncodeFrameAsync(s.session, ctrlp, &s.surf, &s.bs, &sync);
        if (sts != MFX_WRN_DEVICE_BUSY) break;
        usleep(1000);
    }
    s.frames++;
    if (sts == MFX_ERR_MORE_DATA) return true;   // buffered inside the encoder
    if (sts != MFX_ERR_NONE) return s.fail(err, "MFXVideoENCODE_EncodeFrameAsync", sts);
    if (sync) return s.drain(sync, out, frames, err);
    return true;
}

bool Encoder::flush(std::vector<uint8_t> &out, std::vector<EncFrame> &frames, std::string *err)
{
    State &s = *s_;
    if (!s.initialised) return true;
    for (;;) {
        mfxSyncPoint sync = nullptr;
        mfxStatus sts = MFXVideoENCODE_EncodeFrameAsync(s.session, nullptr, nullptr, &s.bs, &sync);
        if (sts == MFX_WRN_DEVICE_BUSY) { usleep(1000); continue; }
        if (sts == MFX_ERR_MORE_DATA) return true;   // nothing left
        if (sts != MFX_ERR_NONE) return s.fail(err, "MFXVideoENCODE_EncodeFrameAsync (flush)", sts);
        if (sync && !s.drain(sync, out, frames, err)) return false;
    }
}

void Encoder::close()
{
    State &s = *s_;
    if (s.session) {
        if (s.initialised) MFXVideoENCODE_Close(s.session);
        MFXClose(s.session);
        s.session = nullptr;
    }
    s.initialised = false;
}
