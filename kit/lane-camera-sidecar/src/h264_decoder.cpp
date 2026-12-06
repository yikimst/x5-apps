// SPDX-License-Identifier: GPL-3.0-or-later
#include "h264_decoder.h"
#include "au_prep.h"

#include <dlfcn.h>
#include <fcntl.h>
#include <unistd.h>

#include <cstdio>
#include <cstring>
#include <deque>
#include <vector>

#include <mfx/mfxvideo.h>
#include <mfx/mfxsession.h>
#include <va/va_types.h>

// The unit's Media SDK runtime is loaded by name, so the build needs only the headers (third_party/) and no link to
// the dispatcher. The GPU path (kGpu): libmfxhw64 decodes on the Intel GPU through VA-API, and the application
// provides the frames as VA surfaces (VA allocator below); each frame is read in system memory by vaDeriveImage +
// vaMapBuffer, as the Intel samples do. The software path (!kGpu): libmfxsw64 on the CPU, NV12 buffers of our own.
namespace {

#ifdef LCS_DECODE_SW
const bool kGpu = false;   // A/B build: the software runtime on the same pictures
#else
const bool kGpu = true;
#endif

typedef mfxStatus (*InitFn)(mfxIMPL, mfxVersion *, mfxSession *);
typedef mfxStatus (*CloseFn)(mfxSession);
typedef mfxStatus (*QueryImplFn)(mfxSession, mfxIMPL *);
typedef mfxStatus (*SyncFn)(mfxSession, mfxSyncPoint, mfxU32);
typedef mfxStatus (*SetAllocFn)(mfxSession, mfxFrameAllocator *);
typedef mfxStatus (*SetHandleFn)(mfxSession, mfxHandleType, mfxHDL);
typedef mfxStatus (*DecHeaderFn)(mfxSession, mfxBitstream *, mfxVideoParam *);
typedef mfxStatus (*DecInitFn)(mfxSession, mfxVideoParam *);
typedef mfxStatus (*QueryIOSurfFn)(mfxSession, mfxVideoParam *, mfxFrameAllocRequest *);
typedef mfxStatus (*DecQueryFn)(mfxSession, mfxVideoParam *, mfxVideoParam *);
typedef mfxStatus (*DecCloseFn)(mfxSession);
typedef mfxStatus (*DecFrameFn)(mfxSession, mfxBitstream *, mfxFrameSurface1 *, mfxFrameSurface1 **, mfxSyncPoint *);

typedef void *(*GetDisplayDRMFn)(int fd);
typedef VAStatus (*VaInitializeFn)(VADisplay dpy, int *major, int *minor);
typedef VAStatus (*VaCreateSurfacesFn)(VADisplay dpy, unsigned int format, unsigned int w, unsigned int h,
                                       VASurfaceID *surfaces, unsigned int n, void *attribs, unsigned int nattribs);
typedef VAStatus (*VaDestroySurfacesFn)(VADisplay dpy, VASurfaceID *surfaces, int n);
typedef VAStatus (*VaDeriveImageFn)(VADisplay dpy, VASurfaceID surface, VAImage *image);
typedef VAStatus (*VaDestroyImageFn)(VADisplay dpy, VAImageID image);
typedef VAStatus (*VaMapBufferFn)(VADisplay dpy, VABufferID buf, void **data);
typedef VAStatus (*VaUnmapBufferFn)(VADisplay dpy, VABufferID buf);

struct Entry {
    InitFn init = nullptr;
    CloseFn close = nullptr;
    QueryImplFn query_impl = nullptr;
    SyncFn sync = nullptr;
    SetAllocFn set_alloc = nullptr;
    SetHandleFn set_handle = nullptr;
    DecHeaderFn dec_header = nullptr;
    DecInitFn dec_init = nullptr;
    QueryIOSurfFn query_iosurf = nullptr;
    DecQueryFn dec_query = nullptr;   // optional: the sample calls it before QueryIOSurf
    DecCloseFn dec_close = nullptr;
    DecFrameFn dec_frame = nullptr;
};

// Resolves every entry point from one library; false if any is missing.
bool resolve(void *lib, Entry &e) {
    e.init = reinterpret_cast<InitFn>(dlsym(lib, "MFXInit"));
    e.close = reinterpret_cast<CloseFn>(dlsym(lib, "MFXClose"));
    e.query_impl = reinterpret_cast<QueryImplFn>(dlsym(lib, "MFXQueryIMPL"));
    e.sync = reinterpret_cast<SyncFn>(dlsym(lib, "MFXVideoCORE_SyncOperation"));
    e.set_alloc = reinterpret_cast<SetAllocFn>(dlsym(lib, "MFXVideoCORE_SetFrameAllocator"));
    e.set_handle = reinterpret_cast<SetHandleFn>(dlsym(lib, "MFXVideoCORE_SetHandle"));
    e.dec_header = reinterpret_cast<DecHeaderFn>(dlsym(lib, "MFXVideoDECODE_DecodeHeader"));
    e.dec_init = reinterpret_cast<DecInitFn>(dlsym(lib, "MFXVideoDECODE_Init"));
    e.query_iosurf = reinterpret_cast<QueryIOSurfFn>(dlsym(lib, "MFXVideoDECODE_QueryIOSurf"));
    e.dec_query = reinterpret_cast<DecQueryFn>(dlsym(lib, "MFXVideoDECODE_Query"));
    e.dec_close = reinterpret_cast<DecCloseFn>(dlsym(lib, "MFXVideoDECODE_Close"));
    e.dec_frame = reinterpret_cast<DecFrameFn>(dlsym(lib, "MFXVideoDECODE_DecodeFrameAsync"));
    return e.init && e.close && e.sync && e.set_alloc && e.set_handle && e.dec_header && e.dec_init &&
           e.query_iosurf && e.dec_close && e.dec_frame;
}

const char *const kRuntimesGpu[] = {"libmfxhw64.so", "libmfxhw64.so.1", "libmfx.so.1"};
const char *const kRuntimesSw[] = {"libmfxsw64.so", "libmfxsw64.so.1", "libmfx.so.1"};

Entry g_entry;              // the resolved entry points, once
void *g_va_dpy = nullptr;   // the VA-API display on the unit's GPU, opened once, kept for the life of the process

struct VaFns {
    VaInitializeFn initialize = nullptr;
    VaCreateSurfacesFn create = nullptr;
    VaDestroySurfacesFn destroy = nullptr;
    VaDeriveImageFn derive = nullptr;
    VaDestroyImageFn destroy_image = nullptr;
    VaMapBufferFn map = nullptr;
    VaUnmapBufferFn unmap = nullptr;
};
VaFns g_va;

// the session handle is kept as void * in the header, so the runtime's header types stay in this file
inline mfxSession sess(void *p) { return static_cast<mfxSession>(p); }

// Opens the VA-API display the way tools/va_probe.cpp does (vaGetDisplayDRM on renderD128, then vaInitialize), and
// resolves the VA functions the allocator uses.
bool open_va(std::string *err) {
    const char *va_names[] = {"libva.so.2", "libva.so.1"};
    const char *drm_names[] = {"libva-drm.so.2", "libva-drm.so.1"};
    void *va = nullptr;
    void *drm = nullptr;
    for (const char *n : va_names)
        if ((va = dlopen(n, RTLD_NOW | RTLD_LOCAL))) break;
    for (const char *n : drm_names)
        if ((drm = dlopen(n, RTLD_NOW | RTLD_LOCAL))) break;
    if (!va || !drm) {
        *err = "libva or libva-drm not loadable";
        return false;
    }
    GetDisplayDRMFn get = reinterpret_cast<GetDisplayDRMFn>(dlsym(drm, "vaGetDisplayDRM"));
    g_va.initialize = reinterpret_cast<VaInitializeFn>(dlsym(va, "vaInitialize"));
    g_va.create = reinterpret_cast<VaCreateSurfacesFn>(dlsym(va, "vaCreateSurfaces"));
    g_va.destroy = reinterpret_cast<VaDestroySurfacesFn>(dlsym(va, "vaDestroySurfaces"));
    g_va.derive = reinterpret_cast<VaDeriveImageFn>(dlsym(va, "vaDeriveImage"));
    g_va.destroy_image = reinterpret_cast<VaDestroyImageFn>(dlsym(va, "vaDestroyImage"));
    g_va.map = reinterpret_cast<VaMapBufferFn>(dlsym(va, "vaMapBuffer"));
    g_va.unmap = reinterpret_cast<VaUnmapBufferFn>(dlsym(va, "vaUnmapBuffer"));
    if (!get || !g_va.initialize || !g_va.create || !g_va.destroy || !g_va.derive || !g_va.destroy_image ||
        !g_va.map || !g_va.unmap) {
        *err = "libva entry points missing";
        return false;
    }
    int fd = ::open("/dev/dri/renderD128", O_RDWR);
    if (fd < 0) {
        *err = "cannot open /dev/dri/renderD128";
        return false;
    }
    void *dpy = get(fd);
    int major = 0;
    int minor = 0;
    if (!dpy || g_va.initialize(dpy, &major, &minor) != VA_STATUS_SUCCESS) {
        *err = "vaInitialize failed on renderD128";
        ::close(fd);
        return false;
    }
    g_va_dpy = dpy;
    std::fprintf(stderr, "decoder: VA-API %d.%d display ready on renderD128\n", major, minor);
    return true;
}

// The camera's pictures have no IDR and no AUD, and the GPU decoder starts only at an IDR or a recovery point. An
// intra picture gets a recovery point SEI (recovery_frame_cnt 0) in front of its first slice, as au_prep does for the
// clips (there after the AUD). A picture that already has one is passed unchanged.
std::vector<uint8_t> add_recovery_point(const std::vector<uint8_t> &pic) {
    static const uint8_t kRecoveryPoint[] = {0x00, 0x00, 0x00, 0x01, 0x06, 0x06, 0x01, 0xC4, 0x80};
    const size_t n = pic.size();
    for (size_t i = 0; i + 4 <= n; ++i) {
        if (pic[i] != 0 || pic[i + 1] != 0 || pic[i + 2] != 1) continue;
        const int type = pic[i + 3] & 0x1f;
        if (type == 6 && i + 5 < n && pic[i + 4] == 0x06) return pic;   // a recovery point is there already
        if (type == 1 || type == 5) {   // the first slice: the SEI goes in front of it
            const size_t at = (i > 0 && pic[i - 1] == 0) ? i - 1 : i;
            std::vector<uint8_t> out;
            out.reserve(n + sizeof kRecoveryPoint);
            out.insert(out.end(), pic.begin(), pic.begin() + (std::ptrdiff_t)at);
            out.insert(out.end(), kRecoveryPoint, kRecoveryPoint + sizeof kRecoveryPoint);
            out.insert(out.end(), pic.begin() + (std::ptrdiff_t)at, pic.end());
            return out;
        }
        i += 2;
    }
    return pic;
}

// The GPU frames: VA surfaces. The runtime asks for them (Alloc), names them (GetHDL) and reads them (Lock/Unlock).
struct VaFrame {
    VASurfaceID surf = 0;
    VAImage img;
    bool mapped = false;
};

struct VaAllocator {
    mfxFrameAllocator fa;
    std::deque<VaFrame> frames;                   // deques: the addresses the ids point to stay valid
    std::deque<std::vector<mfxMemId>> mid_sets;   // one id array per Alloc call
    std::vector<mfxFrameSurface1> surf;           // the work surfaces handed to the decoder, one per frame
};

// The surface attributes the Intel sample passes to vaCreateSurfaces: the pixel format (NV12). Layout as libva's
// VASurfaceAttrib / VAGenericValue on 64-bit: type, flags, then a generic value of (type, int or pointer).
struct VaGenericValue {
    int type;   // 1: integer
    union {
        int i;
        void *p;
    } value;
};
struct VaSurfaceAttrib {
    int type;               // 1: VASurfaceAttribPixelFormat
    unsigned int flags;     // 2: VA_SURFACE_ATTRIB_SETTABLE
    VaGenericValue value;
};

mfxStatus va_alloc(mfxHDL pthis, mfxFrameAllocRequest *req, mfxFrameAllocResponse *resp) {
    VaAllocator *a = static_cast<VaAllocator *>(pthis);
    if (req->Info.FourCC != MFX_FOURCC_NV12) return MFX_ERR_UNSUPPORTED;
    const unsigned int w = req->Info.Width;
    const unsigned int h = req->Info.Height;
    const size_t n = req->NumFrameSuggested;
    if (w == 0 || h == 0 || n == 0) return MFX_ERR_UNSUPPORTED;
    std::fprintf(stderr, "decoder: runtime Alloc %zux%u x%zu type 0x%x\n", (size_t)w, h, n, (unsigned)req->Type);
    std::vector<VASurfaceID> ids(n, 0);
    VaSurfaceAttrib attr;
    std::memset(&attr, 0, sizeof attr);
    attr.type = 1;
    attr.flags = 2;
    attr.value.type = 1;
    attr.value.value.i = (int)VA_FOURCC_NV12;
    if (g_va.create(g_va_dpy, VA_RT_FORMAT_YUV420, w, h, ids.data(), (unsigned int)n, &attr, 1) !=
        VA_STATUS_SUCCESS)
        return MFX_ERR_MEMORY_ALLOC;
    a->mid_sets.emplace_back(n, nullptr);
    std::vector<mfxMemId> &mids = a->mid_sets.back();
    for (size_t i = 0; i < n; ++i) {
        a->frames.emplace_back();
        a->frames.back().surf = ids[i];
        mids[i] = &a->frames.back();
    }
    resp->mids = mids.data();
    resp->NumFrameActual = (mfxU16)n;
    return MFX_ERR_NONE;
}

// Maps the surface for CPU access: NV12 with the luma and the interleaved chroma planes.
mfxStatus va_lock(mfxHDL pthis, mfxMemId mid, mfxFrameData *ptr) {
    (void)pthis;
    VaFrame *f = static_cast<VaFrame *>(mid);
    if (!f || !ptr) return MFX_ERR_INVALID_HANDLE;
    if (g_va.derive(g_va_dpy, f->surf, &f->img) != VA_STATUS_SUCCESS) return MFX_ERR_LOCK_MEMORY;
    if (f->img.format.fourcc != VA_FOURCC_NV12) {
        g_va.destroy_image(g_va_dpy, f->img.image_id);
        return MFX_ERR_LOCK_MEMORY;
    }
    void *p = nullptr;
    if (g_va.map(g_va_dpy, f->img.buf, &p) != VA_STATUS_SUCCESS || !p) {
        g_va.destroy_image(g_va_dpy, f->img.image_id);
        return MFX_ERR_LOCK_MEMORY;
    }
    uint8_t *base = static_cast<uint8_t *>(p);
    ptr->Pitch = (mfxU16)f->img.pitches[0];
    ptr->Y = base + f->img.offsets[0];
    ptr->UV = base + f->img.offsets[1];
    f->mapped = true;
    return MFX_ERR_NONE;
}

mfxStatus va_unlock(mfxHDL pthis, mfxMemId mid, mfxFrameData *ptr) {
    (void)pthis;
    VaFrame *f = static_cast<VaFrame *>(mid);
    if (!f) return MFX_ERR_INVALID_HANDLE;
    if (f->mapped) {
        g_va.unmap(g_va_dpy, f->img.buf);
        g_va.destroy_image(g_va_dpy, f->img.image_id);
        f->mapped = false;
    }
    if (ptr) {
        ptr->Y = nullptr;
        ptr->UV = nullptr;
        ptr->Pitch = 0;
    }
    return MFX_ERR_NONE;
}

mfxStatus va_gethdl(mfxHDL pthis, mfxMemId mid, mfxHDL *handle) {
    (void)pthis;
    VaFrame *f = static_cast<VaFrame *>(mid);
    if (!f || !handle) return MFX_ERR_INVALID_HANDLE;
    *handle = &f->surf;   // a VASurfaceID *, as the Intel sample returns it
    return MFX_ERR_NONE;
}

// The frames live as long as the decoder: the runtime may still hold their ids after Free.
mfxStatus va_free(mfxHDL pthis, mfxFrameAllocResponse *resp) {
    (void)pthis;
    (void)resp;
    return MFX_ERR_NONE;
}

// The software frames: NV12 buffers of our own, written by the decoder directly (no lock needed).
struct SysPool {
    std::vector<std::vector<uint8_t>> bufs;
    std::vector<mfxFrameSurface1> surf;
};

}  // namespace

