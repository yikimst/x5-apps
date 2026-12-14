// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: decoder (0.1.134): the Intel Media SDK called directly, as anidec does (rideani-anidec
// src/decoder_msdk.cpp): decode into opaque surfaces, VPP scales them into system NV12 (GPU copy), the picture is copied
// into the encoder's input. The FFmpeg QSV device made here is only for the encoder (device()).
#include "scale_decoder.h"

#include <cerrno>
#include <cstdio>
#include <deque>
#include <cstring>
#include <fcntl.h>
#include <string>
#include <time.h>
#include <unistd.h>
#include <utility>
#include <vector>

#include "mfx/mfxdefs.h"
#include "mfx/mfxvideo.h"

extern "C" {
#include <libavutil/error.h>
#include <libavutil/hwcontext.h>
#include <libavutil/hwcontext_vaapi.h>
#include <libavutil/log.h>
#include <va/va.h>
}

// libva-drm (the car has libva-drm.so.1; va_drm.h is not in the header set)
extern "C" void *vaGetDisplayDRM(int fd);

namespace woc {

namespace {

const mfxU32 kSyncTimeoutMs = 1000;   // longest wait for one frame
const int kBusyRetries = 1000;        // MFX_WRN_DEVICE_BUSY retries, 1 ms apart
const int kStallLimit = 64;           // decode calls in a row that neither output nor consume
const int kDecodeAhead = 4;           // decoder AsyncDepth: frames in flight inside MSDK (anidec uses 1)
const mfxU64 kNoTimeStamp = (mfxU64)-1;   // MFX_TIMESTAMP_UNKNOWN

mfxU16 align16(uint32_t v) { return (mfxU16)((v + 15) & ~15u); }

int64_t ts_ms(mfxU64 ts) { return ts == kNoTimeStamp ? -1 : (int64_t)(ts / 90); }

bool fail(std::string *err, const std::string &msg)
{
    if (err) *err = msg;
    return false;
}

// 0.1.138: MSDK status code -> name (anidec decoder_msdk.cpp), so the log says what happened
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
    default: return "unknown status";
    }
}

std::string mfx_error(const char *call, mfxStatus s)
{
    return std::string(call) + " failed: " + status_name(s) + " (" + std::to_string((int)s) + ")";
}

std::string av_err(int rc)
{
    char b[256];
    av_strerror(rc, b, sizeof b);
    return std::string(b);
}

// NAL unit types present in an Annex-B buffer, as a bit mask (1 << type)
uint32_t nal_mask(const uint8_t *p, size_t n)
{
    uint32_t m = 0;
    for (size_t i = 0; i + 3 < n; i++) {
        if (p[i] == 0 && p[i + 1] == 0 && p[i + 2] == 1) {
            m |= 1u << (p[i + 3] & 0x1f);
            i += 2;
        }
    }
    return m;
}

// process CPU time (all threads), to compare with wall time per stage
double cpu_ms()
{
    struct timespec ts;
    clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &ts);
    return ts.tv_sec * 1e3 + ts.tv_nsec / 1e6;
}

double now_ms()
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1e3 + ts.tv_nsec / 1e6;
}

// mean luma of an NV12 picture (sampled every 8 pixels): a black picture reads about 16
double mean_luma(const uint8_t *y, uint32_t pitch, uint32_t w, uint32_t h)
{
    double sum = 0;
    long n = 0;
    for (uint32_t r = 0; r < h; r += 8)
        for (uint32_t c = 0; c < w; c += 8) {
            sum += y[(size_t)r * pitch + c];
            n++;
        }
    return n ? sum / n : -1;
}

}  // namespace

struct Decoder::State {
    AVBufferRef *dev = nullptr;   // FFmpeg's QSV device for the encoder, derived from the VA display below
    int fd = -1;                  // the render node the VA display is on
    VADisplay va = nullptr;
    bool va_up = false;           // vaInitialize succeeded
    mfxSession session = nullptr;
    bool running = false;         // a sequence is initialised (decode and VPP)
    uint32_t out_w = 0, out_h = 0;

