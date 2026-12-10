// SPDX-License-Identifier: GPL-3.0-or-later
#include "msdk_decoder.h"
#include "au_prep.h"
#include "sps.h"

#include <dlfcn.h>
#include <fcntl.h>
#include <unistd.h>

#include <cstdio>
#include <cstring>
#include <deque>
#include <utility>

#include <mfx/mfxvideo.h>

namespace {

// Each entry point is looked up by name, so nothing links against the dispatcher (see h264_decoder.cpp).
typedef mfxStatus (*InitExFn)(mfxInitParam, mfxSession *);
typedef mfxStatus (*InitFn)(mfxIMPL, mfxVersion *, mfxSession *);
typedef mfxStatus (*CloseFn)(mfxSession);
typedef mfxStatus (*SetHandleFn)(mfxSession, mfxHandleType, mfxHDL);
typedef mfxStatus (*SyncFn)(mfxSession, mfxSyncPoint, mfxU32);
typedef mfxStatus (*DecHeaderFn)(mfxSession, mfxBitstream *, mfxVideoParam *);
typedef mfxStatus (*DecQueryFn)(mfxSession, mfxVideoParam *, mfxFrameAllocRequest *);
typedef mfxStatus (*DecInitFn)(mfxSession, mfxVideoParam *);
typedef mfxStatus (*DecFrameFn)(mfxSession, mfxBitstream *, mfxFrameSurface1 *, mfxFrameSurface1 **, mfxSyncPoint *);
typedef mfxStatus (*VppQueryFn)(mfxSession, mfxVideoParam *, mfxFrameAllocRequest *);
typedef mfxStatus (*VppInitFn)(mfxSession, mfxVideoParam *);
typedef mfxStatus (*VppRunFn)(mfxSession, mfxFrameSurface1 *, mfxFrameSurface1 *, mfxExtVppAuxData *, mfxSyncPoint *);

struct Entry {
    void *lib = nullptr;
    InitExFn init_ex = nullptr;
    InitFn init = nullptr;                   // MFXInit: the fallback when MFXInitEx refuses (ridetube does the same)
    CloseFn close = nullptr;                 // MFXClose
    SetHandleFn set_handle = nullptr;
    SyncFn sync = nullptr;
    DecHeaderFn dec_header = nullptr;
    DecQueryFn dec_query_io = nullptr;
    DecInitFn dec_init = nullptr;
    DecFrameFn dec_frame = nullptr;
    CloseFn dec_close = nullptr;
    VppQueryFn vpp_query_io = nullptr;
    VppInitFn vpp_init = nullptr;
    VppRunFn vpp_run = nullptr;
    CloseFn vpp_close = nullptr;
};

const char *const kRuntimes[] = {"libmfxhw64.so.1", "/usr/lib/libmfxhw64.so", "libmfxhw64.so"};
const char kRender[] = "/dev/dri/renderD128";
const int kBusyRetries = 1000;      // MFX_WRN_DEVICE_BUSY retries, 1 ms apart
const int kStallLimit = 64;         // calls that give neither a frame nor more data
const mfxU32 kSyncWaitMs = 1000;

template <typename T>
bool sym(void *lib, const char *name, T &out) {
    out = reinterpret_cast<T>(dlsym(lib, name));
    return out != nullptr;
}

bool load_entry(Entry &e, std::string *err) {
    for (const char *n : kRuntimes) {
        if ((e.lib = dlopen(n, RTLD_NOW | RTLD_LOCAL))) break;
    }
    if (!e.lib) {
        *err = "libmfxhw64 not loadable";
        return false;
    }
    void *l = e.lib;
    if (!sym(l, "MFXInitEx", e.init_ex) || !sym(l, "MFXInit", e.init) || !sym(l, "MFXClose", e.close) ||
        !sym(l, "MFXVideoCORE_SetHandle", e.set_handle) || !sym(l, "MFXVideoCORE_SyncOperation", e.sync) ||
        !sym(l, "MFXVideoDECODE_DecodeHeader", e.dec_header) ||
        !sym(l, "MFXVideoDECODE_QueryIOSurf", e.dec_query_io) || !sym(l, "MFXVideoDECODE_Init", e.dec_init) ||
        !sym(l, "MFXVideoDECODE_DecodeFrameAsync", e.dec_frame) || !sym(l, "MFXVideoDECODE_Close", e.dec_close) ||
        !sym(l, "MFXVideoVPP_QueryIOSurf", e.vpp_query_io) || !sym(l, "MFXVideoVPP_Init", e.vpp_init) ||
        !sym(l, "MFXVideoVPP_RunFrameVPPAsync", e.vpp_run) || !sym(l, "MFXVideoVPP_Close", e.vpp_close)) {
        *err = "Media SDK entry points missing";
        return false;
    }
    return true;
}

// VA display on the GPU's render node (ytdec: vaGetDisplayDRM, vaInitialize). The VA types are void pointers here.
struct VaLib {
    void *va = nullptr, *drm = nullptr;
    void *(*get_display_drm)(int) = nullptr;
    int (*initialize)(void *, int *, int *) = nullptr;
    int (*terminate)(void *) = nullptr;
};

bool load_va(VaLib &v, std::string *err) {
    const char *va_names[] = {"libva.so.2", "libva.so.1"};
    const char *drm_names[] = {"libva-drm.so.2", "libva-drm.so.1"};
    for (const char *n : va_names) if ((v.va = dlopen(n, RTLD_NOW | RTLD_LOCAL))) break;
    for (const char *n : drm_names) if ((v.drm = dlopen(n, RTLD_NOW | RTLD_LOCAL))) break;
    if (!v.va || !v.drm) {
        *err = "libva or libva-drm not loadable";
        return false;
    }
    if (!sym(v.drm, "vaGetDisplayDRM", v.get_display_drm) || !sym(v.va, "vaInitialize", v.initialize) ||
        !sym(v.va, "vaTerminate", v.terminate)) {
        *err = "libva entry points missing";
        return false;
    }
    return true;
}

mfxU16 align16(mfxU32 v) { return static_cast<mfxU16>((v + 15) & ~15u); }

}  // namespace

