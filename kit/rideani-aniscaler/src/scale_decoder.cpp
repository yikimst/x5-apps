// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: decoder on FFmpeg (0.1.115): h264_qsv -> vpp_qsv (scale to out_w x out_h, NV12) -> system NV12 copy.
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

// 0.1.121: the decoder only makes video-memory (QSV) frames when avctx->hw_frames_ctx is set (qsvdec.c picks
// MFX_IOPATTERN_OUT_SYSTEM_MEMORY otherwise). 0.1.120 chose AV_PIX_FMT_QSV but no frames context existed, so the
// decoder output system memory. Create the frames context here, from the device, as FFmpeg documents.
static enum AVPixelFormat qsv_get_format(AVCodecContext *c, const enum AVPixelFormat *fmts) {
    bool offered = false;
    for (const enum AVPixelFormat *p = fmts; *p != AV_PIX_FMT_NONE; ++p)
        if (*p == AV_PIX_FMT_QSV) offered = true;
    if (!offered) {
        fprintf(stderr, "rideani-aniscaler: decoder: get_format: QSV not offered\n");
        return AV_PIX_FMT_NONE;
    }
    if (!c->hw_frames_ctx) {
        // 0.1.122: h264_qsv has no hwaccel frame_params, so avcodec_get_hw_frames_parameters returns ENOENT (0.1.121 car log).
        // Build the QSV frames context by hand, the way FFmpeg's QSV code expects: format QSV, sw NV12, aligned size, fixed pool.
        int w = c->coded_width ? c->coded_width : c->width;
        int h = c->coded_height ? c->coded_height : c->height;
        if (w <= 0 || h <= 0) {
            fprintf(stderr, "rideani-aniscaler: decoder: get_format: frame size unknown (%dx%d)\n", w, h);
            return AV_PIX_FMT_NONE;
        }
        AVBufferRef *frames = av_hwframe_ctx_alloc(c->hw_device_ctx);
        if (!frames) {
            fprintf(stderr, "rideani-aniscaler: decoder: get_format: av_hwframe_ctx_alloc returned NULL\n");
            return AV_PIX_FMT_NONE;
        }
        AVHWFramesContext *fc = (AVHWFramesContext *)frames->data;
        fc->format = AV_PIX_FMT_QSV;
        fc->sw_format = AV_PIX_FMT_NV12;
        fc->width = FFALIGN(w, 16);
        fc->height = FFALIGN(h, 16);
        fc->initial_pool_size = 32;
        int rc = av_hwframe_ctx_init(frames);
        if (rc < 0) {
            fprintf(stderr, "rideani-aniscaler: decoder: get_format: av_hwframe_ctx_init failed: rc %d (%s)\n", rc, av_err(rc).c_str());
            av_buffer_unref(&frames);
            return AV_PIX_FMT_NONE;
        }
        c->hw_frames_ctx = frames;
        fprintf(stderr, "rideani-aniscaler: decoder: get_format: QSV frames context ready (pool %d)\n",
                ((AVHWFramesContext *)frames->data)->initial_pool_size);
    }
    return AV_PIX_FMT_QSV;
}
}  // namespace

struct Decoder::State {
    AVBufferRef *dev = nullptr;
    int fd = -1;   // the render node the VA display is on
    AVCodecContext *dc = nullptr;
    AVFilterGraph *graph = nullptr;
    AVFilterContext *src = nullptr, *sink = nullptr;
    AVFrame *dec_frame = nullptr, *vpp_frame = nullptr, *sys = nullptr;
    uint32_t out_w = 0, out_h = 0;
    bool graph_ready = false;