    mfxVideoParam dec, vpp;
    mfxExtOpaqueSurfaceAlloc dec_opaque, vpp_opaque;
    mfxExtBuffer *dec_ext[1], *vpp_ext[1];
    std::vector<mfxFrameSurface1> pool;        // decoder output = VPP input; MSDK owns the memory
    std::vector<mfxFrameSurface1 *> pool_ptrs;
    // 0.1.139: VPP output ring. VPP runs asynchronously into kVppDepth system-memory pictures; a picture is
    // finished (waited, copied, handed on) in submission order, so a slot is reused only after it was delivered.
    static constexpr int kVppDepth = 4;
    mfxFrameSurface1 vout[kVppDepth];
    std::vector<uint8_t> vout_mem[kVppDepth];
    struct Pending {
        mfxSyncPoint sync;
        int slot;
        int64_t pts_ms;
        uint16_t corrupted;
    };
    std::deque<Pending> inflight;
    int next_slot = 0;
    uint32_t pitch = 0;
    mfxU16 crop_x = 0, crop_y = 0, crop_w = 0, crop_h = 0;   // the source rect VPP reads

    Decoder::BufferFn buffers;   // the encoder's input buffers
    int frames = 0;
    double t_dec = 0, c_dec = 0, t_vpp = 0, c_vpp = 0, t_copy = 0, t_cb = 0;   // ms: wall and process CPU per stage
    int n_au = 0, n_calls = 0, n_more_data = 0, n_more_surface = 0, n_busy = 0, n_warn = 0, n_vpp_more = 0;   // 0.1.138

    bool open_session(std::string *err);
    bool start(const uint8_t *data, size_t len, std::string *err);
    void stop();
    bool decode(const uint8_t *data, size_t len, int64_t pts_ms, const Decoder::FrameSink &cb, std::string *err);
    bool convert(mfxFrameSurface1 *in, const Decoder::FrameSink &cb, std::string *err);
    bool finish_one(const Decoder::FrameSink &cb, std::string *err);
    bool finish_all(const Decoder::FrameSink &cb, std::string *err);
    void release()
    {
        stop();
        if (dev) av_buffer_unref(&dev);
        if (fd >= 0) {
            ::close(fd);
            fd = -1;
        }
        va_up = false;
        va = nullptr;
    }
};

Decoder::Decoder() : s_(new State) {}

Decoder::~Decoder() { shutdown(); }

bool Decoder::State::open_session(std::string *err)
{
    mfxVersion ver;
    ver.Major = MFX_VERSION_MAJOR;
    ver.Minor = MFX_VERSION_MINOR;
    // GPU copy: VPP's system-memory output is copied by the GPU, not read by a CPU thread from the tiled, uncached
    // video surface (anidec measured ~50 % of a core at 1280x720 30 fps for that thread).
    mfxInitParam ip;
    memset(&ip, 0, sizeof ip);
    ip.Implementation = MFX_IMPL_HARDWARE | MFX_IMPL_VIA_VAAPI;
    ip.Version = ver;
    ip.GPUCopy = MFX_GPUCOPY_ON;
    mfxStatus sts = MFXInitEx(ip, &session);
    if (sts < MFX_ERR_NONE) sts = MFXInit(MFX_IMPL_HARDWARE | MFX_IMPL_VIA_VAAPI, &ver, &session);
    if (sts < MFX_ERR_NONE) {
        session = nullptr;
        return fail(err, mfx_error("MFXInit", sts));
    }
    // On Linux the hardware library takes its device as a VA display
    sts = MFXVideoCORE_SetHandle(session, MFX_HANDLE_VA_DISPLAY, va);
    if (sts < MFX_ERR_NONE) {
        MFXClose(session);
        session = nullptr;
        return fail(err, mfx_error("MFXVideoCORE_SetHandle", sts));
    }
    // 0.1.138: which Media SDK API and implementation the session got
    mfxVersion qv;
    memset(&qv, 0, sizeof qv);
    mfxIMPL impl = 0;
    if (MFXQueryVersion(session, &qv) == MFX_ERR_NONE && MFXQueryIMPL(session, &impl) == MFX_ERR_NONE)
        fprintf(stderr, "rideani-aniscaler: decoder: MSDK session API %u.%u, impl 0x%x\n", (unsigned)qv.Major,
                (unsigned)qv.Minor, (unsigned)impl);
    else
        fprintf(stderr, "rideani-aniscaler: decoder: MSDK session: version/impl query failed\n");
    return true;
}

