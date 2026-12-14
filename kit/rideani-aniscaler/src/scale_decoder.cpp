// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: decoder on FFmpeg (0.1.124): h264_qsv decodes to NV12 system memory, swscale scales when the size differs, then the h264_qsv encoder.
#include "scale_decoder.h"

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <string>
#include <unistd.h>
#include <utility>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavfilter/avfilter.h>
#include <libavfilter/buffersink.h>
#include <libavfilter/buffersrc.h>
#include <libavutil/common.h>   // FFALIGN (0.1.122)
#include <libswscale/swscale.h>   // 0.1.124: NV12 scaling when the decoder size differs from the output
#include <libavutil/error.h>
#include <libavutil/frame.h>
#include <libavutil/hwcontext.h>
#include <libavutil/log.h>
#include <libavutil/mem.h>
#include <libavutil/hwcontext_vaapi.h>
#include <libavutil/pixfmt.h>
#include <va/va.h>
}

// libva-drm (the car has libva-drm.so.1; va_drm.h is not in the header set)
extern "C" void *vaGetDisplayDRM(int fd);

namespace woc {

namespace {
std::string av_err(int rc) {
    char b[256];
    av_strerror(rc, b, sizeof b);
    return std::string(b);
}

// 0.1.124: system-memory pipeline (confirmed by logs 0.1.119/0.1.120: decoder output NV12 and the encoder opened with
// system-memory input). The QSV video-memory frame pool cannot be created on the car's iHD 16.7.4 (VA status 14), so the
// decoder is asked for NV12 directly. libmfx still does the H.264 decode; only the output memory is system memory.
static enum AVPixelFormat qsv_get_format(AVCodecContext *c, const enum AVPixelFormat *fmts) {
    (void)c;
    for (const enum AVPixelFormat *p = fmts; *p != AV_PIX_FMT_NONE; ++p)
        if (*p == AV_PIX_FMT_NV12) return AV_PIX_FMT_NV12;
    fprintf(stderr, "rideani-aniscaler: decoder: get_format: NV12 not offered\n");
    return AV_PIX_FMT_NONE;
}
}  // namespace

struct Decoder::State {
    AVBufferRef *dev = nullptr;
    int fd = -1;   // the render node the VA display is on
    AVCodecContext *dc = nullptr;
    AVFrame *dec_frame = nullptr, *sys = nullptr;
    uint32_t out_w = 0, out_h = 0;