    void free_graph() {
        if (graph) avfilter_graph_free(&graph);
        src = sink = nullptr;
        graph_ready = false;
    }
    void free_all() {
        free_graph();
        if (dc) avcodec_free_context(&dc);
        av_frame_free(&dec_frame);
        av_frame_free(&vpp_frame);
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
    // so vpp_qsv had no QSV frames. Pick AV_PIX_FMT_QSV when the decoder offers it.
    s.dc->get_format = &qsv_get_format;
    s.dc->pkt_timebase = AVRational{1, 1000};
    rc = avcodec_open2(s.dc, codec, nullptr);
    if (rc < 0) {
        if (err) *err = "avcodec_open2 (h264_qsv decoder) failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")";
        s.free_all();
        return false;
    }
    s.dec_frame = av_frame_alloc();
    s.vpp_frame = av_frame_alloc();
    s.sys = av_frame_alloc();
    if (!s.dec_frame || !s.vpp_frame || !s.sys) {
        if (err) *err = "av_frame_alloc returned NULL";
        s.free_all();
        return false;
    }
    fprintf(stderr, "rideani-aniscaler: decoder: h264_qsv + vpp_qsv to %ux%u NV12 (MSDK via FFmpeg)\n", out_w, out_h);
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
        if (!s.graph_ready && !build_graph(err)) {
            av_frame_unref(s.dec_frame);
            return false;
        }
        bool ok = frame_in(cb, err);
        av_frame_unref(s.dec_frame);
        if (!ok) return false;
    }
}

bool Decoder::build_graph(std::string *err) {
    State &s = *s_;
    AVFrame *f = s.dec_frame;
    if (!f->hw_frames_ctx) {
        if (err) *err = "decoded frame has no hardware frames context";
        return false;
    }
    const AVFilter *bsrc = avfilter_get_by_name("buffer");
    const AVFilter *bsink = avfilter_get_by_name("buffersink");
    const AVFilter *vpp = avfilter_get_by_name("vpp_qsv");
    if (!bsrc || !bsink || !vpp) {
        if (err) *err = "FFmpeg has no buffer, buffersink or vpp_qsv filter (ffmpeg-root built without them?)";
        return false;
    }
    s.graph = avfilter_graph_alloc();
    if (!s.graph) {
        if (err) *err = "avfilter_graph_alloc returned NULL";
        return false;
    }
    s.src = avfilter_graph_alloc_filter(s.graph, bsrc, "in");
    AVBufferSrcParameters *par = av_buffersrc_parameters_alloc();
    if (!s.src || !par) {
        if (err) *err = "buffersrc allocation failed";
        s.free_graph();
        return false;
    }
    par->format = AV_PIX_FMT_QSV;
    par->width = f->width;
    par->height = f->height;
    par->time_base = AVRational{1, 1000};
    par->hw_frames_ctx = av_buffer_ref(f->hw_frames_ctx);
    int rc = av_buffersrc_parameters_set(s.src, par);
    av_freep(&par);
    if (rc < 0 || avfilter_init_str(s.src, nullptr) < 0) {
        if (err) *err = "buffersrc init failed";
        s.free_graph();
        return false;
    }
    char args[64];
    snprintf(args, sizeof args, "w=%u:h=%u:format=nv12", s.out_w, s.out_h);
    AVFilterContext *vctx = avfilter_graph_alloc_filter(s.graph, vpp, "vpp");
    if (!vctx || avfilter_init_str(vctx, args) < 0) {
        if (err) *err = std::string("vpp_qsv init failed (") + args + ")";
        s.free_graph();
        return false;
    }
    s.sink = avfilter_graph_alloc_filter(s.graph, bsink, "out");
    if (!s.sink || avfilter_init_str(s.sink, nullptr) < 0) {
        if (err) *err = "buffersink init failed";
        s.free_graph();
        return false;
    }
    if (avfilter_link(s.src, 0, vctx, 0) < 0 || avfilter_link(vctx, 0, s.sink, 0) < 0) {
        if (err) *err = "avfilter_link failed";
        s.free_graph();
        return false;
    }
    rc = avfilter_graph_config(s.graph, nullptr);
    if (rc < 0) {
        if (err) *err = "avfilter_graph_config (vpp_qsv) failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")";
        s.free_graph();
        return false;
    }
    av_frame_free(&s.sys);
    s.sys = av_frame_alloc();
    if (!s.sys) {
        if (err) *err = "av_frame_alloc returned NULL";
        s.free_graph();
        return false;
    }
    s.sys->format = AV_PIX_FMT_NV12;
    s.sys->width = (int)s.out_w;
    s.sys->height = (int)s.out_h;
    rc = av_frame_get_buffer(s.sys, 32);
    if (rc < 0) {
        if (err) *err = "av_frame_get_buffer (NV12 copy) failed: rc " + std::to_string(rc);
        s.free_graph();
        return false;
    }
    s.graph_ready = true;
    fprintf(stderr, "rideani-aniscaler: decoder: vpp_qsv graph ready (source %dx%d -> %ux%u)\n", f->width, f->height,
            s.out_w, s.out_h);
    return true;
}