// Starts a sequence from an access unit with an SPS: DecodeHeader reads the SPS and PPS for the picture size, then
// decode and VPP are initialised with an opaque pool. An SPS without its PPS leaves the stream stopped (no error).
bool Decoder::State::start(const uint8_t *data, size_t len, std::string *err)
{
    if (!session && !open_session(err)) return false;

    mfxBitstream bs;
    memset(&bs, 0, sizeof bs);
    bs.Data = const_cast<mfxU8 *>(data);
    bs.DataLength = bs.MaxLength = (mfxU32)len;
    bs.DataFlag = MFX_BITSTREAM_COMPLETE_FRAME;
    memset(&dec, 0, sizeof dec);
    dec.mfx.CodecId = MFX_CODEC_AVC;
    mfxStatus sts = MFXVideoDECODE_DecodeHeader(session, &bs, &dec);
    if (sts == MFX_ERR_MORE_DATA) return true;
    if (sts < MFX_ERR_NONE) return fail(err, mfx_error("MFXVideoDECODE_DecodeHeader", sts));

    // 0.1.138: what the stream is, as the decoder read it from the SPS
    fprintf(stderr, "rideani-aniscaler: stream: header %s, codec %u profile %u level %u, picture %ux%u, crop %u,%u %ux%u, "
            "fps %u/%u, chroma %u, fourcc 0x%x, sar %u:%u, DecodedOrder %u, AU %zu bytes, NAL types 0x%x\n",
            status_name(sts), (unsigned)dec.mfx.CodecId, (unsigned)dec.mfx.CodecProfile, (unsigned)dec.mfx.CodecLevel,
            (unsigned)dec.mfx.FrameInfo.Width, (unsigned)dec.mfx.FrameInfo.Height, (unsigned)dec.mfx.FrameInfo.CropX,
            (unsigned)dec.mfx.FrameInfo.CropY, (unsigned)dec.mfx.FrameInfo.CropW, (unsigned)dec.mfx.FrameInfo.CropH,
            (unsigned)dec.mfx.FrameInfo.FrameRateExtN, (unsigned)dec.mfx.FrameInfo.FrameRateExtD,
            (unsigned)dec.mfx.FrameInfo.ChromaFormat, (unsigned)dec.mfx.FrameInfo.FourCC,
            (unsigned)dec.mfx.FrameInfo.AspectRatioW, (unsigned)dec.mfx.FrameInfo.AspectRatioH,
            (unsigned)dec.mfx.DecodedOrder, len, nal_mask(data, len));
    dec.AsyncDepth = kDecodeAhead;
    dec.IOPattern = MFX_IOPATTERN_OUT_OPAQUE_MEMORY;
    dec.mfx.DecodedOrder = 0;   // display order: the encoder takes the pictures in the order the sink receives them

    const mfxFrameInfo in = dec.mfx.FrameInfo;

    memset(&vpp, 0, sizeof vpp);
    vpp.AsyncDepth = 1;
    vpp.IOPattern = MFX_IOPATTERN_IN_OPAQUE_MEMORY | MFX_IOPATTERN_OUT_SYSTEM_MEMORY;
    vpp.vpp.In = in;
    mfxFrameInfo &out = vpp.vpp.Out;
    out = in;
    out.FourCC = MFX_FOURCC_NV12;
    out.ChromaFormat = MFX_CHROMAFORMAT_YUV420;
    out.PicStruct = MFX_PICSTRUCT_PROGRESSIVE;
    // Stretch the whole picture to out_w x out_h (as before 0.1.134). The surface is align16 wide; the copy takes out_w.
    out.Width = align16(out_w);
    out.Height = align16(out_h);
    out.CropX = 0;
    out.CropY = 0;
    out.CropW = (mfxU16)out_w;
    out.CropH = (mfxU16)out_h;
    crop_x = in.CropX;
    crop_y = in.CropY;
    crop_w = in.CropW;
    crop_h = in.CropH;
    vpp.vpp.In.CropX = crop_x;
    vpp.vpp.In.CropY = crop_y;
    vpp.vpp.In.CropW = crop_w;
    vpp.vpp.In.CropH = crop_h;
    // VPP needs a frame rate; the same in and out means no rate conversion. 23.976 when the stream has none.
    if (!in.FrameRateExtN || !in.FrameRateExtD) {
        vpp.vpp.In.FrameRateExtN = out.FrameRateExtN = 24000;
        vpp.vpp.In.FrameRateExtD = out.FrameRateExtD = 1001;
    }

    // Decoder output surfaces are VPP input surfaces: one pool, sized for both components' suggested counts.
    mfxFrameAllocRequest dec_req, vpp_req[2];
    memset(&dec_req, 0, sizeof dec_req);
    memset(vpp_req, 0, sizeof vpp_req);
    sts = MFXVideoDECODE_QueryIOSurf(session, &dec, &dec_req);
    if (sts < MFX_ERR_NONE) return fail(err, mfx_error("MFXVideoDECODE_QueryIOSurf", sts));
    sts = MFXVideoVPP_QueryIOSurf(session, &vpp, vpp_req);
    if (sts < MFX_ERR_NONE) return fail(err, mfx_error("MFXVideoVPP_QueryIOSurf", sts));
    const mfxU16 n = (mfxU16)(dec_req.NumFrameSuggested + vpp_req[0].NumFrameSuggested + kVppDepth);   // 0.1.139: + VPP in flight
    fprintf(stderr, "rideani-aniscaler: decoder: surfaces: decode suggests %u, VPP in suggests %u, pool %u\n",
            (unsigned)dec_req.NumFrameSuggested, (unsigned)vpp_req[0].NumFrameSuggested, (unsigned)n);

    // Opaque surfaces: the application passes surface headers only; MSDK allocates the memory when the decoder is initialised.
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
    fprintf(stderr, "rideani-aniscaler: decoder: MFXVideoDECODE_Init %s (%d)\n", status_name(sts), (int)sts);
    if (sts < MFX_ERR_NONE) {
        pool.clear();
        pool_ptrs.clear();
        return fail(err, mfx_error("MFXVideoDECODE_Init", sts));
    }
    sts = MFXVideoVPP_Init(session, &vpp);
    fprintf(stderr, "rideani-aniscaler: decoder: MFXVideoVPP_Init %s (%d), VPP out %ux%u crop %u,%u %ux%u\n",
            status_name(sts), (int)sts, (unsigned)out.Width, (unsigned)out.Height, (unsigned)out.CropX,
            (unsigned)out.CropY, (unsigned)out.CropW, (unsigned)out.CropH);
    if (sts < MFX_ERR_NONE) {
        MFXVideoDECODE_Close(session);
        pool.clear();
        pool_ptrs.clear();
        return fail(err, mfx_error("MFXVideoVPP_Init", sts));
    }

    // NV12 pictures: Y plane, then interleaved UV at half height. 0.1.139: kVppDepth of them (see State)
    pitch = out.Width;
    for (int k = 0; k < kVppDepth; k++) {
        memset(&vout[k], 0, sizeof vout[k]);
        vout[k].Info = out;
        vout_mem[k].assign((size_t)pitch * out.Height * 3 / 2, 0);
        vout[k].Data.Y = vout_mem[k].data();
        vout[k].Data.UV = vout[k].Data.Y + (size_t)pitch * out.Height;
        vout[k].Data.Pitch = (mfxU16)pitch;
    }
    inflight.clear();
    next_slot = 0;
    running = true;
    fprintf(stderr, "rideani-aniscaler: decoder: MSDK decode %ux%u (crop %u,%u %ux%u) -> VPP NV12 %ux%u (surface %u, pool %u)\n",
            (unsigned)in.Width, (unsigned)in.Height, (unsigned)crop_x, (unsigned)crop_y, (unsigned)crop_w, (unsigned)crop_h, out_w, out_h,
            (unsigned)pitch, (unsigned)n);
    return true;
}