    SwsContext *sws = nullptr;
    int sws_in_w = 0, sws_in_h = 0;
    void free_graph() {
        if (sws) sws_freeContext(sws);
        sws = nullptr;
        sws_in_w = sws_in_h = 0;
    }
    void free_all() {
        free_graph();
        if (dc) avcodec_free_context(&dc);
        av_frame_free(&dec_frame);
        av_frame_free(&sys);
        if (dev) av_buffer_unref(&dev);
        if (fd >= 0) { ::close(fd); fd = -1; }
    }
};

Decoder::Decoder() : s_(new State) {}

Decoder::~Decoder() { shutdown(); }

bool Decoder::init(uint32_t out_w, uint32_t out_h, std::string *err) {
    State &s = *s_;
    s.free_all();
    s.out_w = out_w;
    s.out_h = out_h;
    if (out_w == 0 || out_h == 0 || (out_w & 1) || (out_h & 1)) {
        if (err) *err = "output size must be even and non-zero";
        return false;
    }
    // 0.1.118: the VA display made here (vaGetDisplayDRM + vaInitialize, the path that worked on the car in 0.1.107), put into
    // FFmpeg's VA-API device; the QSV device is derived from it. FFmpeg's own render-node open failed on the car (0.1.117).
    av_log_set_level(AV_LOG_DEBUG);
    s.fd = ::open("/dev/dri/renderD128", O_RDWR);
    if (s.fd < 0) {
        if (err) *err = std::string("open /dev/dri/renderD128 failed: errno ") + std::to_string(errno) + " (" + strerror(errno) + ")";
        s.free_all();
        return false;
    }
    VADisplay va = vaGetDisplayDRM(s.fd);
    if (!va) {
        if (err) *err = "vaGetDisplayDRM returned NULL";
        s.free_all();
        return false;
    }
    int vmaj = 0, vmin = 0;
    VAStatus vs = vaInitialize(va, &vmaj, &vmin);
    if (vs != VA_STATUS_SUCCESS) {
        if (err) *err = "vaInitialize status " + std::to_string((int)vs) + " (" + vaErrorStr(vs) + ")";
        s.free_all();
        return false;
    }
    fprintf(stderr, "rideani-aniscaler: decoder: vaInitialize ok, VA-API %d.%d, vendor \"%s\"\n", vmaj, vmin,
            vaQueryVendorString(va) ? vaQueryVendorString(va) : "(none)");
    AVBufferRef *vdev = av_hwdevice_ctx_alloc(AV_HWDEVICE_TYPE_VAAPI);
    if (!vdev) {
        if (err) *err = "av_hwdevice_ctx_alloc (VA-API) returned NULL";
        s.free_all();
        return false;
    }
    AVVAAPIDeviceContext *hc = (AVVAAPIDeviceContext *)((AVHWDeviceContext *)vdev->data)->hwctx;
    hc->display = va;
    // 0.1.123: the car's iHD (16.7.4) rejects the surface attributes FFmpeg adds (VA status 14, "RT format not supported",
    // 0.1.122 log ZCMCEPPA). With SURFACE_ATTRIBUTES set FFmpeg creates the surfaces without attributes, the same call that
    // returned status 0 on the car in 0.1.110. USER_SET keeps this value from being overwritten by the driver-name quirk table.
    hc->driver_quirks = AV_VAAPI_DRIVER_QUIRK_USER_SET | AV_VAAPI_DRIVER_QUIRK_SURFACE_ATTRIBUTES;
    int rc = av_hwdevice_ctx_init(vdev);
    if (rc < 0) {
        if (err) *err = "av_hwdevice_ctx_init (VA-API) failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")";
        av_buffer_unref(&vdev);
        s.free_all();
        return false;
    }
    // 0.1.119 diagnostics: -12 (ENOMEM) from the derive call. Log each step so the failing one is visible.
    {
        AVBufferRef *probe = av_hwdevice_ctx_alloc(AV_HWDEVICE_TYPE_QSV);
        fprintf(stderr, "rideani-aniscaler: decoder: diag: av_hwdevice_ctx_alloc(QSV) %s\n", probe ? "ok" : "returned NULL");
        if (probe) {
            av_buffer_unref(&probe);
        }
        AVBufferRef *ref2 = av_buffer_ref(vdev);
        fprintf(stderr, "rideani-aniscaler: decoder: diag: av_buffer_ref(VA-API device) %s\n", ref2 ? "ok" : "returned NULL");
        if (ref2) {
            av_buffer_unref(&ref2);
        }
        fprintf(stderr, "rideani-aniscaler: decoder: diag: calling av_hwdevice_ctx_create_derived(QSV from VA-API)\n");
    }
    rc = av_hwdevice_ctx_create_derived(&s.dev, AV_HWDEVICE_TYPE_QSV, vdev, 0);
    fprintf(stderr, "rideani-aniscaler: decoder: diag: av_hwdevice_ctx_create_derived returned rc %d (%s)\n", rc, rc < 0 ? av_err(rc).c_str() : "ok");
    av_buffer_unref(&vdev);   // the derived context keeps its own reference
    if (rc < 0) {
        if (err) *err = "av_hwdevice_ctx_create_derived (QSV from VA-API) failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")";
        s.free_all();
        return false;
    }
    const AVCodec *codec = avcodec_find_decoder_by_name("h264_qsv");
    if (!codec) {
        if (err) *err = "FFmpeg has no h264_qsv decoder (ffmpeg-root built without libmfx?)";
        s.free_all();
        return false;
    }
    s.dc = avcodec_alloc_context3(codec);
    if (!s.dc) {
        if (err) *err = "avcodec_alloc_context3 returned NULL";
        s.free_all();
        return false;
    }
    s.dc->hw_device_ctx = av_buffer_ref(s.dev);
    // 0.1.120: without a get_format the decoder picked NV12 system memory (0.1.119 log: "Format nv12 chosen by get_format()"),
    // 0.1.124: the decoder now returns NV12 system memory; see qsv_get_format.
    s.dc->get_format = &qsv_get_format;
    s.dc->pkt_timebase = AVRational{1, 1000};
    rc = avcodec_open2(s.dc, codec, nullptr);
    if (rc < 0) {
        if (err) *err = "avcodec_open2 (h264_qsv decoder) failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")";
        s.free_all();
        return false;
    }
    s.dec_frame = av_frame_alloc();
    s.sys = av_frame_alloc();
    if (!s.dec_frame || !s.sys) {
        if (err) *err = "av_frame_alloc returned NULL";
        s.free_all();
        return false;
    }
    fprintf(stderr, "rideani-aniscaler: decoder: h264_qsv, NV12 system memory, output %ux%u\n", out_w, out_h);
    return true;
}

bool Decoder::feed(const uint8_t *data, size_t len, const FrameSink &cb, std::string *err, bool /*end_of_au*/,
                   bool /*picture*/, int64_t pts_ms) {
    State &s = *s_;
    if (!s.dc) {
        if (err) *err = "decoder not initialised";
        return false;
    }
    AVPacket *pkt = av_packet_alloc();
    if (!pkt) {
        if (err) *err = "av_packet_alloc returned NULL";
        return false;
    }
    int rc = av_new_packet(pkt, (int)len);
    if (rc < 0) {
        av_packet_free(&pkt);
        if (err) *err = "av_new_packet " + av_err(rc);
        return false;
    }
    memcpy(pkt->data, data, len);
    pkt->pts = pts_ms;
    for (;;) {
        rc = avcodec_send_packet(s.dc, pkt);
        if (rc != AVERROR(EAGAIN)) break;
        if (!drain(cb, err)) {
            av_packet_free(&pkt);
            return false;
        }
    }
    av_packet_free(&pkt);
    if (rc < 0) {
        if (err) *err = "avcodec_send_packet " + std::to_string(rc) + " (" + av_err(rc) + ")";
        return false;
    }
    return drain(cb, err);
}