bool Decoder::frame_in(const FrameSink &cb, std::string *err) {
    State &s = *s_;
    int rc = av_buffersrc_add_frame(s.src, s.dec_frame);
    if (rc < 0) {
        if (err) *err = "av_buffersrc_add_frame " + std::to_string(rc) + " (" + av_err(rc) + ")";
        return false;
    }
    return pull_out(cb, err);
}

bool Decoder::pull_out(const FrameSink &cb, std::string *err) {
    State &s = *s_;
    for (;;) {
        int rc = av_buffersink_get_frame(s.sink, s.vpp_frame);
        if (rc == AVERROR(EAGAIN) || rc == AVERROR_EOF) return true;
        if (rc < 0) {
            if (err) *err = "av_buffersink_get_frame " + std::to_string(rc) + " (" + av_err(rc) + ")";
            return false;
        }
        bool ok = emit(cb, err);
        av_frame_unref(s.vpp_frame);
        if (!ok) return false;
    }
}

bool Decoder::emit(const FrameSink &cb, std::string *err) {
    State &s = *s_;
    if (!buffers_) {
        if (err) *err = "set_buffers was not called";
        return false;
    }
    int rc = av_hwframe_transfer_data(s.sys, s.vpp_frame, 0);
    if (rc < 0) {
        if (err) *err = "av_hwframe_transfer_data (QSV -> NV12) " + std::to_string(rc) + " (" + av_err(rc) + ")";
        return false;
    }
    uint8_t *y = nullptr, *uv = nullptr;
    uint32_t pitch = 0;
    if (!buffers_(&y, &uv, &pitch)) {
        if (err) *err = "no encoder buffer for the frame";
        return false;
    }
    const uint32_t w = s.out_w, h = s.out_h;
    for (uint32_t r = 0; r < h; r++)
        memcpy(y + (size_t)r * pitch, s.sys->data[0] + (size_t)r * (size_t)s.sys->linesize[0], w);
    for (uint32_t r = 0; r < h / 2; r++)
        memcpy(uv + (size_t)r * pitch, s.sys->data[1] + (size_t)r * (size_t)s.sys->linesize[1], w);
    VideoFrame vf;
    vf.w = w;
    vf.h = h;
    vf.corrupted = 0;
    vf.pts_ms = s.vpp_frame->pts;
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
    if (s.graph_ready) {
        rc = av_buffersrc_add_frame(s.src, nullptr);
        if (rc < 0) fprintf(stderr, "rideani-aniscaler: decoder flush: buffersrc rc %d\n", rc);
        if (!pull_out(cb, &err)) fprintf(stderr, "rideani-aniscaler: decoder flush: %s\n", err.c_str());
    }
    avcodec_flush_buffers(s.dc);
    s.free_graph();
}

void Decoder::shutdown() { s_->free_all(); }

void Decoder::set_buffers(BufferFn fn) { buffers_ = std::move(fn); }

AVBufferRef *Decoder::device() const { return s_->dev; }

}  // namespace woc
