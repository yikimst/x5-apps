// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
// Modified 2026-11 by JustAnotherPU for RideTube (GPL-3.0 section 5(a)): frames in display order with their timestamps, VPP fit/fill into the output size (or the picture alone at most at source size), NV12 planes out, VP9 through the unit's MSDK VP9 plugin.
// From github.com/robertnisipeanu/idrive-apps, native/waze-on-cluster/src/decoder_msdk.cpp.
// Copied for rideani-aniscaler (scale_decoder): pipelined, kAsyncDepth tasks in flight. anidec keeps its own decoder_msdk.cpp at depth 1.
#include "scale_decoder.h"
#include "fit.h"
#include "nal_reader.h"

#include "mfx/mfxplugin.h"
#include "mfx/mfxvideo.h"

#include <dlfcn.h>

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <chrono>
#include <cstdio>
#include <deque>
#include <vector>

/* libva, from va/va.h and va/va_drm.h; the unit has libva.so.1 and
 * libva-drm.so.1 (1.9900.0). */
extern "C" {
typedef void *VADisplay;
typedef int VAStatus;
#define VA_STATUS_SUCCESS 0x00000000
VADisplay vaGetDisplayDRM(int fd);
VAStatus vaInitialize(VADisplay dpy, int *major_version, int *minor_version);
VAStatus vaTerminate(VADisplay dpy);
const char *vaErrorStr(VAStatus error_status);
}