bool Decoder::drain(const FrameSink &cb, std::string *err) {
    State &s = *s_;
    for (;;) {
        int rc = avcodec_receive_frame(s.dc, s.dec_frame);
        if (rc == AVERROR(EAGAIN) || rc == AVERROR_EOF) return true;
        if (rc < 0) {
            if (err) *err = "avcodec_receive_frame " + std::to_string(rc) + " (" + av_err(rc) + ")";
            return false;
        }
        bool ok = emit(cb, err);
        av_frame_unref(s.dec_frame);
        if (!ok) return false;
    }
}

bool Decoder::emit(const FrameSink &cb, std::string *err) {
    State &s = *s_;
    if (!buffers_) {
        if (err) *err = "set_buffers was not called";
        return false;
    }
    AVFrame *f = s.dec_frame;
    if (f->format != AV_PIX_FMT_NV12) {
        if (err) *err = "decoded frame format " + std::to_string(f->format) + " is not NV12 system memory";
        return false;
    }
    const AVFrame *src = f;
    if (f->width != (int)s.out_w || f->height != (int)s.out_h) {
        if (!s.sws || s.sws_in_w != f->width || s.sws_in_h != f->height) {
            if (s.sws) sws_freeContext(s.sws);
            s.sws = sws_getContext(f->width, f->height, AV_PIX_FMT_NV12, (int)s.out_w, (int)s.out_h, AV_PIX_FMT_NV12,
                                   SWS_BILINEAR, nullptr, nullptr, nullptr);
            if (!s.sws) {
                if (err) *err = "sws_getContext (NV12 scale) returned NULL";
                return false;
            }
            s.sws_in_w = f->width;
            s.sws_in_h = f->height;
            fprintf(stderr, "rideani-aniscaler: decoder: swscale NV12 %dx%d -> %ux%u\n", f->width, f->height, s.out_w, s.out_h);
        }
        if (!s.sys->data[0]) {
            s.sys->format = AV_PIX_FMT_NV12;
            s.sys->width = (int)s.out_w;
            s.sys->height = (int)s.out_h;
            int rc = av_frame_get_buffer(s.sys, 32);
            if (rc < 0) {
                if (err) *err = "av_frame_get_buffer (NV12 out) failed: rc " + std::to_string(rc);
                return false;
            }
        }
        int rows = sws_scale(s.sws, f->data, f->linesize, 0, f->height, s.sys->data, s.sys->linesize);
        if (rows <= 0) {
            if (err) *err = "sws_scale returned " + std::to_string(rows);
            return false;
        }
        src = s.sys;
    }
    uint8_t *y = nullptr, *uv = nullptr;
    uint32_t pitch = 0;
    if (!buffers_(&y, &uv, &pitch)) {
        if (err) *err = "no encoder buffer for the frame";
        return false;
    }
    const uint32_t w = s.out_w, h = s.out_h;
    for (uint32_t r = 0; r < h; r++)
        memcpy(y + (size_t)r * pitch, src->data[0] + (size_t)r * (size_t)src->linesize[0], w);
    for (uint32_t r = 0; r < h / 2; r++)
        memcpy(uv + (size_t)r * pitch, src->data[1] + (size_t)r * (size_t)src->linesize[1], w);
    VideoFrame vf;
    vf.w = w;
    vf.h = h;
    vf.corrupted = 0;
    vf.pts_ms = f->pts;
    vf.y = y;
    vf.uv = uv;
    vf.pitch = pitch;
    cb(vf);
    return true;
}
void Decoder::flush(const FrameSink &cb) {
    State &s = *s_;
    if (!s.dc) return;
    std::string err;
    int rc = avcodec_send_packet(s.dc, nullptr);
    if (rc < 0 && rc != AVERROR_EOF) fprintf(stderr, "rideani-aniscaler: decoder flush: send_packet rc %d\n", rc);
    if (!drain(cb, &err)) fprintf(stderr, "rideani-aniscaler: decoder flush: %s\n", err.c_str());
    avcodec_flush_buffers(s.dc);
    s.free_graph();
}

void Decoder::shutdown() { s_->free_all(); }

void Decoder::set_buffers(BufferFn fn) { buffers_ = std::move(fn); }

AVBufferRef *Decoder::device() const { return s_->dev; }

}  // namespace woc