void Decoder::State::stop()
{
    // 0.1.139: pictures still in VPP are waited for before the session closes (not delivered: flush() delivers first)
    if (session)
        for (const Pending &p : inflight) MFXVideoCORE_SyncOperation(session, p.sync, kSyncTimeoutMs);
    inflight.clear();
    if (running) {
        MFXVideoDECODE_Close(session);
        MFXVideoVPP_Close(session);
        running = false;
    }
    if (session) {
        MFXClose(session);
        session = nullptr;
    }
    pool.clear();
    pool_ptrs.clear();
}

// Decodes the access unit (data non-null), or with data null drains the frames the decoder holds, until MSDK wants more.
bool Decoder::State::decode(const uint8_t *data, size_t len, int64_t pts, const Decoder::FrameSink &cb, std::string *err)
{
    mfxBitstream bs;
    mfxBitstream *pbs = nullptr;
    if (data) {
        memset(&bs, 0, sizeof bs);
        bs.Data = const_cast<mfxU8 *>(data);
        bs.DataLength = bs.MaxLength = (mfxU32)len;
        bs.TimeStamp = pts < 0 ? kNoTimeStamp : (mfxU64)pts * 90;   // MSDK counts 90 kHz
        bs.DataFlag = MFX_BITSTREAM_COMPLETE_FRAME;
        pbs = &bs;
    }
    int busy = 0, stalls = 0;
    for (;;) {
        mfxFrameSurface1 *work = nullptr;
        for (auto &p : pool) {
            if (!p.Data.Locked) {
                work = &p;
                break;
            }
        }
        if (!work) return fail(err, "no free decode surface");
        mfxFrameSurface1 *out = nullptr;
        mfxSyncPoint sync = nullptr;
        const double t0 = now_ms(), c0 = cpu_ms();
        mfxStatus sts = MFXVideoDECODE_DecodeFrameAsync(session, pbs, work, &out, &sync);
        t_dec += now_ms() - t0;
        c_dec += cpu_ms() - c0;
        n_calls++;
        if (n_calls <= 20 || (sts != MFX_ERR_NONE && sts != MFX_ERR_MORE_DATA && sts != MFX_WRN_DEVICE_BUSY))
            fprintf(stderr, "rideani-aniscaler: decode call %d: %s (%d), out %s, sync %s, input %s, bytes left %u\n",
                    n_calls, status_name(sts), (int)sts, out ? "yes" : "no", sync ? "yes" : "no",
                    pbs ? "access unit" : "drain", pbs ? (unsigned)pbs->DataLength : 0u);
        if (sts == MFX_WRN_DEVICE_BUSY) {
            n_busy++;
            if (++busy > kBusyRetries) return fail(err, mfx_error("MFXVideoDECODE_DecodeFrameAsync", sts));
            usleep(1000);
            continue;
        }
        busy = 0;
        if (sts == MFX_ERR_MORE_DATA) {
            n_more_data++;
            return true;
        }
        if (sts == MFX_ERR_INCOMPATIBLE_VIDEO_PARAM && pbs)
            return fail(err, "the picture size or format changes inside the chunk (not supported by the scaler)");
        if (sts == MFX_ERR_MORE_SURFACE) n_more_surface++;
        if (sts > MFX_ERR_NONE) {
            n_warn++;
            if (n_warn <= 20)
                fprintf(stderr, "rideani-aniscaler: decode warning: %s (%d)\n", status_name(sts), (int)sts);
        }
        if (sts < MFX_ERR_NONE && sts != MFX_ERR_MORE_SURFACE)
            return fail(err, mfx_error("MFXVideoDECODE_DecodeFrameAsync", sts));
        if (sync) {
            stalls = 0;
            if (!convert(out, cb, err)) return false;
        } else if (++stalls > kStallLimit) {
            return fail(err, mfx_error("MFXVideoDECODE_DecodeFrameAsync makes no progress", sts));
        }
    }
}