namespace woc {

namespace {

const mfxU32 kSyncTimeoutMs = 1000;   /* longest wait for one frame */
const int kBusyRetries = 1000;        /* MFX_WRN_DEVICE_BUSY retries, 1 ms apart */
const int kStallLimit = 64;           /* decode calls in a row that neither output nor consume */
const mfxU16 kAsyncDepth = 1;        /* EXPERIMENT 0.1.100: depth 1 to bisect the car crash (was 4) */

/* Milliseconds since t0, for the timing log. */
double ms_since(std::chrono::steady_clock::time_point t0)
{
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
}

const char *status_name(mfxStatus s)
{
    switch (s) {
    case MFX_ERR_NONE: return "MFX_ERR_NONE";
    case MFX_ERR_UNKNOWN: return "MFX_ERR_UNKNOWN";
    case MFX_ERR_NULL_PTR: return "MFX_ERR_NULL_PTR";
    case MFX_ERR_UNSUPPORTED: return "MFX_ERR_UNSUPPORTED";
    case MFX_ERR_MEMORY_ALLOC: return "MFX_ERR_MEMORY_ALLOC";
    case MFX_ERR_NOT_ENOUGH_BUFFER: return "MFX_ERR_NOT_ENOUGH_BUFFER";
    case MFX_ERR_INVALID_HANDLE: return "MFX_ERR_INVALID_HANDLE";
    case MFX_ERR_LOCK_MEMORY: return "MFX_ERR_LOCK_MEMORY";
    case MFX_ERR_NOT_INITIALIZED: return "MFX_ERR_NOT_INITIALIZED";
    case MFX_ERR_NOT_FOUND: return "MFX_ERR_NOT_FOUND";
    case MFX_ERR_MORE_DATA: return "MFX_ERR_MORE_DATA";
    case MFX_ERR_MORE_SURFACE: return "MFX_ERR_MORE_SURFACE";
    case MFX_ERR_ABORTED: return "MFX_ERR_ABORTED";
    case MFX_ERR_DEVICE_LOST: return "MFX_ERR_DEVICE_LOST";
    case MFX_ERR_INCOMPATIBLE_VIDEO_PARAM: return "MFX_ERR_INCOMPATIBLE_VIDEO_PARAM";
    case MFX_ERR_INVALID_VIDEO_PARAM: return "MFX_ERR_INVALID_VIDEO_PARAM";
    case MFX_ERR_UNDEFINED_BEHAVIOR: return "MFX_ERR_UNDEFINED_BEHAVIOR";
    case MFX_ERR_DEVICE_FAILED: return "MFX_ERR_DEVICE_FAILED";
    case MFX_ERR_MORE_BITSTREAM: return "MFX_ERR_MORE_BITSTREAM";
    case MFX_ERR_INCOMPATIBLE_AUDIO_PARAM: return "MFX_ERR_INCOMPATIBLE_AUDIO_PARAM";
    case MFX_ERR_INVALID_AUDIO_PARAM: return "MFX_ERR_INVALID_AUDIO_PARAM";
    case MFX_ERR_GPU_HANG: return "MFX_ERR_GPU_HANG";
    case MFX_ERR_REALLOC_SURFACE: return "MFX_ERR_REALLOC_SURFACE";
    case MFX_WRN_IN_EXECUTION: return "MFX_WRN_IN_EXECUTION";
    case MFX_WRN_DEVICE_BUSY: return "MFX_WRN_DEVICE_BUSY";
    case MFX_WRN_VIDEO_PARAM_CHANGED: return "MFX_WRN_VIDEO_PARAM_CHANGED";
    case MFX_WRN_PARTIAL_ACCELERATION: return "MFX_WRN_PARTIAL_ACCELERATION";
    case MFX_WRN_INCOMPATIBLE_VIDEO_PARAM: return "MFX_WRN_INCOMPATIBLE_VIDEO_PARAM";
    case MFX_WRN_VALUE_NOT_CHANGED: return "MFX_WRN_VALUE_NOT_CHANGED";
    case MFX_WRN_OUT_OF_RANGE: return "MFX_WRN_OUT_OF_RANGE";
    case MFX_WRN_FILTER_SKIPPED: return "MFX_WRN_FILTER_SKIPPED";
    case MFX_WRN_INCOMPATIBLE_AUDIO_PARAM: return "MFX_WRN_INCOMPATIBLE_AUDIO_PARAM";
    }
    return "unknown status";
}

std::string mfx_error(const char *call, mfxStatus s)
{
    return std::string(call) + ": " + status_name(s) + " (" + std::to_string(s) + ")";
}

mfxU16 align16(uint32_t v) { return (mfxU16)((v + 15) & ~15u); }

const mfxU64 kNoTimeStamp = (mfxU64)-1;   /* MFX_TIMESTAMP_UNKNOWN */

const char kVp9Plugin[] = "/usr/lib/mediasdk/libmfx_vp9d_hw64.so";   /* plugins.cfg's Path */

/* VP9 uncompressed header, profiles 0-2: frame_marker 2, then profile bits,
 * show_existing_frame, frame_type (0 = key). A superframe starts with its
 * first frame's header. */
bool vp9_key(const uint8_t *p, size_t n) { return n && (p[0] & 0xc0) == 0x80 && !(p[0] & 0x0c); }

int64_t ts_ms(mfxU64 ts) { return ts == kNoTimeStamp ? -1 : (int64_t)(ts / 90); }

void wrap(mfxBitstream *bs, const AccessUnit &au, int64_t pts_ms = -1)
{
    memset(bs, 0, sizeof *bs);
    bs->TimeStamp = pts_ms < 0 ? kNoTimeStamp : (mfxU64)pts_ms * 90;   /* MSDK counts 90 kHz */
    bs->Data = const_cast<mfxU8 *>(au.data);
    bs->DataLength = bs->MaxLength = (mfxU32)au.size;
    /* The reader only delivers whole access units, so the decoder need not
     * wait for the next start code to know the picture is complete. */
    bs->DataFlag = MFX_BITSTREAM_COMPLETE_FRAME;
}

}  // namespace

struct Decoder::State {
    int fd = -1;
    VADisplay va = nullptr;
    mfxSession session = nullptr;
    uint32_t out_w = 0, out_h = 0;   /* requested; 0 = the stream's size */
    bool fill = false;               /* crop to fill out_w x out_h instead of fitting inside */
    bool no_upscale = false;         /* the picture alone, at most the source size (fit.h) */
    int64_t pts_ms = -1;             /* timestamp of the access units of this feed() */

    NalReader nal;
    std::string error;               /* first hard error of the current call */
    int failed = 0;                  /* access units in a row that failed to decode */
    bool picture = true;             /* this call's frames get an atlas */
    const FrameSink *sink = nullptr; /* the caller of the current feed()/flush() */
    /* A sync wait failed: the GPU may still be writing the VPP output and the decode surfaces, so the session
     * is closed (its tasks end with it) before anything reuses them. */
    bool reset_pending = false;
    bool va_up = false;              /* vaInitialize succeeded: vaTerminate is due */

    /* VP9: the plugin's CreatePlugin (dlopen'd once, never closed), and the
     * instance registered in the open session (a new one per session: the
     * session's close frees it). */
    mfxCreatePluginFn create_plugin = nullptr;
    mfxPlugin plugin;
    mfxPluginParam plugin_param;
    bool registered = false;