H264Decoder::~H264Decoder() {
    if (session_) {
        if (inited_) g_entry.dec_close(sess(session_));
        g_entry.close(sess(session_));
    }
    // after the session: the runtime may still use the frames until then
    if (kGpu)
        delete static_cast<VaAllocator *>(pool_);
    else
        delete static_cast<SysPool *>(pool_);
}

bool H264Decoder::open(std::string *err) {
    if (session_) return true;
    std::string tried;
    const char *const *names = kGpu ? kRuntimesGpu : kRuntimesSw;
    for (size_t k = 0; k < 3; ++k) {
        const char *name = names[k];
        void *lib = dlopen(name, RTLD_NOW | RTLD_LOCAL);
        if (!lib) {
            tried += std::string(name) + " (" + dlerror() + "); ";
            continue;
        }
        Entry e;
        if (!resolve(lib, e)) {
            tried += std::string(name) + " (missing Media SDK entry points); ";
            dlclose(lib);
            continue;
        }
        g_entry = e;
        lib_ = lib;
        break;
    }
    if (!lib_) {
        *err = "no Media SDK runtime: " + tried;
        return false;
    }
    mfxVersion ver;
    std::memset(&ver, 0, sizeof ver);
    ver.Major = 1;   // the oldest API this code uses: the runtime's newer versions accept it
    ver.Minor = 0;
    mfxSession s = nullptr;
    mfxStatus sts = g_entry.init(kGpu ? MFX_IMPL_HARDWARE_ANY : MFX_IMPL_SOFTWARE, &ver, &s);
    if (sts != MFX_ERR_NONE || !s) {
        *err = "MFXInit failed: " + std::to_string((int)sts);
        return false;
    }
    session_ = s;

    if (kGpu) {
        std::string verr;
        if (!open_va(&verr)) {
            *err = verr;
            return false;
        }
        sts = g_entry.set_handle(sess(session_), MFX_HANDLE_VA_DISPLAY, g_va_dpy);
        if (sts != MFX_ERR_NONE) {
            *err = "MFXVideoCORE_SetHandle failed: " + std::to_string((int)sts);
            return false;
        }
    }

    mfxIMPL impl = 0;
    if (g_entry.query_impl && g_entry.query_impl(s, &impl) == MFX_ERR_NONE)
        std::fprintf(stderr, "decoder: Media SDK session open, implementation 0x%x\n", (unsigned)impl);
    else
        std::fprintf(stderr, "decoder: Media SDK session open\n");
    return true;
}