// Runs VPP on a decoded surface, copies the NV12 picture into the encoder's buffer and hands it to the sink.
// The VPP task depends on the decode task in the same session, so waiting for VPP waits for both.
// 0.1.139: hands on the oldest picture in VPP: waits for its sync point, copies it into the encoder's buffer, calls the sink
bool Decoder::State::finish_one(const Decoder::FrameSink &cb, std::string *err)
{
    const Pending p = inflight.front();
    inflight.pop_front();
    const double t0 = now_ms(), c0 = cpu_ms();
    mfxStatus sts = MFXVideoCORE_SyncOperation(session, p.sync, kSyncTimeoutMs);
    t_vpp += now_ms() - t0;
    c_vpp += cpu_ms() - c0;
    if (sts != MFX_ERR_NONE) return fail(err, mfx_error("MFXVideoCORE_SyncOperation", sts));

    if (!buffers) return fail(err, "set_buffers was not called");
    uint8_t *y = nullptr, *uv = nullptr;
    uint32_t npitch = 0;
    if (!buffers(&y, &uv, &npitch)) return fail(err, "no encoder buffer for the frame");
    const uint32_t w = out_w, h = out_h;
    const mfxFrameSurface1 &o = vout[p.slot];
    const double tc0 = now_ms();
    for (uint32_t r = 0; r < h; r++) memcpy(y + (size_t)r * npitch, o.Data.Y + (size_t)r * pitch, w);
    for (uint32_t r = 0; r < h / 2; r++) memcpy(uv + (size_t)r * npitch, o.Data.UV + (size_t)r * pitch, w);
    t_copy += now_ms() - tc0;
    if (frames % 60 == 0)
        fprintf(stderr, "rideani-aniscaler: diag luma OUT frame %d: %.1f (%ux%u)\n", frames,
                mean_luma(y, npitch, w, h), w, h);

    VideoFrame vf;
    vf.w = w;
    vf.h = h;
    vf.corrupted = p.corrupted;
    vf.pts_ms = p.pts_ms;
    vf.y = y;
    vf.uv = uv;
    vf.pitch = npitch;
    if (frames < 5)
        fprintf(stderr, "rideani-aniscaler: frame %d: pts %lld ms, corrupted %u, crop %u,%u %ux%u, pitch %u, luma %.1f\n",
                frames, (long long)vf.pts_ms, (unsigned)vf.corrupted, (unsigned)crop_x, (unsigned)crop_y,
                (unsigned)crop_w, (unsigned)crop_h, (unsigned)npitch, mean_luma(y, npitch, w, h));
    const double tk0 = now_ms();
    cb(vf);
    t_cb += now_ms() - tk0;
    frames++;
    return true;
}

