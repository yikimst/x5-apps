// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: see encoder.h. The MSDK headers in ../include/mfx are Intel's (MSDK API 1.35); the car's libmfxhw64 is
// API 1.24, and the calls used here exist in both (the anidec stub library exports them, abi/libmfx.symbols).
#include "encoder.h"

#include <cstdio>
#include <cstring>
#include <deque>
#include <unistd.h>
#include <utility>

#include "mfx/mfxvideo.h"

// Annex-B: an IDR slice (nal_unit_type 5) in these bytes
// 0.1.83: frames in flight (AsyncDepth and the slots); 4 is the usual balance (Intel: 4-5 for one session)
static const int kDepth = 4;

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
    struct Slot {
        std::vector<uint8_t> frame;    // one NV12 frame, aw x ah (the surface's memory)
        std::vector<uint8_t> stream;   // the encoder's output bytes for this slot
        mfxBitstream bs;
        mfxFrameSurface1 surf;
    };
    mfxSession session = nullptr;
    bool owns = true;                         // false: the session belongs to someone else (shared), not closed here
    bool initialised = false;
    uint32_t w = 0, h = 0, aw = 0, ah = 0;   // output size, and the size the encoder works on (16-aligned)
    std::vector<Slot> slots;                  // kDepth slots: a slot is reused only after its output was taken
    std::deque<std::pair<mfxSyncPoint, int>> inflight;   // (sync, slot) in submit order
    int next = 0;                              // the next slot to acquire
    int sub = 0;                               // the next slot to submit
    int acquired = 0;                          // acquired, not submitted yet
    uint64_t frames = 0;

    bool fail(std::string *err, const char *what, mfxStatus sts)
    {
        if (err) *err = std::string(what) + ": status " + std::to_string((int)sts);
        return false;
    }

    // Waits for the oldest submitted frame and moves its bytes to out; one frame is reported to frames.
    bool drain_one(std::vector<uint8_t> &out, std::vector<EncFrame> &frames, std::string *err)
    {
        if (inflight.empty()) return true;
        const std::pair<mfxSyncPoint, int> p = inflight.front();
        inflight.pop_front();
        mfxStatus sts = MFXVideoCORE_SyncOperation(session, p.first, 60000);
        if (sts != MFX_ERR_NONE) return fail(err, "MFXVideoCORE_SyncOperation", sts);
        Slot &sl = slots[p.second];
        const uint8_t *b = sl.bs.Data + sl.bs.DataOffset;
        const uint32_t n = sl.bs.DataLength;
        frames.push_back(EncFrame{n, (uint8_t)(idr_in(b, n) ? 1 : 0)});
        out.insert(out.end(), b, b + n);
        sl.bs.DataOffset = 0;
        sl.bs.DataLength = 0;
        return true;
    }

};

Encoder::Encoder() : s_(new State) {}
Encoder::~Encoder() { close(); }