struct MsdkFrameDecoder::Impl {
    Entry e;
    VaLib va;
    void *va_dpy = nullptr;
    int drm_fd = -1;
    mfxSession session = nullptr;
    bool open_ok = false;
    bool running = false;              // decoder and VPP are initialised for the stream's format
    int more_logged = 0;
    static constexpr int kDrainMax = 32;     // 0.1.72: most NULL-bitstream calls in one drain
    struct Ready {
        Frame f;
        mfxU64 stamp;                        // the number of the picture the frame belongs to
    };
    std::deque<Ready> ready;                 // 0.1.73: VPP output, with the picture number it came from
    static constexpr size_t kVppInMax = 16;  // 0.1.74: most decoded frames waiting in VPP (one or two in practice)
    std::deque<mfxU64> vpp_in;               // 0.1.73: picture numbers of the decoded frames given to VPP, oldest first
    mfxU64 next_seq = 1;                     // 0.1.73: number of the next picture (bs.TimeStamp)
    unsigned long late = 0;                  // 0.1.73: frames that came out during another picture's call (dropped)
    std::vector<uint8_t> sps_nal, pps_nal;   // 0.1.72: the last SPS and PPS seen (start code included)
    unsigned long drained_ = 0;        // 0.1.70: pictures the decoder gave only after a drain (no input) call               // 0.1.52: first few MORE_DATA results are logged
    bool hard_fail = false;            // the last picture hit an error: the decoder restarts clean on the next one (0.1.58)
    unsigned long fail_count = 0;      // pictures that hit an error (the log shows every 50th)
    std::string error;
    std::string reason;               // 0.1.63: why the last picture gave no frame

    mfxVideoParam dec, vpp;
    mfxExtOpaqueSurfaceAlloc dec_opaque, vpp_opaque;
    mfxExtBuffer *dec_ext[1], *vpp_ext[1];
    std::vector<mfxFrameSurface1> pool;
    std::vector<mfxFrameSurface1 *> pool_ptrs;
    mfxFrameSurface1 vout;
    std::vector<uint8_t> vout_mem;
    mfxU16 w = 0, h = 0;               // the picture size (crop), also the output size
    mfxU32 pitch = 0;                  // the VPP output's row pitch

    ~Impl() { stop(); }

    bool fail(const std::string &msg) {
        error = msg;
        hard_fail = true;
        std::fprintf(stderr, "msdk: %s\n", msg.c_str());
        stop();
        return false;
    }

    static std::string code(const char *what, mfxStatus sts) {
        return std::string(what) + " failed: " + std::to_string((int)sts);
    }