bool Decoder::State::finish_all(const Decoder::FrameSink &cb, std::string *err)
{
    while (!inflight.empty())
        if (!finish_one(cb, err)) return false;
    return true;
}

// Runs VPP on a decoded surface into the next picture of the ring (asynchronously). The VPP task depends on the decode
// task in the same session. When the ring is full, the oldest picture is finished first, so its slot is free.
bool Decoder::State::convert(mfxFrameSurface1 *in, const Decoder::FrameSink &cb, std::string *err)
{
    if ((int)inflight.size() >= kVppDepth && !finish_one(cb, err)) return false;
    const int k = next_slot;
    in->Info.CropX = crop_x;
    in->Info.CropY = crop_y;
    in->Info.CropW = crop_w;
    in->Info.CropH = crop_h;
    mfxSyncPoint sync = nullptr;
    mfxStatus sts;
    int busy = 0;
    const double t0 = now_ms(), c0 = cpu_ms();
    while ((sts = MFXVideoVPP_RunFrameVPPAsync(session, in, &vout[k], nullptr, &sync)) == MFX_WRN_DEVICE_BUSY) {
        if (++busy > kBusyRetries) return fail(err, mfx_error("MFXVideoVPP_RunFrameVPPAsync", sts));
        usleep(1000);
    }
    t_vpp += now_ms() - t0;
    c_vpp += cpu_ms() - c0;
    if (sts == MFX_ERR_MORE_DATA) {   // VPP holds the input for a later output
        n_vpp_more++;
        return true;
    }
    if (sts < MFX_ERR_NONE) return fail(err, mfx_error("MFXVideoVPP_RunFrameVPPAsync", sts));
    // 0.1.136: no sync point is an error, not a silent drop: the sink's time queue would then be one frame short.
    if (!sync) return fail(err, "VPP returned no sync point for a frame");
    inflight.push_back(Pending{sync, k, ts_ms(in->Data.TimeStamp), in->Data.Corrupted});
    next_slot = (k + 1) % kVppDepth;
    return true;
}