bool Encoder::open(uint32_t w, uint32_t h, uint32_t kbps, void *shared_session, std::string *err)
{
    close();
    if (w == 0 || h == 0 || (w & 1) || (h & 1)) {   // kbps 0: constant quality (CQP), no bitrate limit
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
    mfxStatus sts = MFX_ERR_NONE;
    if (shared_session) {
        // 0.1.101 experiment: encode in the decoder's session (one MSDK session per process, not two)
        s.session = (mfxSession)shared_session;
        s.owns = false;
        fprintf(stderr, "rideani-aniscaler: encoder shares the decoder's MSDK session\n");
    } else {
        sts = MFXInitEx(ip, &s.session);
        // a positive status is a warning, not a failure: MFX_WRN_PARTIAL_ACCELERATION (4) means software is used for part of it
        if (sts < MFX_ERR_NONE) return s.fail(err, "MFXInitEx", sts);
        if (sts > MFX_ERR_NONE) fprintf(stderr, "rideani-aniscaler: MFXInitEx warning %d\n", (int)sts);
    }

    mfxVideoParam par;
    memset(&par, 0, sizeof par);
    par.mfx.CodecId = MFX_CODEC_AVC;
    par.mfx.CodecProfile = MFX_PROFILE_AVC_MAIN;
    par.mfx.TargetUsage = MFX_TARGETUSAGE_BALANCED;
    if (kbps == 0) {   // 0.1.82: no bitrate limit: constant quality
        par.mfx.RateControlMethod = MFX_RATECONTROL_CQP;
        par.mfx.QPI = 26;
        par.mfx.QPP = 28;
        par.mfx.QPB = 30;
    } else {
        par.mfx.RateControlMethod = MFX_RATECONTROL_CBR;
        par.mfx.TargetKbps = (mfxU16)kbps;
        par.mfx.MaxKbps = (mfxU16)kbps;
    }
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
    par.AsyncDepth = (mfxU16)kDepth;   // 0.1.83: several frames in flight (the encoder works while the next is copied)

    sts = MFXVideoENCODE_Init(s.session, &par);
    if (sts < MFX_ERR_NONE) {
        close();
        return s.fail(err, "MFXVideoENCODE_Init", sts);
    }
    if (sts > MFX_ERR_NONE) fprintf(stderr, "rideani-aniscaler: MFXVideoENCODE_Init warning %d (software used for part of it)\n", (int)sts);

    s.slots.assign(kDepth, State::Slot());
    for (int k = 0; k < kDepth; k++) {
        State::Slot &sl = s.slots[k];
        sl.frame.assign((size_t)s.aw * s.ah * 3 / 2, 0);
        memset(sl.frame.data(), 16, (size_t)s.aw * s.ah);                    // black (BT.709 limited) until VPP writes
        memset(sl.frame.data() + (size_t)s.aw * s.ah, 128, (size_t)s.aw * s.ah / 2);
        sl.stream.assign((size_t)4 << 20, 0);
        memset(&sl.bs, 0, sizeof sl.bs);
        sl.bs.Data = sl.stream.data();
        sl.bs.MaxLength = (mfxU32)sl.stream.size();
        memset(&sl.surf, 0, sizeof sl.surf);
        sl.surf.Info = par.mfx.FrameInfo;
        sl.surf.Data.Y = sl.frame.data();
        sl.surf.Data.UV = sl.frame.data() + (size_t)s.aw * s.ah;
        sl.surf.Data.Pitch = (mfxU16)s.aw;
    }
    // 0.1.83: which implementation the session got (hardware codec, or part of it on the GPU's general units)
    mfxIMPL impl = 0;
    if (MFXQueryIMPL(s.session, &impl) == MFX_ERR_NONE)
        fprintf(stderr, "rideani-aniscaler: encoder implementation 0x%x (0x2 hardware, 0x1 software, 0x4 hardware any)\n", (unsigned)impl);

    s.frames = 0;
    s.next = s.sub = s.acquired = 0;
    s.initialised = true;
    return true;
}

bool Encoder::acquire(uint8_t **y, uint8_t **uv, uint32_t *pitch, std::vector<uint8_t> &out,
                       std::vector<EncFrame> &frames, std::string *err)
{
    State &s = *s_;
    if (!s.initialised) {
        if (err) *err = "encoder: not open";
        return false;
    }
    const int n = (int)s.slots.size();
    if (s.acquired >= n) {
        if (err) *err = "encoder: more frames acquired than slots";
        return false;
    }
    // the slot is free when no frame still in flight, nor acquired, is in it: drain the oldest until that holds
    while ((int)s.inflight.size() + s.acquired >= n)
        if (!s.drain_one(out, frames, err)) return false;
    State::Slot &sl = s.slots[s.next];
    s.next = (s.next + 1) % n;
    s.acquired++;
    *y = sl.surf.Data.Y;
    *uv = sl.surf.Data.UV;
    *pitch = sl.surf.Data.Pitch;
    return true;
}

bool Encoder::submit(std::string *err)
{
    State &s = *s_;
    if (!s.initialised) {
        if (err) *err = "encoder: not open";
        return false;
    }
    if (s.acquired <= 0) {
        if (err) *err = "encoder: submit without acquire";
        return false;
    }
    const int k = s.sub;
    s.sub = (s.sub + 1) % (int)s.slots.size();
    s.acquired--;
    State::Slot &sl = s.slots[k];
    sl.surf.Data.TimeStamp = s.frames;
    sl.surf.Data.FrameOrder = (mfxU32)s.frames;

    mfxEncodeCtrl ctrl;
    memset(&ctrl, 0, sizeof ctrl);
    ctrl.FrameType = MFX_FRAMETYPE_I | MFX_FRAMETYPE_IDR | MFX_FRAMETYPE_REF;
    mfxEncodeCtrl *ctrlp = s.frames == 0 ? &ctrl : nullptr;   // the chunk's first frame is an IDR

    mfxSyncPoint sync = nullptr;
    mfxStatus sts;
    for (;;) {
        sts = MFXVideoENCODE_EncodeFrameAsync(s.session, ctrlp, &sl.surf, &sl.bs, &sync);
        if (sts != MFX_WRN_DEVICE_BUSY) break;
        usleep(1000);
    }
    s.frames++;
    if (sts == MFX_ERR_MORE_DATA) return true;   // buffered inside the encoder (none with GopRefDist 1)
    if (sts != MFX_ERR_NONE) return s.fail(err, "MFXVideoENCODE_EncodeFrameAsync", sts);
    if (sync) s.inflight.push_back(std::make_pair(sync, k));
    return true;
}

bool Encoder::flush(std::vector<uint8_t> &out, std::vector<EncFrame> &frames, std::string *err)
{
    State &s = *s_;
    if (!s.initialised) return true;
    if (s.acquired) {
        if (err) *err = "encoder: flush with a frame acquired and not submitted";
        return false;
    }
    const int n = (int)s.slots.size();
    for (;;) {
        while ((int)s.inflight.size() >= n)
            if (!s.drain_one(out, frames, err)) return false;
        const int k = s.sub;
        s.sub = (s.sub + 1) % n;
        mfxSyncPoint sync = nullptr;
        mfxStatus sts;
        for (;;) {
            sts = MFXVideoENCODE_EncodeFrameAsync(s.session, nullptr, nullptr, &s.slots[k].bs, &sync);
            if (sts != MFX_WRN_DEVICE_BUSY) break;
            usleep(1000);
        }
        if (sts == MFX_ERR_MORE_DATA) break;   // nothing left
        if (sts != MFX_ERR_NONE) return s.fail(err, "MFXVideoENCODE_EncodeFrameAsync (flush)", sts);
        if (sync) s.inflight.push_back(std::make_pair(sync, k));
    }
    while (!s.inflight.empty())
        if (!s.drain_one(out, frames, err)) return false;
    return true;
}

void Encoder::close()
{
    State &s = *s_;
    if (s.session) {
        s.inflight.clear();
        if (s.initialised) MFXVideoENCODE_Close(s.session);
        if (s.owns) MFXClose(s.session);
        s.session = nullptr;
    }
    s.initialised = false;
}