    bool open(std::string *err) {
        if (open_ok) return true;
        if (!load_entry(e, err)) return false;
        if (!load_va(va, err)) return false;
        drm_fd = ::open(kRender, O_RDWR);
        if (drm_fd < 0) {
            *err = std::string("open ") + kRender + " failed";
            return false;
        }
        va_dpy = va.get_display_drm(drm_fd);
        int maj = 0, min = 0;
        if (!va_dpy || va.initialize(va_dpy, &maj, &min) != 0) {
            *err = "vaInitialize failed";
            return false;
        }
        // ytdec's session: hardware through VA-API, GPU copy on (the VPP output is copied by the GPU)
        // API 1.24 = the unit's MSDK (ridetube's ytdec requests the same). The third_party headers are 1.35;
        // asking the 1.24 library for 1.35 is refused with MFX_ERR_UNSUPPORTED (-3), which is what the car showed.
        mfxVersion ver;
        ver.Major = 1;
        ver.Minor = 24;
        mfxInitParam ip;
        std::memset(&ip, 0, sizeof ip);
        ip.Implementation = MFX_IMPL_HARDWARE | MFX_IMPL_VIA_VAAPI;
        ip.Version = ver;
        ip.GPUCopy = MFX_GPUCOPY_ON;
        mfxStatus sts = e.init_ex(ip, &session);
        if (sts < MFX_ERR_NONE || !session) {
            const mfxStatus first = sts;
            sts = e.init(MFX_IMPL_HARDWARE | MFX_IMPL_VIA_VAAPI, &ver, &session);
            if (sts < MFX_ERR_NONE || !session) {
                *err = code("MFXInitEx", first) + ", " + code("MFXInit", sts);
                return false;
            }
        }
        sts = e.set_handle(session, MFX_HANDLE_VA_DISPLAY, va_dpy);
        if (sts < MFX_ERR_NONE) {
            *err = code("MFXVideoCORE_SetHandle", sts);
            return false;
        }
        open_ok = true;
        std::fprintf(stderr, "msdk: session open (VA-API, GPU copy)\n");
        return true;
    }