bool Decoder::init(uint32_t out_w, uint32_t out_h, std::string *err)
{
    State &s = *s_;
    s.release();
    s.out_w = out_w;
    s.out_h = out_h;
    if (out_w == 0 || out_h == 0 || (out_w & 1) || (out_h & 1)) return fail(err, "output size must be even and non-zero");

    // The VA display made here (vaGetDisplayDRM + vaInitialize, the path that worked on the car). The Media SDK session
    // and the encoder's QSV device both use it.
    av_log_set_level(AV_LOG_WARNING);   // 0.1.136: was DEBUG (very verbose FFmpeg log in the encode loop)
    s.fd = ::open("/dev/dri/renderD128", O_RDWR | O_CLOEXEC);
    if (s.fd < 0)
        return fail(err, std::string("open /dev/dri/renderD128 failed: errno ") + std::to_string(errno) + " (" + strerror(errno) + ")");
    s.va = vaGetDisplayDRM(s.fd);
    if (!s.va) {
        s.release();
        return fail(err, "vaGetDisplayDRM returned NULL");
    }
    int vmaj = 0, vmin = 0;
    VAStatus vs = vaInitialize(s.va, &vmaj, &vmin);
    if (vs != VA_STATUS_SUCCESS) {
        s.release();
        return fail(err, "vaInitialize status " + std::to_string((int)vs) + " (" + vaErrorStr(vs) + ")");
    }
    s.va_up = true;
    fprintf(stderr, "rideani-aniscaler: decoder: vaInitialize ok, VA-API %d.%d, vendor \"%s\"\n", vmaj, vmin,
            vaQueryVendorString(s.va) ? vaQueryVendorString(s.va) : "(none)");

    // FFmpeg's VA-API device on that display; the encoder's QSV device is derived from it.
    AVBufferRef *vdev = av_hwdevice_ctx_alloc(AV_HWDEVICE_TYPE_VAAPI);
    if (!vdev) {
        s.release();
        return fail(err, "av_hwdevice_ctx_alloc (VA-API) returned NULL");
    }
    AVVAAPIDeviceContext *hc = (AVVAAPIDeviceContext *)((AVHWDeviceContext *)vdev->data)->hwctx;
    hc->display = s.va;
    // The car's iHD (16.7.4) rejects the surface attributes FFmpeg adds (0.1.125); the quirk makes FFmpeg omit them.
    hc->driver_quirks = AV_VAAPI_DRIVER_QUIRK_USER_SET | AV_VAAPI_DRIVER_QUIRK_SURFACE_ATTRIBUTES;
    int rc = av_hwdevice_ctx_init(vdev);
    if (rc < 0) {
        av_buffer_unref(&vdev);
        s.release();
        return fail(err, "av_hwdevice_ctx_init (VA-API) failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")");
    }
    rc = av_hwdevice_ctx_create_derived(&s.dev, AV_HWDEVICE_TYPE_QSV, vdev, 0);
    av_buffer_unref(&vdev);   // the derived context keeps its own reference
    if (rc < 0) {
        s.release();
        return fail(err, "av_hwdevice_ctx_create_derived (QSV from VA-API) failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")");
    }

    // Opened now to report a missing or refusing Media SDK early; the first stream uses it.
    if (!s.open_session(err)) {
        s.release();
        return false;
    }
    return true;
}