    /* The current sequence; valid while `running`. */
    bool running = false;
    mfxVideoParam dec, vpp;
    mfxExtOpaqueSurfaceAlloc dec_opaque, vpp_opaque;
    mfxExtBuffer *dec_ext[1], *vpp_ext[1];
    std::vector<mfxFrameSurface1> pool;          /* decoder output = VPP input; MSDK owns the memory */
    std::vector<mfxFrameSurface1 *> pool_ptrs;
    std::vector<mfxFrameSurface1> vout_ring;     /* VPP outputs, system memory: one per task in flight */
    const Decoder::BufferFn *buffers = nullptr;   /* the caller's, Decoder::set_buffers */
    size_t vout_next = 0;                        /* the ring slot the next VPP task writes */
    struct Decoded {                             /* a decode task in flight, display order */
        mfxSyncPoint sync;
        mfxFrameSurface1 *in;
        bool picture;                            /* this frame gets an atlas (VPP) */
    };
    std::deque<Decoded> decoded;
    struct Pending {                             /* a frame on its way out: VPP in flight, or none */
        mfxSyncPoint sync;                       /* VPP's task; null with no atlas */
        size_t slot;
        bool atlas;
        uint16_t corrupted;                      /* the decoder's flags, read when its decode is done */
        int64_t pts_ms;
    };
    std::deque<Pending> pending;                 /* display order */
    /* timing for the log at shutdown: ms waited for decode and for VPP, ms spent submitting VPP, frames out */
    double t_decode_wait = 0, t_vpp_submit = 0, t_vpp_wait = 0;
    uint32_t n_frames = 0;
    mfxU16 crop_x = 0, crop_y = 0, crop_w = 0, crop_h = 0;   /* source rect VPP reads (fill) */
    uint32_t w = 0, h = 0;

    enum Result { Ok, Failed, Restart };