    // The first picture with an SPS sets the format; returns false (no error) while there is no SPS yet.
    bool start(mfxBitstream *bs) {
        std::memset(&dec, 0, sizeof dec);
        dec.mfx.CodecId = MFX_CODEC_AVC;
        mfxStatus sts = e.dec_header(session, bs, &dec);
        bs->DataOffset = 0;   // DecodeHeader moves the read position; the picture is decoded from its start
        if (sts == MFX_ERR_MORE_DATA) {
            // 0.1.54: no IDR in this sample (the camera sends non-IDR intra pictures, so DecodeHeader finds none):
            // the picture format comes from the SPS instead (the SPS is in every picture)
            SpsInfo info;
            if (!find_sps(bs->Data, bs->DataLength, info) || info.width <= 0 || info.height <= 0) return false;
            mfxFrameInfo &fi = dec.mfx.FrameInfo;
            std::memset(&fi, 0, sizeof fi);
            fi.FourCC = MFX_FOURCC_NV12;
            fi.ChromaFormat = MFX_CHROMAFORMAT_YUV420;
            fi.PicStruct = MFX_PICSTRUCT_PROGRESSIVE;
            fi.CropX = 0;
            fi.CropY = 0;
            fi.CropW = static_cast<mfxU16>(info.width);
            fi.CropH = static_cast<mfxU16>(info.height);
            fi.Width = align16(info.width);
            fi.Height = align16(info.height);
            fi.FrameRateExtN = 30;
            fi.FrameRateExtD = 1;
            dec.mfx.CodecProfile = static_cast<mfxU16>(info.profile);
            dec.mfx.CodecLevel = static_cast<mfxU16>(info.level);
        } else if (sts < MFX_ERR_NONE) {
            error = code("MFXVideoDECODE_DecodeHeader", sts);
            return false;
        }
        // one frame in flight (lowest latency); display order (B frames, as ytdec); decoder output is opaque
        dec.AsyncDepth = 1;
        dec.IOPattern = MFX_IOPATTERN_OUT_OPAQUE_MEMORY;
        dec.mfx.DecodedOrder = 0;

        const mfxFrameInfo in = dec.mfx.FrameInfo;
        w = in.CropW;
        h = in.CropH;
        if (!w || !h) {
            error = "DecodeHeader gave no picture size";
            return false;
        }

        // VPP: same size in and out, NV12, GPU memory in, system memory out (the copy)
        std::memset(&vpp, 0, sizeof vpp);
        vpp.AsyncDepth = 1;
        vpp.IOPattern = MFX_IOPATTERN_IN_OPAQUE_MEMORY | MFX_IOPATTERN_OUT_SYSTEM_MEMORY;
        vpp.vpp.In = in;
        mfxFrameInfo &out = vpp.vpp.Out;
        out = in;
        out.FourCC = MFX_FOURCC_NV12;
        out.ChromaFormat = MFX_CHROMAFORMAT_YUV420;
        out.PicStruct = MFX_PICSTRUCT_PROGRESSIVE;
        out.Width = align16(w);
        out.Height = align16(h);
        out.CropX = 0;
        out.CropY = 0;
        out.CropW = w;
        out.CropH = h;
        if (!in.FrameRateExtN || !in.FrameRateExtD) {
            vpp.vpp.In.FrameRateExtN = out.FrameRateExtN = 30;
            vpp.vpp.In.FrameRateExtD = out.FrameRateExtD = 1;
        }

        mfxFrameAllocRequest dec_req, vpp_req[2];
        std::memset(&dec_req, 0, sizeof dec_req);
        std::memset(vpp_req, 0, sizeof vpp_req);
        sts = e.dec_query_io(session, &dec, &dec_req);
        if (sts < MFX_ERR_NONE) return fail_ret(code("MFXVideoDECODE_QueryIOSurf", sts));
        sts = e.vpp_query_io(session, &vpp, vpp_req);
        if (sts < MFX_ERR_NONE) return fail_ret(code("MFXVideoVPP_QueryIOSurf", sts));
        mfxU16 n = static_cast<mfxU16>(dec_req.NumFrameSuggested + vpp_req[0].NumFrameSuggested);

        // opaque surfaces: the application gives headers only; the runtime allocates behind them at Init
        pool.assign(n, mfxFrameSurface1());
        pool_ptrs.resize(n);
        for (mfxU16 i = 0; i < n; i++) {
            pool[i].Info = in;
            pool_ptrs[i] = &pool[i];
        }
        std::memset(&dec_opaque, 0, sizeof dec_opaque);
        dec_opaque.Header.BufferId = MFX_EXTBUFF_OPAQUE_SURFACE_ALLOCATION;
        dec_opaque.Header.BufferSz = sizeof dec_opaque;
        dec_opaque.Out.Surfaces = pool_ptrs.data();
        dec_opaque.Out.NumSurface = n;
        dec_opaque.Out.Type = dec_req.Type;
        std::memset(&vpp_opaque, 0, sizeof vpp_opaque);
        vpp_opaque.Header = dec_opaque.Header;
        vpp_opaque.In = dec_opaque.Out;
        dec_ext[0] = &dec_opaque.Header;
        vpp_ext[0] = &vpp_opaque.Header;
        dec.ExtParam = dec_ext;
        dec.NumExtParam = 1;
        vpp.ExtParam = vpp_ext;
        vpp.NumExtParam = 1;

        sts = e.dec_init(session, &dec);
        if (sts < MFX_ERR_NONE) return fail_ret(code("MFXVideoDECODE_Init", sts));
        sts = e.vpp_init(session, &vpp);
        if (sts < MFX_ERR_NONE) {
            e.dec_close(session);
            return fail_ret(code("MFXVideoVPP_Init", sts));
        }

        pitch = out.Width;
        vout_mem.assign(static_cast<size_t>(pitch) * out.Height * 3 / 2, 0);
        std::memset(&vout, 0, sizeof vout);
        vout.Info = out;
        vout.Data.Y = vout_mem.data();
        vout.Data.UV = vout.Data.Y + static_cast<size_t>(pitch) * out.Height;
        vout.Data.Pitch = static_cast<mfxU16>(pitch);
        running = true;
        std::fprintf(stderr, "msdk: decoder %dx%d, %d surfaces\n", (int)w, (int)h, (int)n);
        return true;
    }

    bool fail_ret(const std::string &msg) {
        error = msg;
        hard_fail = true;
        return false;
    }