bool Decoder::feed(const uint8_t *data, size_t len, const FrameSink &cb, std::string *err, bool /*end_of_au*/,
                   bool /*picture*/, int64_t pts_ms)
{
    State &s = *s_;
    if (!s.va) return fail(err, "decoder not initialised");   // 0.1.136: was !session, which failed after flush()
    if (!s.running) {
        if (!(nal_mask(data, len) & (1u << 7))) return true;   // nothing decodes before an SPS
        if (!s.start(data, len, err)) {
            s.stop();
            return false;
        }
        if (!s.running) return true;   // SPS without its PPS: the next unit may complete it
    }
    s.n_au++;
    return s.decode(data, len, pts_ms, cb, err);
}

void Decoder::flush(const FrameSink &cb)
{
    State &s = *s_;
    std::string err;
    if (s.running && !s.decode(nullptr, 0, -1, cb, &err))
        fprintf(stderr, "rideani-aniscaler: decoder flush: %s\n", err.c_str());
    if (s.running && !s.finish_all(cb, &err))   // 0.1.139: the pictures still in VPP
        fprintf(stderr, "rideani-aniscaler: decoder flush: %s\n", err.c_str());
    s.stop();
    fprintf(stderr,
            "rideani-aniscaler: decoder timing: frames %d, decode (MSDK) wall %.0f ms cpu %.0f ms, "
            "vpp wall %.0f ms cpu %.0f ms, copy %.0f ms, encoder callback %.0f ms\n",
            s.frames, s.t_dec, s.c_dec, s.t_vpp, s.c_vpp, s.t_copy, s.t_cb);
    fprintf(stderr, "rideani-aniscaler: decoder counters: access units %d, decode calls %d, MORE_DATA %d, MORE_SURFACE %d, "
            "device busy %d, warnings %d, VPP MORE_DATA %d\n",
            s.n_au, s.n_calls, s.n_more_data, s.n_more_surface, s.n_busy, s.n_warn, s.n_vpp_more);
    s.n_au = s.n_calls = s.n_more_data = s.n_more_surface = s.n_busy = s.n_warn = s.n_vpp_more = 0;
    s.frames = 0;
    s.t_dec = s.c_dec = s.t_vpp = s.c_vpp = s.t_copy = s.t_cb = 0;
}

void Decoder::shutdown() { s_->release(); }

void Decoder::set_buffers(BufferFn fn) { s_->buffers = std::move(fn); }

AVBufferRef *Decoder::device() const { return s_->dev; }

}  // namespace woc
