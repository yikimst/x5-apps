// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: the H.264 encoder (FFmpeg h264_vaapi, hardware VA-API), system-memory NV12 in, Annex-B out. One
// Encoder encodes one chunk: the first frame is an IDR, so the chunk starts a decodable sequence on its own.
#include "encoder.h"

#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <fcntl.h>
#include <string>
#include <unistd.h>
#include <vector>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/error.h>
#include <libavutil/frame.h>
#include <libavutil/hwcontext.h>
#include <libavutil/hwcontext_vaapi.h>
#include <libavutil/opt.h>
}

// libva-drm's entry point; va_drm.h is not in the header set (the car has libva-drm.so.1)
extern "C" void *vaGetDisplayDRM(int fd);

namespace {
const int kSlots = 4;   // NV12 buffers the caller can fill before a submit
const int kGop = 250;   // I-frame interval inside a chunk
// VA drivers in the car's /usr/lib/dri: i965 and iHD. "" leaves the choice to libva (it picks iHD first here).
const char *const kDrivers[] = {"i965", "iHD", ""};
}

static std::string av_err(int rc) {
    char b[AV_ERROR_MAX_STRING_SIZE];
    av_strerror(rc, b, sizeof b);
    return std::string(b);
}

// One-time diagnostics of what the driver accepts for H.264 encode (logged only, nothing is kept): the RT formats of
// the encode entrypoint, a config, and YUV420 surfaces at the sizes the scaler uses.
// The car's libva (16.7.4 i965 stack) takes vaCreateSurfaces as (dpy, width, height, format, num, surfaces): the order
// 0.1.110 showed (864x480 YUV420 with that order: status 0; with the 0.39 order: status 14). FFmpeg and our headers use
// the 0.39 order, so this file defines vaCreateSurfaces in the 0.39 order and calls the real function in the car's order.
// Linked into the executable, these definitions bind FFmpeg's references (no LD_PRELOAD).
namespace {
typedef VAStatus (*real_create_surfaces_t)(VADisplay, int, int, int, int, VASurfaceID *, VASurfaceAttrib *, unsigned int);
typedef VAStatus (*real_query_surface_attribs_t)(VADisplay, VAConfigID, VASurfaceAttrib *, unsigned int *);
real_create_surfaces_t real_create_surfaces = nullptr;
real_query_surface_attribs_t real_query_surface_attribs = nullptr;

void load_real_va() {
    static bool done = false;
    if (done) return;
    done = true;
    void *h = dlopen("libva.so.1", RTLD_NOW | RTLD_GLOBAL);
    if (!h) {
        fprintf(stderr, "rideani-aniscaler: va wrapper: dlopen libva.so.1 failed: %s\n", dlerror());
        return;
    }
    real_create_surfaces = (real_create_surfaces_t)dlsym(h, "vaCreateSurfaces");
    real_query_surface_attribs = (real_query_surface_attribs_t)dlsym(h, "vaQuerySurfaceAttributes");
    fprintf(stderr, "rideani-aniscaler: va wrapper: real vaCreateSurfaces %s, vaQuerySurfaceAttributes %s\n",
            real_create_surfaces ? "found" : "MISSING", real_query_surface_attribs ? "found" : "MISSING");
    // 0.1.113: which library the real symbol comes from (the 0.1.110 direct call worked; this wrapper's call did not)
    Dl_info info;
    if (real_create_surfaces && dladdr((void *)real_create_surfaces, &info))
        fprintf(stderr, "rideani-aniscaler: va wrapper: vaCreateSurfaces from %s (symbol %s)\n",
                info.dli_fname ? info.dli_fname : "?", info.dli_sname ? info.dli_sname : "?");
}
}  // namespace