// The first picture that carries an SPS sets the stream's format; the decoder is opened with it.
bool H264Decoder::init_decoder(void *bsv, std::string *err) {
    mfxBitstream *bs = static_cast<mfxBitstream *>(bsv);
    mfxVideoParam par;
    std::memset(&par, 0, sizeof par);
    par.mfx.CodecId = MFX_CODEC_AVC;
    mfxStatus sts = g_entry.dec_header(sess(session_), bs, &par);
    bs->DataOffset = 0;   // DecodeHeader moves the read position; the picture is decoded from its start
    if (sts != MFX_ERR_NONE) {
        *err = "no SPS yet";
        return false;
    }
    // the GPU decodes into video memory (VA surfaces), as the Intel sample does for hardware; each frame is mapped
    // for the CPU when it is read. The software path writes its own system-memory buffers.
    par.IOPattern = kGpu ? MFX_IOPATTERN_OUT_VIDEO_MEMORY : MFX_IOPATTERN_OUT_SYSTEM_MEMORY;
    par.AsyncDepth = (variant_ & 1) ? 4 : 1;   // 1: one picture in, its frame out; 4: the sample's default
    if (variant_ & 2) {                        // a frame rate, in case the runtime wants one
        par.mfx.FrameInfo.FrameRateExtN = 25;
        par.mfx.FrameInfo.FrameRateExtD = 1;
    }
    std::fprintf(stderr, "decoder: settings variant %d (AsyncDepth %d, frame rate %s)\n", variant_,
                 (int)par.AsyncDepth, (variant_ & 2) ? "25/1" : "from the stream");
    par.mfx.FrameInfo.FourCC = MFX_FOURCC_NV12;
    par.mfx.FrameInfo.ChromaFormat = MFX_CHROMAFORMAT_YUV420;

    // the sample's order: Query fills in what the decoder needs (bit depth, shift, picture structure) before QueryIOSurf
    if (g_entry.dec_query) {
        mfxStatus qs = g_entry.dec_query(sess(session_), &par, &par);
        std::fprintf(stderr, "decoder: Query %d; FrameInfo bit depth %u/%u shift %u picstruct %u chroma %u fourcc 0x%x\n",
                     (int)qs, (unsigned)par.mfx.FrameInfo.BitDepthLuma, (unsigned)par.mfx.FrameInfo.BitDepthChroma,
                     (unsigned)par.mfx.FrameInfo.Shift, (unsigned)par.mfx.FrameInfo.PicStruct,
                     (unsigned)par.mfx.FrameInfo.ChromaFormat, (unsigned)par.mfx.FrameInfo.FourCC);
    }

    // the frames: the decoder says how many it needs, and we provide them (the work surfaces of the decode calls)
    mfxFrameAllocRequest req;
    std::memset(&req, 0, sizeof req);
    sts = g_entry.query_iosurf(sess(session_), &par, &req);
    if (sts != MFX_ERR_NONE || req.Info.Width == 0 || req.Info.Height == 0) {
        *err = "MFXVideoDECODE_QueryIOSurf failed: " + std::to_string((int)sts);
        return false;
    }
    // the runtime's minimum is one frame, but the reference frames it keeps (DPB) are held out of the pool too: 32
    if (req.NumFrameSuggested < 32) req.NumFrameSuggested = 32;
    std::fprintf(stderr, "decoder: QueryIOSurf type 0x%x bit depth %u/%u shift %u picstruct %u chroma %u fourcc 0x%x\n",
                 (unsigned)req.Type, (unsigned)req.Info.BitDepthLuma, (unsigned)req.Info.BitDepthChroma,
                 (unsigned)req.Info.Shift, (unsigned)req.Info.PicStruct, (unsigned)req.Info.ChromaFormat,
                 (unsigned)req.Info.FourCC);
    if (kGpu) {
        VaAllocator *va = new VaAllocator();
        std::memset(&va->fa, 0, sizeof va->fa);
        va->fa.pthis = va;
        va->fa.Alloc = va_alloc;
        va->fa.Lock = va_lock;
        va->fa.Unlock = va_unlock;
        va->fa.GetHDL = va_gethdl;
        va->fa.Free = va_free;
        pool_ = va;
        sts = g_entry.set_alloc(sess(session_), &va->fa);
        if (sts != MFX_ERR_NONE) {
            *err = "MFXVideoCORE_SetFrameAllocator failed: " + std::to_string((int)sts);
            return false;
        }
        mfxFrameAllocResponse resp;
        std::memset(&resp, 0, sizeof resp);
        if (va_alloc(va, &req, &resp) != MFX_ERR_NONE) {
            *err = "VA surface allocation failed";
            return false;
        }
        va->surf.assign(resp.NumFrameActual, mfxFrameSurface1());
        for (size_t i = 0; i < va->surf.size(); ++i) {
            va->surf[i].Info = req.Info;
            va->surf[i].Data.MemType = req.Type;   // the sample's frame.Data.MemType = Request.Type
            va->surf[i].Data.MemId = resp.mids[i];
        }
    } else {
        SysPool *pool = new SysPool();
        pool_ = pool;
        const size_t w = req.Info.Width;
        const size_t h = req.Info.Height;
        const size_t n = req.NumFrameSuggested;
        pool->bufs.assign(n, std::vector<uint8_t>(w * h * 3 / 2, 0));
        pool->surf.assign(n, mfxFrameSurface1());
        for (size_t i = 0; i < n; ++i) {
            mfxFrameSurface1 &f = pool->surf[i];
            std::memset(&f, 0, sizeof f);
            f.Info = req.Info;
            f.Data.Pitch = (mfxU16)w;
            f.Data.Y = pool->bufs[i].data();
            f.Data.UV = pool->bufs[i].data() + w * h;
        }
    }

    sts = g_entry.dec_init(sess(session_), &par);
    if (sts != MFX_ERR_NONE) {
        *err = "MFXVideoDECODE_Init failed: " + std::to_string((int)sts);
        return false;
    }
    inited_ = true;
    if (kGpu) {
        size_t held = 0;
        for (const mfxFrameSurface1 &f : static_cast<VaAllocator *>(pool_)->surf) held += f.Data.Locked != 0;
        std::fprintf(stderr, "decoder: after DecodeInit %zu of %zu surfaces held\n", held,
                     static_cast<VaAllocator *>(pool_)->surf.size());
    }
    std::fprintf(stderr, "decoder: H.264 ready, %dx%d (crop %dx%d), Media SDK %s, NV12 in system memory, %zu frames\n",
                 (int)par.mfx.FrameInfo.Width, (int)par.mfx.FrameInfo.Height, (int)par.mfx.FrameInfo.CropW,
                 (int)par.mfx.FrameInfo.CropH, kGpu ? "hardware (VA-API)" : "software",
                 kGpu ? static_cast<VaAllocator *>(pool_)->surf.size() : static_cast<SysPool *>(pool_)->surf.size());
    return true;
}