    void stop() {
        if (running) {
            e.dec_close(session);
            e.vpp_close(session);
            running = false;
        }
        ready.clear();
        vpp_in.clear();
        pool.clear();
        pool_ptrs.clear();
    }

    // 0.1.72: an IDR picture that lacks the SPS or the PPS gets the last ones seen put in front, after the AUD.
    std::vector<uint8_t> with_param_sets(const std::vector<uint8_t> &in) {
        std::vector<size_t> sc;                        // position of each 00 00 01
        for (size_t i = 0; i + 3 <= in.size();) {
            if (in[i] == 0 && in[i + 1] == 0 && in[i + 2] == 1) {
                sc.push_back(i);
                i += 3;
            } else {
                i++;
            }
        }
        bool has_sps = false, has_pps = false, idr = false, aud_first = false;
        for (size_t k = 0; k < sc.size(); ++k) {
            const size_t b = sc[k] + 3;
            size_t ne = k + 1 < sc.size() ? sc[k + 1] : in.size();
            while (ne > b && in[ne - 1] == 0) --ne;    // the zeros of the next start code (00 00 00 01)
            if (b >= ne) continue;
            const int type = in[b] & 0x1f;
            if (k == 0 && type == 9) aud_first = true;
            if (type == 5) idr = true;
            if (type == 7 || type == 8) {
                std::vector<uint8_t> &dst = type == 7 ? sps_nal : pps_nal;
                if (type == 7) has_sps = true;
                else has_pps = true;
                dst.assign({0, 0, 0, 1});
                dst.insert(dst.end(), in.begin() + b, in.begin() + ne);
            }
        }
        if (!idr || (has_sps && has_pps)) return in;
        std::vector<uint8_t> ins;
        if (!has_sps) ins.insert(ins.end(), sps_nal.begin(), sps_nal.end());
        if (!has_pps) ins.insert(ins.end(), pps_nal.begin(), pps_nal.end());
        if (ins.empty()) return in;                    // missing, and none seen yet
        size_t at = 0;
        if (aud_first) at = sc.size() > 1 ? sc[1] : in.size();
        std::vector<uint8_t> out;
        out.reserve(in.size() + ins.size());
        out.insert(out.end(), in.begin(), in.begin() + at);
        out.insert(out.end(), ins.begin(), ins.end());
        out.insert(out.end(), in.begin() + at, in.end());
        return out;
    }

    // VPP on a decoded surface; copies the NV12 result into out.
    bool convert(mfxFrameSurface1 *in, Frame &out) {
        if (in) {                                     // nullptr input: drain VPP
            in->Info.CropX = 0;
            in->Info.CropY = 0;
            in->Info.CropW = w;
            in->Info.CropH = h;
        }
        mfxSyncPoint sync = nullptr;
        mfxStatus sts;
        int busy = 0;
        while ((sts = e.vpp_run(session, in, &vout, nullptr, &sync)) == MFX_WRN_DEVICE_BUSY) {
            if (++busy > kBusyRetries) return fail_ret(code("MFXVideoVPP_RunFrameVPPAsync", sts));
            usleep(1000);
        }
        if (sts == MFX_ERR_MORE_DATA) {               // VPP holds the input for a later output
            reason = "VPP holds the frame (MORE_DATA)";
            return false;
        }
        if (sts < MFX_ERR_NONE) return fail_ret(code("MFXVideoVPP_RunFrameVPPAsync", sts));
        if (!sync) return false;
        sts = e.sync(session, sync, kSyncWaitMs);
        if (sts != MFX_ERR_NONE) return fail_ret(code("MFXVideoCORE_SyncOperation", sts));

        out.width = w;
        out.height = h;
        out.nv12.resize(static_cast<size_t>(w) * h * 3 / 2);
        for (mfxU16 r = 0; r < h; r++)
            std::memcpy(out.nv12.data() + static_cast<size_t>(r) * w, vout.Data.Y + static_cast<size_t>(r) * pitch, w);
        uint8_t *uv_dst = out.nv12.data() + static_cast<size_t>(w) * h;
        for (mfxU16 r = 0; r < h / 2; r++)
            std::memcpy(uv_dst + static_cast<size_t>(r) * w, vout.Data.UV + static_cast<size_t>(r) * pitch, w);
        return true;
    }