extern "C" VAStatus vaCreateSurfaces(VADisplay dpy, unsigned int format, unsigned int width, unsigned int height,
                                      VASurfaceID *surfaces, unsigned int num_surfaces, VASurfaceAttrib *attrib_list,
                                      unsigned int num_attribs) {
    (void)attrib_list;   // not passed on: the surfaces are the RT format's default (NV12 for YUV420)
    (void)num_attribs;
    load_real_va();
    if (!real_create_surfaces) return VA_STATUS_ERROR_OPERATION_FAILED;
    // all eight arguments are passed (attribs NULL, 0): the 0.1.110 probe that worked passed them too; a six-argument call
    // left the last two to whatever the stack held, and the driver answered 14
    VAStatus st = real_create_surfaces(dpy, (int)width, (int)height, (int)format, (int)num_surfaces, surfaces, nullptr, 0);
    if (st != VA_STATUS_SUCCESS)
        fprintf(stderr, "rideani-aniscaler: va wrapper: vaCreateSurfaces %ux%u format 0x%x: status %d (%s)\n", width, height,
                format, (int)st, vaErrorStr(st));
    return st;
}

extern "C" VAStatus vaQuerySurfaceAttributes(VADisplay dpy, VAConfigID config, VASurfaceAttrib *attrib_list,
                                              unsigned int *num_attribs) {
    load_real_va();
    if (!real_query_surface_attribs) return VA_STATUS_ERROR_OPERATION_FAILED;
    VAStatus st = real_query_surface_attribs(dpy, config, attrib_list, num_attribs);
    if (st == VA_STATUS_SUCCESS || !attrib_list || !num_attribs || *num_attribs == 0) return st;
    // the fill call is UNIMPLEMENTED on this driver (status 20 in 0.1.108-0.1.110 logs): report NV12 as the pixel format
    for (unsigned int i = 0; i < *num_attribs; i++) {
        attrib_list[i].type = VASurfaceAttribNone;
        attrib_list[i].flags = 0;
    }
    attrib_list[0].type = VASurfaceAttribPixelFormat;
    attrib_list[0].flags = VA_SURFACE_ATTRIB_GETTABLE;
    attrib_list[0].value.type = VAGenericValueTypeInteger;
    attrib_list[0].value.value.i = VA_FOURCC_NV12;
    fprintf(stderr, "rideani-aniscaler: va wrapper: vaQuerySurfaceAttributes fill failed (status %d), NV12 reported\n", (int)st);
    return VA_STATUS_SUCCESS;
}

static void probe_surface(VADisplay va, const char *tag, unsigned rt, unsigned w, unsigned h, VASurfaceAttrib *attr, unsigned n) {
    VASurfaceID sid = VA_INVALID_SURFACE;
    VAStatus st = vaCreateSurfaces(va, rt, w, h, &sid, 1, attr, n);
    const char *rtn = rt == VA_RT_FORMAT_YUV420 ? "YUV420" : rt == VA_RT_FORMAT_RGB32 ? "RGB32" : "other";
    fprintf(stderr, "rideani-aniscaler: va probe%s: %s surface %ux%u, %s: status %d (%s)\n", tag, rtn, w, h,
            n ? "NV12 attrib" : "no attrib", (int)st, vaErrorStr(st));
    if (st == VA_STATUS_SUCCESS) vaDestroySurfaces(va, &sid, 1);
}