    ~State();
    bool open_session();
    bool register_vp9();
    void access_unit(const AccessUnit &au, const FrameSink &cb);
    bool start(const AccessUnit &au);
    void stop();
    Result decode(mfxBitstream *bs, const FrameSink &cb);
    bool queue_decoded(mfxFrameSurface1 *out, mfxSyncPoint sync, const FrameSink &cb);
    bool advance_one(const FrameSink &cb);
    bool deliver_one(const FrameSink &cb);
    bool drain(const FrameSink &cb);
    bool fail(const std::string &msg)
    {
        if (error.empty()) error = msg;
        return false;
    }
};

/* Holds the caller's sink while a feed() or flush() runs, for the frames
 * that stop() delivers. */
template <class S>
struct SinkScope {
    S &s;
    SinkScope(S &st, const Decoder::FrameSink &cb) : s(st) { s.sink = &cb; }
    ~SinkScope() { s.sink = nullptr; }
};

Decoder::State::~State()
{
    /* The session uses the VA display, so it closes first. */
    stop();
    if (va && va_up) vaTerminate(va);
    if (fd >= 0) close(fd);
}

bool Decoder::State::open_session()
{
    mfxVersion ver;
    ver.Major = MFX_VERSION_MAJOR;
    ver.Minor = MFX_VERSION_MINOR;
    /* GPU copy: VPP's output to system memory is copied by the GPU, not read
     * by a CPU thread from the tiled, uncached video surface (measured on
     * the unit: that thread took ~50 % of a core at 1280x720 30 fps).
     * ANIDEC_GPUCOPY=0/1/2 overrides (default/on/off), for measuring. */
    mfxInitParam ip;
    memset(&ip, 0, sizeof ip);
    ip.Implementation = MFX_IMPL_HARDWARE | MFX_IMPL_VIA_VAAPI;
    ip.Version = ver;
    const char *gc = getenv("ANIDEC_GPUCOPY");
    ip.GPUCopy = gc ? (mfxU16)atoi(gc) : (mfxU16)MFX_GPUCOPY_ON;
    mfxStatus sts = MFXInitEx(ip, &session);
    if (sts < MFX_ERR_NONE)
        sts = MFXInit(MFX_IMPL_HARDWARE | MFX_IMPL_VIA_VAAPI, &ver, &session);
    if (sts < MFX_ERR_NONE) {
        session = nullptr;
        return fail(mfx_error("MFXInit", sts));
    }
    /* On Linux the hardware library takes its device from the application
     * as a VA display (the unit's libNmeVideoMSDK imports vaGetDisplayDRM,
     * vaInitialize and MFXVideoCORE_SetHandle for the same purpose). */
    sts = MFXVideoCORE_SetHandle(session, MFX_HANDLE_VA_DISPLAY, va);
    if (sts < MFX_ERR_NONE) {
        MFXClose(session);
        session = nullptr;
        return fail(mfx_error("MFXVideoCORE_SetHandle", sts));
    }
    if (create_plugin && !register_vp9()) {
        MFXClose(session);
        session = nullptr;
        return false;
    }
    return true;
}

/* The dispatcher's PluginCtx::Load (MediaSDK api/mfx_dispatch/linux/mfxloader.cpp)
 * after its dlopen: CreatePlugin, GetPluginParam, MFXVideoUSER_Register with
 * the plugin's own type. Registered after SetHandle: the plugin shares the
 * session's core, which then has the VA display. */
bool Decoder::State::register_vp9()
{
    memset(&plugin, 0, sizeof plugin);
    memset(&plugin_param, 0, sizeof plugin_param);
    mfxStatus sts = create_plugin(MFX_PLUGINID_VP9D_HW, &plugin);
    if (sts != MFX_ERR_NONE)
        return fail(mfx_error("VP9 plugin CreatePlugin", sts));
    if (!plugin.GetPluginParam)
        return fail("VP9 plugin: no GetPluginParam");
    sts = plugin.GetPluginParam(plugin.pthis, &plugin_param);
    if (sts != MFX_ERR_NONE)
        return fail(mfx_error("VP9 plugin GetPluginParam", sts));
    if (plugin_param.Type != MFX_PLUGINTYPE_VIDEO_DECODE || plugin_param.CodecId != MFX_CODEC_VP9)
        return fail("VP9 plugin: type " + std::to_string(plugin_param.Type) + " codec " +
                    std::to_string(plugin_param.CodecId) + ", not a VP9 decoder");
    sts = MFXVideoUSER_Register(session, plugin_param.Type, &plugin);
    if (sts != MFX_ERR_NONE)
        return fail(mfx_error("MFXVideoUSER_Register (VP9)", sts));
    registered = true;
    return true;
}

void Decoder::State::access_unit(const AccessUnit &au, const FrameSink &cb)
{
    for (int attempt = 0; attempt < 2; attempt++) {
        if (!running) {
            if (!au.sps)
                return;   /* nothing decodes before a sequence header */
            if (!start(au)) {
                stop();
                return;
            }
            if (!running)
                return;
        }
        mfxBitstream bs;
        wrap(&bs, au, pts_ms);
        Result r = decode(&bs, cb);
        if (r == Ok) {
            failed = 0;
            return;
        }
        if (r == Failed) {
            if (reset_pending) {
                reset_pending = false;
                failed = 0;
                stop();
                return;
            }
            if (++failed >= kFailLimit) {
                failed = 0;
                stop();
                error += "; " + std::to_string(kFailLimit) + " access units in a row failed: waiting for an SPS";
            }
            return;
        }
        /* The access unit starts a sequence that needs a larger picture or
         * more surfaces. Deliver what the old sequence still holds, then
         * reinitialise from this access unit. */
        decode(nullptr, cb);
        stop();
    }
    fail("decoder rejected the new sequence after reinitialising");
}

/* Every sequence gets a fresh session. Reinitialising decode and VPP with a
 * new opaque pool in the same session makes MSDK hand out output surfaces
 * from the closed pool (seen with the unit's libmfxsw64, the same MSDK
 * release as its libmfxhw64). */
bool Decoder::State::start(const AccessUnit &au)
{
    if (!session && !open_session())
        return false;

    /* DecodeHeader parses the SPS and PPS into dec.mfx: picture and crop
     * size, frame rate, profile. It moves only this local bitstream's offset;
     * decoding later starts from the whole access unit. */
    mfxBitstream bs;
    wrap(&bs, au);
    memset(&dec, 0, sizeof dec);
    dec.mfx.CodecId = create_plugin ? MFX_CODEC_VP9 : MFX_CODEC_AVC;
    mfxStatus sts = MFXVideoDECODE_DecodeHeader(session, &bs, &dec);
    if (sts == MFX_ERR_MORE_DATA)
        return true;   /* SPS without its PPS: wait for the next SPS */
    if (sts < MFX_ERR_NONE)
        return fail(mfx_error("MFXVideoDECODE_DecodeHeader", sts));

    dec.AsyncDepth = kAsyncDepth;
    dec.IOPattern = MFX_IOPATTERN_OUT_OPAQUE_MEMORY;
    /* Display order: YouTube streams have B frames, and a file player can
     * wait for the DPB (WOC used decoding order for latency). */
    dec.mfx.DecodedOrder = 0;

    const mfxFrameInfo &in = dec.mfx.FrameInfo;
    const Fit g = fit_frame(in.CropX, in.CropY, in.CropW, in.CropH, in.AspectRatioW, in.AspectRatioH, out_w, out_h,
                            fill, no_upscale);
    w = g.w;
    h = g.h;

    memset(&vpp, 0, sizeof vpp);
    vpp.AsyncDepth = kAsyncDepth;
    vpp.IOPattern = MFX_IOPATTERN_IN_OPAQUE_MEMORY | MFX_IOPATTERN_OUT_SYSTEM_MEMORY;
    vpp.vpp.In = in;
    mfxFrameInfo &out = vpp.vpp.Out;
    out = in;
    out.FourCC = MFX_FOURCC_NV12;
    out.ChromaFormat = MFX_CHROMAFORMAT_YUV420;
    out.PicStruct = MFX_PICSTRUCT_PROGRESSIVE;
    out.Width = align16(w);
    out.Height = align16(h);
    /* fit/fill by display aspect, fit.h */
    out.CropX = g.pic_x, out.CropY = g.pic_y, out.CropW = g.pic_w, out.CropH = g.pic_h;
    crop_x = g.src_x, crop_y = g.src_y, crop_w = g.src_w, crop_h = g.src_h;
    vpp.vpp.In.CropX = crop_x, vpp.vpp.In.CropY = crop_y;
    vpp.vpp.In.CropW = crop_w, vpp.vpp.In.CropH = crop_h;
    /* VPP needs a frame rate; the same one in and out means no frame rate
     * conversion. A stream without VUI timing gives none. */
    if (!in.FrameRateExtN || !in.FrameRateExtD) {
        vpp.vpp.In.FrameRateExtN = out.FrameRateExtN = 30;
        vpp.vpp.In.FrameRateExtD = out.FrameRateExtD = 1;
    }

    /* Decoder output surfaces are VPP input surfaces, so one pool serves both
     * and has to cover both components' suggested counts. */
    mfxFrameAllocRequest dec_req, vpp_req[2];
    memset(&dec_req, 0, sizeof dec_req);
    memset(vpp_req, 0, sizeof vpp_req);
    sts = MFXVideoDECODE_QueryIOSurf(session, &dec, &dec_req);
    if (sts < MFX_ERR_NONE)
        return fail(mfx_error("MFXVideoDECODE_QueryIOSurf", sts));
    sts = MFXVideoVPP_QueryIOSurf(session, &vpp, vpp_req);
    if (sts < MFX_ERR_NONE)
        return fail(mfx_error("MFXVideoVPP_QueryIOSurf", sts));
    mfxU16 n = (mfxU16)(dec_req.NumFrameSuggested + vpp_req[0].NumFrameSuggested);

    /* Opaque surfaces: the application passes surface headers only, and MSDK
     * allocates the memory behind them when the decoder is initialised. VPP
     * is given the same headers as its input. */
    pool.assign(n, mfxFrameSurface1());
    pool_ptrs.resize(n);
    for (mfxU16 i = 0; i < n; i++) {
        pool[i].Info = in;
        pool_ptrs[i] = &pool[i];
    }
    memset(&dec_opaque, 0, sizeof dec_opaque);
    dec_opaque.Header.BufferId = MFX_EXTBUFF_OPAQUE_SURFACE_ALLOCATION;
    dec_opaque.Header.BufferSz = sizeof dec_opaque;
    dec_opaque.Out.Surfaces = pool_ptrs.data();
    dec_opaque.Out.NumSurface = n;
    dec_opaque.Out.Type = dec_req.Type;
    memset(&vpp_opaque, 0, sizeof vpp_opaque);
    vpp_opaque.Header = dec_opaque.Header;
    vpp_opaque.In = dec_opaque.Out;
    dec_ext[0] = &dec_opaque.Header;
    vpp_ext[0] = &vpp_opaque.Header;
    dec.ExtParam = dec_ext;
    dec.NumExtParam = 1;
    vpp.ExtParam = vpp_ext;
    vpp.NumExtParam = 1;

    sts = MFXVideoDECODE_Init(session, &dec);
    if (sts < MFX_ERR_NONE)
        return fail(mfx_error("MFXVideoDECODE_Init", sts));
    sts = MFXVideoVPP_Init(session, &vpp);
    if (sts < MFX_ERR_NONE) {
        MFXVideoDECODE_Close(session);
        return fail(mfx_error("MFXVideoVPP_Init", sts));
    }

    /* One ring entry per picture in flight: each one's buffers come from the caller (acquire in advance_one). */
    vout_ring.assign(kAsyncDepth, mfxFrameSurface1());
    for (auto &v : vout_ring) {
        memset(&v, 0, sizeof v);
        v.Info = out;
    }
    vout_next = 0;
    decoded.clear();
    pending.clear();
    running = true;
    return true;
}

void Decoder::State::stop()
{
    /* Frames still in VPP go out first, while the session lives. After a failed
     * sync the session is closed below and they are dropped. */
    if (sink && running && !reset_pending)
        drain(*sink);
    decoded.clear();
    pending.clear();
    reset_pending = false;
    if (running) {
        MFXVideoDECODE_Close(session);
        MFXVideoVPP_Close(session);
        running = false;
    }
    if (registered) {
        MFXVideoUSER_Unregister(session, plugin_param.Type);
        registered = false;
    }
    if (session) {
        MFXClose(session);
        session = nullptr;
    }
    pool.clear();
    pool_ptrs.clear();
}

/* Decodes everything in bs, or with bs null drains the frames the decoder
 * holds, until MSDK asks for more data. */
Decoder::State::Result Decoder::State::decode(mfxBitstream *bs, const FrameSink &cb)
{
    int busy = 0, stalls = 0;
    for (;;) {
        mfxFrameSurface1 *work = nullptr;
        for (auto &s : pool) {
            if (!s.Data.Locked) {
                work = &s;
                break;
            }
        }
        if (!work) {
            fail("no free decode surface");
            return Failed;
        }
        mfxFrameSurface1 *out = nullptr;
        mfxSyncPoint sync = nullptr;
        const mfxU32 off = bs ? bs->DataOffset : 0;
        mfxStatus sts = MFXVideoDECODE_DecodeFrameAsync(session, bs, work, &out, &sync);
        if (sts == MFX_WRN_DEVICE_BUSY) {
            if (++busy > kBusyRetries) {
                fail(mfx_error("MFXVideoDECODE_DecodeFrameAsync", sts));
                return Failed;
            }
            usleep(1000);
            continue;
        }
        busy = 0;
        if (sts == MFX_ERR_MORE_DATA) {
            /* VP9: a superframe's hidden frame taken, the shown one still in bs (inferred: not seen offline) */
            if (create_plugin && bs && bs->DataLength && bs->DataOffset > off)
                continue;
            return Ok;
        }
        if (sts == MFX_ERR_INCOMPATIBLE_VIDEO_PARAM && bs)
            return Restart;
        if (sts < MFX_ERR_NONE && sts != MFX_ERR_MORE_SURFACE) {
            fail(mfx_error("MFXVideoDECODE_DecodeFrameAsync", sts));
            return Failed;
        }
        /* MFX_ERR_MORE_SURFACE: the decoder kept `work` as a reference and
         * wants another. MFX_ERR_NONE or a warning such as
         * MFX_WRN_VIDEO_PARAM_CHANGED (a repeated or compatible SPS) may come
         * with a frame; with no frame the call is repeated. */
        if (sync) {
            stalls = 0;
            if (!queue_decoded(out, sync, cb))
                return Failed;
        } else if (++stalls > kStallLimit) {
            fail(mfx_error("MFXVideoDECODE_DecodeFrameAsync makes no progress", sts));
            return Failed;
        }
    }
}

/* Queues a decode task, in display order. Once kAsyncDepth are in flight, the
 * oldest is taken (advance_one): the decoder keeps decoding the next pictures
 * while the oldest is waited for and sent to VPP. */
bool Decoder::State::queue_decoded(mfxFrameSurface1 *out, mfxSyncPoint sync, const FrameSink &cb)
{
    decoded.push_back(Decoded{sync, out, picture});
    while (decoded.size() >= kAsyncDepth)
        if (!advance_one(cb))
            return false;
    return true;
}

/* Takes the oldest decode task: waits for it, so its flags and timestamp are
 * final and the surface is ours until VPP is done with it, then submits VPP on
 * it into the next ring slot. A frame without a picture goes straight to the
 * output queue with no atlas. Everything leaves in the order it was queued. */
bool Decoder::State::advance_one(const FrameSink &cb)
{
    const Decoded d = decoded.front();
    decoded.pop_front();
    const auto tdec = std::chrono::steady_clock::now();
    const mfxStatus dsts = MFXVideoCORE_SyncOperation(session, d.sync, kSyncTimeoutMs);
    if (dsts != MFX_ERR_NONE) {
        reset_pending = true;
        decoded.clear();
        return fail(mfx_error("MFXVideoCORE_SyncOperation (decode)", dsts));
    }
    t_decode_wait += ms_since(tdec);
    const uint16_t corrupted = d.in->Data.Corrupted;
    const int64_t pts = ts_ms(d.in->Data.TimeStamp);
    while (pending.size() >= vout_ring.size())
        if (!deliver_one(cb))
            return false;
    if (!d.picture) {
        pending.push_back(Pending{nullptr, 0, false, corrupted, pts});
        return true;
    }
    const auto tsub = std::chrono::steady_clock::now();
    mfxSyncPoint sync = nullptr;
    mfxStatus sts;
    int busy = 0;
    /* VPP reads the input surface's crop: the decoder set it to the picture's. */
    d.in->Info.CropX = crop_x, d.in->Info.CropY = crop_y, d.in->Info.CropW = crop_w, d.in->Info.CropH = crop_h;
    uint8_t *y = nullptr, *uv = nullptr;
    uint32_t pitch = 0;
    if (!buffers || !*buffers || !(*buffers)(&y, &uv, &pitch))
        return fail("no output buffer for VPP");
    mfxFrameSurface1 *dst = &vout_ring[vout_next];
    dst->Data.Y = y;
    dst->Data.UV = uv;
    dst->Data.Pitch = (mfxU16)pitch;
    while ((sts = MFXVideoVPP_RunFrameVPPAsync(session, d.in, dst, nullptr, &sync)) == MFX_WRN_DEVICE_BUSY) {
        if (++busy > kBusyRetries)
            return fail(mfx_error("MFXVideoVPP_RunFrameVPPAsync", sts));
        usleep(1000);
    }
    if (sts == MFX_ERR_MORE_DATA)
        return fail("VPP gave no picture (MORE_DATA): the buffer was acquired and is not submitted");
    if (sts < MFX_ERR_NONE)
        return fail(mfx_error("MFXVideoVPP_RunFrameVPPAsync", sts));
    if (!sync)
        return fail("VPP task without a sync point");
    t_vpp_submit += ms_since(tsub);
    pending.push_back(Pending{sync, vout_next, true, corrupted, pts});
    vout_next = (vout_next + 1) % vout_ring.size();
    return true;
}

/* Hands the oldest frame in the output queue to cb, once its VPP task is done
 * (VPP tasks finish in submit order). */
bool Decoder::State::deliver_one(const FrameSink &cb)
{
    const Pending p = pending.front();
    pending.pop_front();
    n_frames++;
    if (p.sync) {
        const auto tw = std::chrono::steady_clock::now();
        const mfxStatus sts = MFXVideoCORE_SyncOperation(session, p.sync, kSyncTimeoutMs);
        t_vpp_wait += ms_since(tw);
        if (sts != MFX_ERR_NONE) {
            reset_pending = true;
            pending.clear();
            return fail(mfx_error("MFXVideoCORE_SyncOperation", sts));
        }
    }
    if (!p.atlas) {
        VideoFrame f = {w, h, p.corrupted, p.pts_ms, nullptr, nullptr, 0};
        cb(f);
        return true;
    }
    const mfxFrameSurface1 &o = vout_ring[p.slot];
    VideoFrame f = {w, h, p.corrupted, p.pts_ms, o.Data.Y, o.Data.UV, o.Data.Pitch};
    cb(f);
    return true;
}

/* Delivers every frame still in flight, oldest first. */
bool Decoder::State::drain(const FrameSink &cb)
{
    while (!decoded.empty())
        if (!advance_one(cb))
            return false;
    while (!pending.empty())
        if (!deliver_one(cb))
            return false;
    return true;
}

Decoder::Decoder() {}

void Decoder::set_buffers(BufferFn fn) { buffers_ = std::move(fn); }

Decoder::~Decoder() { shutdown(); }

bool Decoder::init(const char *dev, uint32_t out_w, uint32_t out_h, bool fill, bool no_upscale, std::string *err)
{
    shutdown();
    if ((out_w == 0) != (out_h == 0)) {
        *err = "out_w and out_h must both be 0 or both be set";
        return false;
    }
    if (out_w % 2 || out_h % 2) {
        *err = "4:2:0 output needs an even out_w and out_h";
        return false;
    }
    std::unique_ptr<State> s(new State);
    s->out_w = out_w;
    s->out_h = out_h;
    s->fill = fill;
    s->no_upscale = no_upscale;
    s->buffers = &buffers_;

    s->fd = open(dev, O_RDWR | O_CLOEXEC);
    if (s->fd < 0) {
        *err = std::string("open ") + dev + ": " + strerror(errno);
        return false;
    }
    s->va = vaGetDisplayDRM(s->fd);
    if (!s->va) {
        *err = "vaGetDisplayDRM failed";
        return false;
    }
    int major = 0, minor = 0;
    VAStatus vs = vaInitialize(s->va, &major, &minor);
    if (vs != VA_STATUS_SUCCESS) {
        *err = std::string("vaInitialize: ") + vaErrorStr(vs);
        return false;
    }
    s->va_up = true;

    /* Opened now to report a missing or refusing MSDK early; the first
     * sequence uses it. */
    if (!s->open_session()) {
        *err = s->error;
        return false;
    }
    s_ = std::move(s);
    return true;
}

bool Decoder::feed(const uint8_t *data, size_t len, const FrameSink &cb, std::string *err, bool end_of_au,
                   bool picture, int64_t pts_ms)
{
    if (!s_) {
        *err = "decoder not initialised";
        return false;
    }
    State &s = *s_;
    s.error.clear();
    s.picture = picture;
    s.pts_ms = pts_ms;
    SinkScope sink_scope(s, cb);
    if (s.create_plugin) {
        const bool key = vp9_key(data, len);
        s.access_unit(AccessUnit{data, len, key, key, false}, cb);
    } else {
        s.nal.push(data, len, end_of_au, [&](const AccessUnit &au) { s.access_unit(au, cb); });
    }
    if (!s.error.empty()) {
        *err = s.error;
        return false;
    }
    return true;
}

void Decoder::flush(const FrameSink &cb)
{
    if (!s_)
        return;
    State &s = *s_;
    s.picture = true;
    SinkScope sink_scope(s, cb);
    s.nal.flush([&](const AccessUnit &au) { s.access_unit(au, cb); });
    if (s.running)
        s.decode(nullptr, cb);
    s.drain(cb);
    s.stop();
    s.error.clear();
}

void *Decoder::msdk_session() const
{
    return s_ ? (void *)s_->session : nullptr;
}

void Decoder::shutdown()
{
    if (s_ && s_->n_frames)
        fprintf(stderr, "rideani-aniscaler: decoder timing: %u frames, decode wait %.0f ms, vpp submit %.0f ms, vpp wait %.0f ms\n",
                s_->n_frames, s_->t_decode_wait, s_->t_vpp_submit, s_->t_vpp_wait);
    s_.reset();
}

bool Decoder::decoding() const { return s_ && s_->running; }

bool Decoder::use_vp9(std::string *err)
{
    if (!s_) {
        *err = "decoder not initialised";
        return false;
    }
    State &s = *s_;
    if (s.create_plugin)
        return true;
    void *dl = dlopen(kVp9Plugin, RTLD_NOW | RTLD_LOCAL);
    if (!dl) {
        const char *e = dlerror();
        *err = std::string("dlopen ") + kVp9Plugin + ": " + (e ? e : "failed");
        return false;
    }
    s.create_plugin = (mfxCreatePluginFn)dlsym(dl, "CreatePlugin");
    if (!s.create_plugin) {
        *err = std::string(kVp9Plugin) + ": no CreatePlugin";
        return false;
    }
    /* init() opened a session already: register now, so a refusing plugin
     * shows before the first frame. */
    s.error.clear();
    if (s.session && !s.running && !s.register_vp9()) {
        *err = s.error;
        s.stop();
        return false;
    }
    return true;
}

}  // namespace woc