    // 0.1.58: an error on a picture stops the decoder (its state is released); the next picture starts it again, so
    // the GPU is tried on every picture. The picture that failed returns false (the worker's software fallback).
    // 0.1.73: returns only the frame of this picture. Frames of other pictures that come out in this call are dropped.
    // 0.1.93: the input stopped. Give the frames the decoder and VPP still hold, with no new input, and discard them.
    void drain_held() {
        if (!running) {
            ready.clear();
            return;
        }
        for (int n = 0; n < kDrainMax; ++n) {
            mfxFrameSurface1 *dwork = free_surface();
            if (!dwork) break;
            mfxFrameSurface1 *dsurf = nullptr;
            mfxSyncPoint dsync = nullptr;
            const mfxStatus dsts = e.dec_frame(session, nullptr, dwork, &dsurf, &dsync);
            if (dsts != MFX_ERR_NONE || !dsync) break;
            if (e.sync(session, dsync, kSyncWaitMs) != MFX_ERR_NONE) break;
            if (!feed_vpp(dsurf)) break;
        }
        for (int n = 0; n < kDrainMax && !vpp_in.empty(); ++n)
            if (!vpp_step(nullptr)) break;
        ready.clear();
    }

    bool decode(const std::vector<uint8_t> &annexb, Frame &out) {
        hard_fail = false;
        reason.clear();
        const mfxU64 seq = next_seq++;
        decode_picture(annexb, seq);
        if (hard_fail) {
            if (fail_count++ % 50 == 0)
                std::fprintf(stderr, "msdk: picture failed (%s), %lu so far; the GPU is tried again on the next picture\n",
                             error.c_str(), fail_count);
            stop();
        }
        bool found = false;
        while (!ready.empty()) {
            Ready r = std::move(ready.front());
            ready.pop_front();
            if (!found && r.stamp == seq) {
                out = std::move(r.f);
                found = true;
            } else {
                if (late++ % 50 == 0)
                    std::fprintf(stderr, "msdk: frame of another picture dropped (%lu so far)\n", late);
            }
        }
        if (found) return true;
        if (reason.empty()) reason = "this picture's frame is still held (decoder or VPP)";
        return false;
    }

    mfxFrameSurface1 *free_surface() {
        for (auto &s : pool)
            if (!s.Data.Locked) return &s;
        return nullptr;
    }

    // 0.1.73: a decoded frame goes to VPP; its picture number (Data.TimeStamp) queues behind the frames already given.
    // 0.1.74: when VPP keeps more frames than it should, the pairing can no longer be trusted: fail the picture, which
    // stops the decoder (stop() clears the queues), instead of growing or pairing frames with the wrong picture.
    bool feed_vpp(mfxFrameSurface1 *s) {
        if (vpp_in.size() >= kVppInMax) return fail_ret("VPP and decoder frames out of step");
        vpp_in.push_back(s->Data.TimeStamp);
        vpp_step(s);
        return true;
    }

    // One VPP call. in is a decoded frame, or nullptr to drain. A frame that comes out is queued with the number of
    // the picture it belongs to: VPP gives its frames in the order they were given.
    bool vpp_step(mfxFrameSurface1 *in) {
        Frame f;
        if (!convert(in, f)) return false;
        mfxU64 stamp = 0;
        if (!vpp_in.empty()) {
            stamp = vpp_in.front();
            vpp_in.pop_front();
        }
        ready.push_back(Ready{std::move(f), stamp});
        return true;
    }