static void probe_va(VADisplay va, const char *tag) {
    static const VAProfile kProfiles[] = {VAProfileH264Baseline, VAProfileH264Main, VAProfileH264High};
    for (VAProfile p : kProfiles) {
        VAEntrypoint eps[16];
        int ne = 0;
        VAStatus st = vaQueryConfigEntrypoints(va, p, eps, &ne);
        if (st != VA_STATUS_SUCCESS) {
            fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d entrypoints: status %d (%s)\n", tag, (int)p,
                    (int)st, vaErrorStr(st));
            continue;
        }
        bool enc = false;
        for (int i = 0; i < ne && i < 16; i++)
            if (eps[i] == VAEntrypointEncSlice) enc = true;
        fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d: %d entrypoints, EncSlice %s\n", tag, (int)p, ne,
                enc ? "yes" : "no");
        if (!enc) continue;

        VAConfigAttrib ca;
        ca.type = VAConfigAttribRTFormat;
        ca.value = 0;
        st = vaGetConfigAttributes(va, p, VAEntrypointEncSlice, &ca, 1);
        fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d EncSlice RTFormat attribute: status %d (%s), mask 0x%x\n",
                tag, (int)p, (int)st, vaErrorStr(st), (unsigned)ca.value);

        // (a) no attributes, as the 0.1.107 probe did
        VAConfigID cfg = VA_INVALID_ID;
        st = vaCreateConfig(va, p, VAEntrypointEncSlice, nullptr, 0, &cfg);
        fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d EncSlice vaCreateConfig, no attributes: status %d (%s)\n",
                tag, (int)p, (int)st, vaErrorStr(st));
        if (st == VA_STATUS_SUCCESS) vaDestroyConfig(va, cfg);

        // (b) the attributes FFmpeg's h264_vaapi passes: RT format YUV420 and rate control CQP
        VAConfigAttrib att[2];
        att[0].type = VAConfigAttribRTFormat;
        att[0].value = VA_RT_FORMAT_YUV420;
        att[1].type = VAConfigAttribRateControl;
        att[1].value = VA_RC_CQP;
        cfg = VA_INVALID_ID;
        st = vaCreateConfig(va, p, VAEntrypointEncSlice, att, 2, &cfg);
        fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d EncSlice vaCreateConfig, RTFormat YUV420 + CQP: status %d (%s)\n",
                tag, (int)p, (int)st, vaErrorStr(st));
        if (st != VA_STATUS_SUCCESS) continue;

        // the surface formats this config accepts (the NV12 fourcc is what FFmpeg uses for reconstructed frames)
        unsigned int ns = 0;
        st = vaQuerySurfaceAttributes(va, cfg, nullptr, &ns);
        fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d surface attributes: count status %d (%s), %u\n", tag,
                (int)p, (int)st, vaErrorStr(st), ns);
        if (st == VA_STATUS_SUCCESS && ns > 0) {
            std::vector<VASurfaceAttrib> sa(ns);
            st = vaQuerySurfaceAttributes(va, cfg, sa.data(), &ns);
            fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d surface attributes: status %d (%s)\n", tag, (int)p,
                    (int)st, vaErrorStr(st));
            for (unsigned int i = 0; i < ns; i++) {
                const unsigned int v = (unsigned int)sa[i].value.value.i;
                if (sa[i].type == VASurfaceAttribPixelFormat)
                    fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d attr %u: pixel format %c%c%c%c (0x%08x) flags 0x%x\n",
                            tag, (int)p, i, (char)(v & 0xff), (char)((v >> 8) & 0xff), (char)((v >> 16) & 0xff),
                            (char)((v >> 24) & 0xff), v, sa[i].flags);
                else
                    fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d attr %u: type %d flags 0x%x value 0x%08x\n",
                            tag, (int)p, i, (int)sa[i].type, sa[i].flags, v);
            }
        }
        // (c) a context on that config, at 16-aligned sizes (852 is not a multiple of 16); surfaces with it alive
        const unsigned csz[4][2] = {{848, 480}, {864, 480}, {640, 480}, {320, 240}};
        for (const auto &cs : csz) {
            VAContextID ctx = VA_INVALID_ID;
            st = vaCreateContext(va, cfg, cs[0], cs[1], VA_PROGRESSIVE, nullptr, 0, &ctx);
            fprintf(stderr, "rideani-aniscaler: va probe%s: profile %d vaCreateContext %ux%u: status %d (%s)\n", tag, (int)p,
                    cs[0], cs[1], (int)st, vaErrorStr(st));
            if (st == VA_STATUS_SUCCESS) {
                std::string tag2 = std::string(tag) + " with context";
                probe_surface(va, tag2.c_str(), VA_RT_FORMAT_YUV420, cs[0], cs[1], nullptr, 0);
                vaDestroyContext(va, ctx);
            }
        }
        vaDestroyConfig(va, cfg);
    }
    const unsigned sizes[4][2] = {{852, 480}, {864, 480}, {320, 240}, {1280, 720}};
    for (const auto &sz : sizes) probe_surface(va, tag, VA_RT_FORMAT_YUV420, sz[0], sz[1], nullptr, 0);
    // (d) another RT format, to tell "YUV420 refused" from "no surface can be made at all"
    probe_surface(va, tag, VA_RT_FORMAT_RGB32, 852, 480, nullptr, 0);
    probe_surface(va, tag, VA_RT_FORMAT_RGB32, 320, 240, nullptr, 0);
    VASurfaceAttrib nv12;
    nv12.type = VASurfaceAttribPixelFormat;
    nv12.flags = VA_SURFACE_ATTRIB_SETTABLE;
    nv12.value.type = VAGenericValueTypeInteger;
    nv12.value.value.i = VA_FOURCC_NV12;
    probe_surface(va, tag, VA_RT_FORMAT_YUV420, 852, 480, &nv12, 1);
}

