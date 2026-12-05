// SPDX-License-Identifier: GPL-3.0-or-later
#include "h264_decoder.h"

#include <dlfcn.h>
#include <unistd.h>

#include <cstdio>
#include <cstring>

#include <mfx/mfxvideo.h>
#include <mfx/mfxsession.h>

// The unit's Media SDK runtime is loaded by name, so the build needs only the headers (libmfx-dev) and no link to
// the dispatcher. The runtime's own entry points are used directly.
namespace {

typedef mfxStatus (*InitFn)(mfxIMPL, mfxVersion *, mfxSession *);
typedef mfxStatus (*CloseFn)(mfxSession);
typedef mfxStatus (*QueryImplFn)(mfxSession, mfxIMPL *);
typedef mfxStatus (*SyncFn)(mfxSession, mfxSyncPoint, mfxU32);
typedef mfxStatus (*DecHeaderFn)(mfxSession, mfxBitstream *, mfxVideoParam *);
typedef mfxStatus (*DecInitFn)(mfxSession, mfxVideoParam *);
typedef mfxStatus (*DecCloseFn)(mfxSession);
typedef mfxStatus (*DecFrameFn)(mfxSession, mfxBitstream *, mfxFrameSurface1 *, mfxFrameSurface1 **, mfxSyncPoint *);

struct Entry {
    InitFn init = nullptr;
    CloseFn close = nullptr;
    QueryImplFn query_impl = nullptr;
    SyncFn sync = nullptr;
    DecHeaderFn dec_header = nullptr;
    DecInitFn dec_init = nullptr;
    DecCloseFn dec_close = nullptr;
    DecFrameFn dec_frame = nullptr;
};

// Resolves every entry point from one library; false if any is missing.
bool resolve(void *lib, Entry &e) {
    e.init = reinterpret_cast<InitFn>(dlsym(lib, "MFXInit"));
    e.close = reinterpret_cast<CloseFn>(dlsym(lib, "MFXClose"));
    e.query_impl = reinterpret_cast<QueryImplFn>(dlsym(lib, "MFXQueryIMPL"));
    e.sync = reinterpret_cast<SyncFn>(dlsym(lib, "MFXVideoCORE_SyncOperation"));
    e.dec_header = reinterpret_cast<DecHeaderFn>(dlsym(lib, "MFXVideoDECODE_DecodeHeader"));
    e.dec_init = reinterpret_cast<DecInitFn>(dlsym(lib, "MFXVideoDECODE_Init"));
    e.dec_close = reinterpret_cast<DecCloseFn>(dlsym(lib, "MFXVideoDECODE_Close"));
    e.dec_frame = reinterpret_cast<DecFrameFn>(dlsym(lib, "MFXVideoDECODE_DecodeFrameAsync"));
    return e.init && e.close && e.sync && e.dec_header && e.dec_init && e.dec_close && e.dec_frame;
}

// The hardware runtime first (the unit's GPU); the dispatcher is a fallback only.
const char *const kRuntimes[] = {"libmfxhw64.so", "libmfxhw64.so.1", "libmfx.so.1"};

Entry g_entry;   // the resolved entry points, once

// the session handle is kept as void * in the header, so the runtime's header types stay in this file
inline mfxSession sess(void *p) { return static_cast<mfxSession>(p); }

}  // namespace

H264Decoder::~H264Decoder() {
    if (session_) {
        if (inited_) g_entry.dec_close(sess(session_));
        g_entry.close(sess(session_));
    }
}

bool H264Decoder::open(std::string *err) {
    if (session_) return true;
    std::string tried;
    for (const char *name : kRuntimes) {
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
    mfxStatus sts = g_entry.init(MFX_IMPL_HARDWARE_ANY, &ver, &s);
    if (sts != MFX_ERR_NONE || !s) {
        *err = "MFXInit failed: " + std::to_string((int)sts);
        return false;
    }
    session_ = s;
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
    par.IOPattern = MFX_IOPATTERN_OUT_SYSTEM_MEMORY;   // frames come back in system memory, not GPU memory
    par.AsyncDepth = 1;                                 // one picture in, its frame out: no reordering delay
    par.mfx.FrameInfo.FourCC = MFX_FOURCC_NV12;
    par.mfx.FrameInfo.ChromaFormat = MFX_CHROMAFORMAT_YUV420;
    sts = g_entry.dec_init(sess(session_), &par);
    if (sts != MFX_ERR_NONE) {
        *err = "MFXVideoDECODE_Init failed: " + std::to_string((int)sts);
        return false;
    }
    inited_ = true;
    std::fprintf(stderr, "decoder: H.264 ready, %dx%d (crop %dx%d), Media SDK hardware, NV12 in system memory\n",
                 (int)par.mfx.FrameInfo.Width, (int)par.mfx.FrameInfo.Height, (int)par.mfx.FrameInfo.CropW,
                 (int)par.mfx.FrameInfo.CropH);
    return true;
}

int H264Decoder::decode(const uint8_t *data, size_t n, FrameFn fn, void *user) {
    if (!session_ || failed_ || n == 0) return 0;
    buf_.assign(data, data + n);
    mfxBitstream bs;
    std::memset(&bs, 0, sizeof bs);
    bs.Data = buf_.data();
    bs.DataLength = (mfxU32)n;
    bs.MaxLength = (mfxU32)n;
    bs.TimeStamp = (mfxU64)MFX_TIMESTAMP_UNKNOWN;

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

    int frames = 0;
    mfxBitstream *in = &bs;
    for (int guard = 0; guard < 256; ++guard) {   // the guard ends a runtime that never reports 'more data'
        mfxFrameSurface1 *out = nullptr;
        mfxSyncPoint sp = nullptr;
        mfxStatus sts = g_entry.dec_frame(sess(session_), in, nullptr, &out, &sp);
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
            if (++errors_ <= 3) std::fprintf(stderr, "decoder: picture refused, status %d\n", (int)sts);
            break;
        }
        if (sp && g_entry.sync(sess(session_), sp, 1000) == MFX_ERR_NONE && out) {
            DecodedFrame d;
            d.y = out->Data.Y;
            d.linesize = out->Data.Pitch;
            d.uv = out->Data.UV;
            d.uv_linesize = out->Data.Pitch;
            d.width = out->Info.CropW;
            d.height = out->Info.CropH;
            if (d.y && d.uv && d.width > 0 && d.height > 0) {
                fn(user, d);
                ++frames;
            }
        }
    }
    return frames;
}