    bool decode_picture(const std::vector<uint8_t> &annexb_in, mfxU64 seq) {
        // 0.1.54: a recovery point SEI in front of an intra picture lets the decoder start at it (au_prep.h)
        const std::vector<uint8_t> annexb = prepare_picture(with_param_sets(annexb_in));
        mfxBitstream bs;
        std::memset(&bs, 0, sizeof bs);
        bs.Data = const_cast<mfxU8 *>(annexb.data());
        bs.DataLength = static_cast<mfxU32>(annexb.size());
        bs.MaxLength = static_cast<mfxU32>(annexb.size());
        bs.DataFlag = MFX_BITSTREAM_COMPLETE_FRAME;   // 0.1.72: one complete picture per call
        bs.TimeStamp = seq;                           // 0.1.73: the picture number, kept with the frame it gives
        if (!running && !start(&bs)) {
            reason = "decoder not started (no SPS/IDR accepted yet)";
            return false;
        }
        if (!running) {
            reason = "decoder not running";
            return false;
        }

        // The picture is fed until the decoder has taken all of it (MORE_DATA), as the SDK manual says. Each frame that
        // comes out on the way is synced and given to VPP.
        constexpr int kPictureRounds = 64;
        int busy = 0, stalls = 0, rounds = 0;
        for (;;) {
            mfxFrameSurface1 *work = free_surface();
            if (!work) return fail_ret("no free decode surface");
            mfxFrameSurface1 *surf = nullptr;
            mfxSyncPoint sync = nullptr;
            const mfxStatus sts = e.dec_frame(session, &bs, work, &surf, &sync);
            if (sts == MFX_WRN_DEVICE_BUSY) {
                if (++busy > kBusyRetries) return fail_ret(code("MFXVideoDECODE_DecodeFrameAsync", sts));
                usleep(1000);
                continue;
            }
            busy = 0;
            if (sts == MFX_ERR_MORE_DATA) break;      // the picture is taken; the decoder wants the next one
            if (sts == MFX_ERR_INCOMPATIBLE_VIDEO_PARAM) {
                hard_fail = true;
                stop();                               // a new format: the next picture starts again
                return false;
            }
            if (sts < MFX_ERR_NONE && sts != MFX_ERR_MORE_SURFACE)
                return fail_ret(code("MFXVideoDECODE_DecodeFrameAsync", sts));
            if (sync) {
                stalls = 0;
                const mfxStatus ss = e.sync(session, sync, kSyncWaitMs);
                if (ss != MFX_ERR_NONE) return fail_ret(code("MFXVideoCORE_SyncOperation", ss));
                if (!feed_vpp(surf)) return false;
            } else if (++stalls > kStallLimit) {
                return fail_ret("MFXVideoDECODE_DecodeFrameAsync makes no progress");
            }
            if (++rounds > kPictureRounds) return fail_ret("MFXVideoDECODE_DecodeFrameAsync does not finish the picture");
        }

        // The decoder can keep frames of its own (reordering): NULL bitstream until MORE_DATA, as the SDK manual says.
        for (int n = 0; n < kDrainMax; ++n) {
            mfxFrameSurface1 *dwork = free_surface();
            if (!dwork) break;
            mfxFrameSurface1 *dsurf = nullptr;
            mfxSyncPoint dsync = nullptr;
            const mfxStatus dsts = e.dec_frame(session, nullptr, dwork, &dsurf, &dsync);
            if (dsts != MFX_ERR_NONE || !dsync) break;       // MORE_DATA: nothing more is held
            if (e.sync(session, dsync, kSyncWaitMs) != MFX_ERR_NONE) break;
            if (drained_++ % 50 == 0)
                std::fprintf(stderr, "msdk: drained held frames (%lu so far)\n", drained_);
            if (!feed_vpp(dsurf)) return false;
        }
        // VPP can hold frames as well: NULL input until it gives no more
        for (int n = 0; n < kDrainMax && !vpp_in.empty(); ++n)
            if (!vpp_step(nullptr)) break;
        return true;
    }

};

MsdkFrameDecoder::MsdkFrameDecoder() : impl_(new Impl()) {}

MsdkFrameDecoder::~MsdkFrameDecoder() {
    if (impl_ && impl_->session) {
        impl_->stop();
        impl_->e.close(impl_->session);
        impl_->session = nullptr;
    }
    if (impl_ && impl_->va_dpy) impl_->va.terminate(impl_->va_dpy);
    if (impl_ && impl_->drm_fd >= 0) ::close(impl_->drm_fd);
}

bool MsdkFrameDecoder::open(std::string *err) {
    if (impl_->open(err)) return true;
    impl_->error = *err;
    return false;
}

bool MsdkFrameDecoder::decode(const std::vector<uint8_t> &annexb, Frame &out) {
    if (!impl_->open_ok) return false;
    return impl_->decode(annexb, out);
}

void MsdkFrameDecoder::reset() { impl_->stop(); }

void MsdkFrameDecoder::drain() { impl_->drain_held(); }

bool MsdkFrameDecoder::usable() const { return impl_ && impl_->open_ok; }

bool MsdkFrameDecoder::failed_last() const { return impl_ && impl_->hard_fail; }

const char *MsdkFrameDecoder::no_frame_reason() const { return impl_ ? impl_->reason.c_str() : ""; }

const std::string &MsdkFrameDecoder::last_error() const { return impl_->error; }