// Diagnostics only, before the MSDK decoder starts: the same VA probe on a display of its own, so a failure here
// (without the decoder) and a failure in the encoder (with it) can be told apart. Nothing is kept.
void va_probe_standalone() {
    const char *node = "/dev/dri/renderD128";
    int fd = ::open(node, O_RDWR);
    if (fd < 0) {
        fprintf(stderr, "rideani-aniscaler: va probe standalone: open %s failed: errno %d (%s)\n", node, errno, strerror(errno));
        return;
    }
    setenv("LIBVA_DRIVER_NAME", "i965", 1);
    VADisplay va = vaGetDisplayDRM(fd);
    if (!va) {
        fprintf(stderr, "rideani-aniscaler: va probe standalone: vaGetDisplayDRM returned NULL\n");
        ::close(fd);
        return;
    }
    int vmaj = 0, vmin = 0;
    VAStatus vs = vaInitialize(va, &vmaj, &vmin);
    if (vs != VA_STATUS_SUCCESS) {
        fprintf(stderr, "rideani-aniscaler: va probe standalone: vaInitialize status %d (%s)\n", (int)vs, vaErrorStr(vs));
        ::close(fd);
        return;
    }
    fprintf(stderr, "rideani-aniscaler: va probe standalone: vaInitialize ok, VA-API %d.%d, vendor \"%s\"\n", vmaj, vmin,
            vaQueryVendorString(va));
    probe_va(va, " standalone");
    vaTerminate(va);
    ::close(fd);
}

struct Encoder::State {
    AVCodecContext *ctx = nullptr;
    AVBufferRef *dev = nullptr;
    AVBufferRef *frames = nullptr;
    AVFrame *sw[kSlots] = {};
    int fd = -1;
    int next = 0;      // slot the next acquire() hands out
    int slot = -1;     // slot acquire() handed out and submit() has not taken yet
    int64_t pts = 0;
    bool eof = false;
    const char *dev_node = "";
    uint64_t n_in = 0, n_out = 0, n_key = 0, n_bytes = 0;
    std::vector<uint8_t> pend;           // encoded bytes not yet handed to the caller
    std::vector<EncFrame> pend_frames;   // their frame records