// Diagnostics for a refused picture: the NAL units in order, and for each slice its first_mb_in_slice. A second slice
// with first_mb 0 in one picture means two pictures were cut into one. Emulation prevention bytes are not removed; the
// first bits of a slice header are not affected by them in practice.
static std::string describe_nals(const std::vector<uint8_t> &b) {
    std::vector<size_t> starts;
    for (size_t i = 0; i + 3 <= b.size(); ++i)
        if (b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1) {
            starts.push_back(i + 3);
            i += 2;
        }
    std::string out;
    for (size_t k = 0; k < starts.size() && k < 32; ++k) {
        const size_t p = starts[k];
        const size_t end = k + 1 < starts.size() ? starts[k + 1] - 3 : b.size();
        const int type = b[p] & 0x1f;
        char item[80];
        if (type == 1 || type == 5) {
            size_t bit = (p + 1) * 8;
            auto get = [&]() -> unsigned long long {
                const size_t byte = bit >> 3;
                const unsigned long long v = byte < end ? (b[byte] >> (7 - (bit & 7))) & 1u : 0u;
                ++bit;
                return v;
            };
            int zeros = 0;
            while (zeros < 32 && get() == 0) ++zeros;
            unsigned long long first = (1ULL << zeros) - 1;
            for (int j = 0; j < zeros; ++j) first += get() << (zeros - 1 - j);
            std::snprintf(item, sizeof item, "%s%d(first_mb %llu, %zu B)", k ? " " : "", type, first, end - p);
        } else {
            std::snprintf(item, sizeof item, "%s%d(%zu B)", k ? " " : "", type, end - p);
        }
        out += item;
    }
    return out;
}