    bool fail(std::string *err, const std::string &what, int rc) {
        return note(err, what + " failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")");
    }
    bool note(std::string *err, const std::string &m) {
        if (err) *err = m;
        fprintf(stderr, "rideani-aniscaler: encoder error: %s [frame in %llu, out %llu, device %s]\n", m.c_str(),
                (unsigned long long)n_in, (unsigned long long)n_out, dev_node);
        return false;
    }
    // one attempt at the VA display with one driver (driver "" = libva's default); on failure nothing stays open
    bool init_device(const char *driver, std::string *err) {
        const char *name = *driver ? driver : "(libva default)";
        if (*driver) setenv("LIBVA_DRIVER_NAME", driver, 1);
        else unsetenv("LIBVA_DRIVER_NAME");

        const char *nodes[] = {"/dev/dri/renderD128", "/dev/dri/card0"};
        fd = -1;
        for (const char *n : nodes) {
            fd = ::open(n, O_RDWR);
            if (fd >= 0) { dev_node = n; break; }
        }
        if (fd < 0) {
            *err = std::string("no DRM node (renderD128, card0): ") + strerror(errno);
            fprintf(stderr, "rideani-aniscaler: encoder: driver %s: %s\n", name, err->c_str());
            return false;
        }
        void *va = vaGetDisplayDRM(fd);
        if (!va) {
            *err = "vaGetDisplayDRM returned NULL (fd " + std::to_string(fd) + ")";
            fprintf(stderr, "rideani-aniscaler: encoder: driver %s: %s\n", name, err->c_str());
            ::close(fd);
            fd = -1;
            return false;
        }
        // libva's own status first: FFmpeg reports every vaInitialize failure as EIO, which hides the real VA status
        int vmaj = 0, vmin = 0;
        VAStatus vs = vaInitialize(va, &vmaj, &vmin);
        if (vs != VA_STATUS_SUCCESS) {
            *err = "vaInitialize status " + std::to_string((int)vs) + " (" + vaErrorStr(vs) + ")";
            fprintf(stderr, "rideani-aniscaler: encoder: driver %s on %s: %s\n", name, dev_node, err->c_str());
            ::close(fd);
            fd = -1;
            return false;
        }
        fprintf(stderr, "rideani-aniscaler: encoder: driver %s: vaInitialize ok on %s, VA-API %d.%d, vendor \"%s\"\n",
                name, dev_node, vmaj, vmin, vaQueryVendorString(va) ? vaQueryVendorString(va) : "(none)");
        probe_va(va, "");
        dev = av_hwdevice_ctx_alloc(AV_HWDEVICE_TYPE_VAAPI);
        if (!dev) {
            *err = "av_hwdevice_ctx_alloc (VA-API) returned NULL";
            ::close(fd);
            fd = -1;
            return false;
        }
        AVHWDeviceContext *dc = (AVHWDeviceContext *)dev->data;
        AVVAAPIDeviceContext *hc = (AVVAAPIDeviceContext *)dc->hwctx;
        hc->display = va;
        int rc = av_hwdevice_ctx_init(dev);
        if (rc < 0) {
            *err = "av_hwdevice_ctx_init (vaInitialize) failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")";
            fprintf(stderr, "rideani-aniscaler: encoder: driver %s on %s: %s\n", name, dev_node, err->c_str());
            av_buffer_unref(&dev);
            ::close(fd);
            fd = -1;
            return false;
        }
        const char *vendor = vaQueryVendorString(va);
        fprintf(stderr, "rideani-aniscaler: encoder: driver %s initialized on %s, vendor \"%s\"\n", name, dev_node,
                vendor ? vendor : "(none)");
        return true;
    }
    // takes every packet the encoder has ready (until EAGAIN or the end)
    bool drain(std::string *err) {
        AVPacket *pkt = av_packet_alloc();
        bool ok = true;
        for (;;) {
            int rc = avcodec_receive_packet(ctx, pkt);
            if (rc == AVERROR(EAGAIN)) break;
            if (rc == AVERROR_EOF) { eof = true; break; }
            if (rc < 0) { ok = fail(err, "avcodec_receive_packet", rc); break; }
            pend.insert(pend.end(), pkt->data, pkt->data + pkt->size);
            n_out++;
            n_bytes += (uint64_t)pkt->size;
            if (pkt->flags & AV_PKT_FLAG_KEY) n_key++;
            EncFrame ef;
            ef.size = (uint32_t)pkt->size;
            ef.key = (pkt->flags & AV_PKT_FLAG_KEY) ? 1 : 0;
            pend_frames.push_back(ef);
            av_packet_unref(pkt);
        }
        av_packet_free(&pkt);
        return ok;
    }
    void hand_over(std::vector<uint8_t> &out, std::vector<EncFrame> &frames) {
        out.insert(out.end(), pend.begin(), pend.end());
        pend.clear();
        frames.insert(frames.end(), pend_frames.begin(), pend_frames.end());
        pend_frames.clear();
    }
};

Encoder::Encoder() : s_(new State) {}

Encoder::~Encoder() { close(); }

bool Encoder::open(uint32_t w, uint32_t h, uint32_t kbps, std::string *err) {
    State &s = *s_;
    const uint32_t aw = (w + 15) & ~15u, ah = (h + 15) & ~15u;   // coded size: VA surfaces are 16-aligned
    if (s.ctx) return s.note(err, "encoder already open");
    fprintf(stderr, "rideani-aniscaler: encoder: opening h264_vaapi %ux%u, %s\n", w, h,
            kbps > 0 ? "CBR" : "CQP qp28");

    std::string tried;
    bool up = false;
    for (const char *d : kDrivers) {
        std::string e;
        if (s.init_device(d, &e)) { up = true; break; }
        tried += std::string("[") + (*d ? d : "libva default") + ": " + e + "] ";
    }
    if (!up) return s.note(err, "no VA driver initialized: " + tried);

    s.frames = av_hwframe_ctx_alloc(s.dev);
    if (!s.frames) return s.note(err, "av_hwframe_ctx_alloc returned NULL");
    AVHWFramesContext *fc = (AVHWFramesContext *)s.frames->data;
    fc->format = AV_PIX_FMT_VAAPI;
    fc->sw_format = AV_PIX_FMT_NV12;
    fc->width = (int)aw;
    fc->height = (int)ah;
    fc->initial_pool_size = 16;
    int rc = av_hwframe_ctx_init(s.frames);
    if (rc < 0) return s.fail(err, "av_hwframe_ctx_init", rc);

    for (int i = 0; i < kSlots; i++) {
        s.sw[i] = av_frame_alloc();
        if (!s.sw[i]) return s.note(err, "av_frame_alloc returned NULL");
        s.sw[i]->format = AV_PIX_FMT_NV12;
        s.sw[i]->width = (int)aw;
        s.sw[i]->height = (int)ah;
        rc = av_frame_get_buffer(s.sw[i], 64);
        if (rc < 0) return s.fail(err, "av_frame_get_buffer", rc);
    }

    const AVCodec *codec = avcodec_find_encoder_by_name("h264_vaapi");
    if (!codec) return s.note(err, "FFmpeg has no h264_vaapi encoder (ffmpeg-root built without it?)");
    s.ctx = avcodec_alloc_context3(codec);
    if (!s.ctx) return s.note(err, "avcodec_alloc_context3 returned NULL");
    s.ctx->width = (int)w;
    s.ctx->height = (int)h;
    s.ctx->time_base = {1, 30};
    s.ctx->framerate = {30, 1};
    s.ctx->pix_fmt = AV_PIX_FMT_VAAPI;
    s.ctx->gop_size = kGop;
    s.ctx->max_b_frames = 0;
    s.ctx->hw_device_ctx = av_buffer_ref(s.dev);
    s.ctx->hw_frames_ctx = av_buffer_ref(s.frames);
    if (kbps > 0) {
        s.ctx->bit_rate = (int64_t)kbps * 1000;
        s.ctx->rc_max_rate = s.ctx->bit_rate;
        av_opt_set(s.ctx->priv_data, "rc_mode", "CBR", 0);
    } else {
        av_opt_set(s.ctx->priv_data, "rc_mode", "CQP", 0);
        av_opt_set_int(s.ctx->priv_data, "qp", 28, 0);
    }
    rc = avcodec_open2(s.ctx, codec, nullptr);
    if (rc < 0) return s.fail(err, "avcodec_open2 (h264_vaapi)", rc);
    fprintf(stderr, "rideani-aniscaler: encoder: h264_vaapi opened, gop %d\n", kGop);
    return true;
}