// Settings variants for the GPU session, tried in order while the runtime refuses the first picture:
// bit 0: AsyncDepth 4 (the sample's default) instead of 1; bit 1: a frame rate of 25/1 instead of the stream's.
const int kVariants = 4;

int H264Decoder::decode(const uint8_t *data, size_t n, FrameFn fn, void *user) {
    if (!session_ || failed_ || n == 0) return 0;
    int frames = decode_once(data, n, fn, user);
    while (kGpu && refused_last_ && !any_frame_ && variant_ + 1 < kVariants) {
        ++variant_;
        std::fprintf(stderr, "decoder: first picture refused, rebuilding the session with settings variant %d\n",
                     variant_);
        reopen();
        if (failed_) return 0;
        frames = decode_once(data, n, fn, user);
    }
    return frames;
}

void H264Decoder::reopen() {
    if (session_) {
        if (inited_) g_entry.dec_close(sess(session_));
        g_entry.close(sess(session_));
    }
    session_ = nullptr;
    inited_ = false;
    errors_ = 0;                  // the refusal log is per settings variant
    if (kGpu) delete static_cast<VaAllocator *>(pool_);
    pool_ = nullptr;
    std::string err;
    if (!open(&err)) {
        std::fprintf(stderr, "decoder: %s\n", err.c_str());
        failed_ = true;
    }
}