bool Encoder::acquire(uint8_t **y, uint8_t **uv, uint32_t *pitch, std::vector<uint8_t> &out,
                      std::vector<EncFrame> &frames, std::string *err) {
    State &s = *s_;
    if (!s.ctx) { if (err) *err = "encoder not open"; return false; }
    if (s.slot >= 0) { if (err) *err = "acquire before submit"; return false; }
    int k = s.next;
    s.next = (s.next + 1) % kSlots;
    AVFrame *f = s.sw[k];
    int rc = av_frame_make_writable(f);
    if (rc < 0) return s.fail(err, "av_frame_make_writable", rc);
    *y = f->data[0];
    *uv = f->data[1];
    *pitch = (uint32_t)f->linesize[0];
    s.slot = k;
    s.hand_over(out, frames);
    return true;
}

bool Encoder::submit(std::string *err) {
    State &s = *s_;
    if (s.slot < 0) { if (err) *err = "submit without acquire"; return false; }
    AVFrame *sw = s.sw[s.slot];
    s.slot = -1;

    AVFrame *hw = av_frame_alloc();
    if (!hw) { if (err) *err = "av_frame_alloc returned NULL"; return false; }
    int rc = av_hwframe_get_buffer(s.frames, hw, 0);
    if (rc < 0) { av_frame_free(&hw); return s.fail(err, "av_hwframe_get_buffer", rc); }
    rc = av_hwframe_transfer_data(hw, sw, 0);
    if (rc < 0) { av_frame_free(&hw); return s.fail(err, "av_hwframe_transfer_data (NV12 -> VA surface)", rc); }
    hw->pts = s.pts++;
    s.n_in++;

    for (;;) {
        rc = avcodec_send_frame(s.ctx, hw);
        if (rc != AVERROR(EAGAIN)) break;
        if (!s.drain(err)) { av_frame_free(&hw); return false; }
    }
    av_frame_free(&hw);
    if (rc < 0) return s.fail(err, "avcodec_send_frame (frame " + std::to_string(s.n_in) + ")", rc);
    return s.drain(err);
}

bool Encoder::flush(std::vector<uint8_t> &out, std::vector<EncFrame> &frames, std::string *err) {
    State &s = *s_;
    if (!s.ctx) { if (err) *err = "encoder not open"; return false; }
    if (s.slot >= 0) { if (err) *err = "flush with an acquired frame"; return false; }
    if (!s.eof) {
        int rc = avcodec_send_frame(s.ctx, nullptr);
        if (rc < 0 && rc != AVERROR_EOF) return s.fail(err, "avcodec_send_frame (flush)", rc);
        if (!s.drain(err)) return false;
    }
    s.hand_over(out, frames);
    fprintf(stderr, "rideani-aniscaler: encoder: done, %llu frames in, %llu out (%llu IDR), %llu bytes\n",
            (unsigned long long)s.n_in, (unsigned long long)s.n_out, (unsigned long long)s.n_key,
            (unsigned long long)s.n_bytes);
    return true;
}

void Encoder::close() {
    State &s = *s_;
    if (s.ctx) avcodec_free_context(&s.ctx);
    for (int i = 0; i < kSlots; i++) av_frame_free(&s.sw[i]);
    if (s.frames) av_buffer_unref(&s.frames);
    if (s.dev) av_buffer_unref(&s.dev);
    if (s.fd >= 0) { ::close(s.fd); s.fd = -1; }
    s.pend.clear();
    s.pend_frames.clear();
}