int H264Decoder::decode_once(const uint8_t *data, size_t n, FrameFn fn, void *user) {
    refused_last_ = false;
    if (!session_ || failed_ || n == 0) return 0;
    const size_t n_in = n;
    buf_.assign(data, data + n);
    if (is_intra_picture(buf_)) buf_ = add_recovery_point(buf_);
    n = buf_.size();
    mfxBitstream bs;
    std::memset(&bs, 0, sizeof bs);
    bs.Data = buf_.data();
    bs.DataLength = (mfxU32)n;
    bs.MaxLength = (mfxU32)n;
    bs.TimeStamp = (mfxU64)MFX_TIMESTAMP_UNKNOWN;
    bs.DataFlag = MFX_BITSTREAM_COMPLETE_FRAME;   // the picture is a whole access unit (the sample sets it too)

    if (!inited_) {
        std::string err;
        if (!init_decoder(&bs, &err)) {
            // no SPS in this picture: the next one may carry it; a refused SPS is not retried every picture
            if (err != "no SPS yet") {
                std::fprintf(stderr, "decoder: %s\n", err.c_str());
                failed_ = true;
            }
            return 0;
        }
    }

    std::vector<mfxFrameSurface1> &surf = kGpu ? static_cast<VaAllocator *>(pool_)->surf
                                               : static_cast<SysPool *>(pool_)->surf;
    int frames = 0;
    mfxBitstream *in = &bs;
    for (int guard = 0; guard < 256; ++guard) {   // the guard ends a runtime that never reports 'more data'
        // a work surface the runtime is not holding (Data.Locked == 0), as the Intel sample decode pipeline picks them
        mfxFrameSurface1 *work = nullptr;
        for (mfxFrameSurface1 &f : surf)
            if (f.Data.Locked == 0) {
                work = &f;
                break;
            }
        if (!work) {
            if (++errors_ <= 3) {
                size_t busy = 0;
                for (const mfxFrameSurface1 &f : surf) busy += f.Data.Locked != 0;
                std::fprintf(stderr, "decoder: no free frame, %zu of %zu held by the runtime\n", busy, surf.size());
            }
            break;
        }
        mfxFrameSurface1 *out = nullptr;
        mfxSyncPoint sp = nullptr;
        mfxStatus sts = g_entry.dec_frame(sess(session_), in, work, &out, &sp);
        if (sts == MFX_WRN_DEVICE_BUSY) {   // the GPU is busy: try again shortly
            usleep(1000);
            continue;
        }
        if (sts == MFX_ERR_MORE_DATA) {
            if (!in) break;   // nothing more to give: this picture is done
            in = nullptr;     // all input taken: drain what the runtime still holds
            continue;
        }
        if (sts < 0) {        // a picture the runtime refuses: skipped, the next picture decodes on
            if (++errors_ <= 3) {
                std::fprintf(stderr, "decoder: picture refused, status %d (bytes %zu, work %zux%zu crop %dx%d type 0x%x, "
                             "MemId %p, locked %u)\n", (int)sts, n, (size_t)work->Info.Width,
                             (size_t)work->Info.Height, (int)work->Info.CropW, (int)work->Info.CropH,
                             (unsigned)work->Data.MemType, work->Data.MemId, (unsigned)work->Data.Locked);
                std::fprintf(stderr, "decoder: refused picture NALs: %s\n", describe_nals(buf_).c_str());
            }
            static bool dumped = false;   // the first refused picture as the camera sent it, for an offline check
            if (!dumped) {
                dumped = true;
                if (FILE *f = std::fopen("/tmp/lcs_refused0.h264", "wb")) {
                    std::fwrite(data, 1, n_in, f);
                    std::fclose(f);
                }
            }
            refused_last_ = true;
            break;
        }
        if (sp && g_entry.sync(sess(session_), sp, 1000) == MFX_ERR_NONE && out) {
            bool locked = false;
            if (!out->Data.Y || !out->Data.UV) {   // the GPU frame: map it for the CPU
                if (kGpu && va_lock(pool_, out->Data.MemId, &out->Data) == MFX_ERR_NONE) locked = true;
            }
            if (!out->Data.Y || !out->Data.UV) {
                if (++errors_ <= 3) std::fprintf(stderr, "decoder: frame has no system memory pointers\n");
                continue;
            }
            DecodedFrame d;
            d.y = out->Data.Y;
            d.linesize = out->Data.Pitch;
            d.uv = out->Data.UV;
            d.uv_linesize = out->Data.Pitch;
            d.width = out->Info.CropW;
            d.height = out->Info.CropH;
            if (d.width > 0 && d.height > 0) {
                fn(user, d);
                ++frames;
                any_frame_ = true;
            }
            if (locked) va_unlock(pool_, out->Data.MemId, &out->Data);
        }
    }
    return frames;
}
