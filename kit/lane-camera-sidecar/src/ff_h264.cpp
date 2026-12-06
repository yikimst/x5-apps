// SPDX-License-Identifier: GPL-3.0-or-later
#include "ff_h264.h"

#include <cstdio>
#include <cstring>

#include <dlfcn.h>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/error.h>
#include <libavutil/frame.h>
#include <libavutil/hwcontext.h>
#include <libavutil/pixfmt.h>
}
// libva's types, as the unit's libva 1.99 lays them out (the build image has no libva headers)
#include "../third_party/va/va_types.h"

namespace {

// The decoder offers its formats in order; the sidecar wants the VA-API surfaces, not a software copy.
enum AVPixelFormat pick_vaapi(AVCodecContext *, const enum AVPixelFormat *fmts) {
    for (const enum AVPixelFormat *p = fmts; *p != AV_PIX_FMT_NONE; ++p)
        if (*p == AV_PIX_FMT_VAAPI) return *p;
    return AV_PIX_FMT_NONE;
}

// The copy of a GPU frame to system memory is done here with libva, not with FFmpeg's transfer: the unit's libva 1.99
// refuses FFmpeg's mapping of the surfaces (VA_STATUS_ERROR_INVALID_CONTEXT). The same calls, on the same display.
struct VaFns {
    void *lib = nullptr;
    VAStatus (*sync)(VADisplay, VASurfaceID) = nullptr;
    VAStatus (*derive)(VADisplay, VASurfaceID, VAImage *) = nullptr;
    VAStatus (*create_image)(VADisplay, VAImageFormat *, int, int, VAImage *) = nullptr;
    VAStatus (*get_image)(VADisplay, VASurfaceID, int, int, unsigned int, unsigned int, VAImageID) = nullptr;
    VAStatus (*map)(VADisplay, VABufferID, void **) = nullptr;
    VAStatus (*unmap)(VADisplay, VABufferID) = nullptr;
    VAStatus (*destroy_image)(VADisplay, VAImageID) = nullptr;
    const char *(*err)(VAStatus) = nullptr;
};

VaFns g_vaf;   // the libva functions, loaded by open()

bool load_va(VaFns *f) {
    f->lib = dlopen("libva.so.1", RTLD_NOW | RTLD_LOCAL);
    if (!f->lib) f->lib = dlopen("libva.so.2", RTLD_NOW | RTLD_LOCAL);
    if (!f->lib) return false;
    f->sync = reinterpret_cast<decltype(f->sync)>(dlsym(f->lib, "vaSyncSurface"));
    f->derive = reinterpret_cast<decltype(f->derive)>(dlsym(f->lib, "vaDeriveImage"));
    f->create_image = reinterpret_cast<decltype(f->create_image)>(dlsym(f->lib, "vaCreateImage"));
    f->get_image = reinterpret_cast<decltype(f->get_image)>(dlsym(f->lib, "vaGetImage"));
    f->map = reinterpret_cast<decltype(f->map)>(dlsym(f->lib, "vaMapBuffer"));
    f->unmap = reinterpret_cast<decltype(f->unmap)>(dlsym(f->lib, "vaUnmapBuffer"));
    f->destroy_image = reinterpret_cast<decltype(f->destroy_image)>(dlsym(f->lib, "vaDestroyImage"));
    f->err = reinterpret_cast<decltype(f->err)>(dlsym(f->lib, "vaErrorStr"));
    return f->sync && f->derive && f->create_image && f->get_image && f->map && f->unmap && f->destroy_image && f->err;
}

}  // namespace

FfH264Decoder::~FfH264Decoder() {
    AVFrame *sw = static_cast<AVFrame *>(sw_);
    AVFrame *frame = static_cast<AVFrame *>(frame_);
    AVPacket *pkt = static_cast<AVPacket *>(pkt_);
    AVCodecContext *ctx = static_cast<AVCodecContext *>(codec_);
    AVBufferRef *dev = static_cast<AVBufferRef *>(hw_dev_);
    av_frame_free(&sw);
    av_frame_free(&frame);
    av_packet_free(&pkt);
    if (ctx) avcodec_free_context(&ctx);
    if (dev) av_buffer_unref(&dev);
}

bool FfH264Decoder::open(std::string *err, bool vaapi) {
    if (codec_) return true;
    vaapi_ = vaapi;
    const AVCodec *codec = avcodec_find_decoder(AV_CODEC_ID_H264);
    if (!codec) {
        *err = "no H.264 decoder in libavcodec";
        return false;
    }
    AVBufferRef *dev = nullptr;
    if (vaapi_) {
        int r = av_hwdevice_ctx_create(&dev, AV_HWDEVICE_TYPE_VAAPI, "/dev/dri/renderD128", nullptr, 0);
        if (r < 0) {
            *err = "VA-API device: error " + std::to_string(r);
            return false;
        }
        hw_dev_ = dev;
    }
    AVCodecContext *ctx = avcodec_alloc_context3(codec);
    if (!ctx) {
        *err = "avcodec_alloc_context3 failed";
        return false;
    }
    if (vaapi_) {
        ctx->hw_device_ctx = av_buffer_ref(dev);
        ctx->get_format = pick_vaapi;
    }
    ctx->thread_count = 1;                    // one picture in, its frame out: no frame threads delaying the output
    ctx->flags |= AV_CODEC_FLAG_LOW_DELAY;    // no reorder delay
    ctx->flags2 |= AV_CODEC_FLAG2_SHOW_ALL;   // the camera's pictures have no IDR: show them from the first one
    int r = avcodec_open2(ctx, codec, nullptr);
    if (r < 0) {
        avcodec_free_context(&ctx);
        *err = "avcodec_open2 failed: error " + std::to_string(r);
        return false;
    }
    codec_ = ctx;
    pkt_ = av_packet_alloc();
    frame_ = av_frame_alloc();
    sw_ = av_frame_alloc();
    if (!pkt_ || !frame_ || !sw_) {
        *err = "out of memory for the decoder's frames";
        return false;
    }
    if (vaapi_ && !load_va(&g_vaf)) {
        *err = "libva.so.1 not usable for the frame copy";
        return false;
    }
    std::fprintf(stderr, "decoder: FFmpeg H.264 ready (%s)\n", vaapi_ ? "VA-API" : "software");
    return true;
}

int FfH264Decoder::decode(const uint8_t *data, size_t n, FrameFn fn, void *user) {
    if (!codec_ || n == 0) return 0;
    AVCodecContext *ctx = static_cast<AVCodecContext *>(codec_);
    AVPacket *pkt = static_cast<AVPacket *>(pkt_);
    AVFrame *frame = static_cast<AVFrame *>(frame_);

    av_packet_unref(pkt);
    if (av_new_packet(pkt, (int)n) < 0) {
        if (++errors_ <= 3) std::fprintf(stderr, "decoder: packet of %zu bytes not allocated\n", n);
        return 0;
    }
    std::memcpy(pkt->data, data, n);

    int frames = 0;
    int r = 0;
    // Takes out every frame the decoder has ready. Each frame is handed to fn here.
    auto drain = [&]() -> int {
    int got = 0;
    for (;;) {
        r = avcodec_receive_frame(ctx, frame);
        if (r == AVERROR(EAGAIN) || r == AVERROR_EOF) break;
        if (r < 0) {
            if (++errors_ <= 3) std::fprintf(stderr, "decoder: frame not received, error %d\n", r);
            break;
        }
        if (frame->format == AV_PIX_FMT_VAAPI) {
            // the GPU frame's surface, copied out with libva (see load_va)
            VASurfaceID surf = (VASurfaceID)(uintptr_t)frame->data[3];
            AVHWDeviceContext *hwdev = reinterpret_cast<AVHWDeviceContext *>(ctx->hw_device_ctx->data);
            // AVVAAPIDeviceContext: the VA display is its first member
            VADisplay dpy = *static_cast<VADisplay *>(hwdev->hwctx);
            VAStatus st = g_vaf.sync(dpy, surf);
            if (st != VA_STATUS_SUCCESS) {
                if (++errors_ <= 3) std::fprintf(stderr, "decoder: sync surface 0x%x: %d (%s)\n", (unsigned)surf, (int)st, g_vaf.err(st));
            } else {
                VAImage img;
                std::memset(&img, 0, sizeof img);
                // a new NV12 image, filled from the surface (vaDeriveImage's buffer would not map on this unit)
                VAImageFormat fmt;
                std::memset(&fmt, 0, sizeof fmt);
                fmt.fourcc = VA_FOURCC_NV12;
                fmt.byte_order = 1;   // VA_LSB_FIRST
                fmt.bits_per_pixel = 12;
                fmt.depth = 8;
                st = g_vaf.create_image(dpy, &fmt, frame->width, frame->height, &img);
                if (st == VA_STATUS_SUCCESS) st = g_vaf.get_image(dpy, surf, 0, 0, (unsigned)frame->width, (unsigned)frame->height, img.image_id);
                if (st != VA_STATUS_SUCCESS) {
                    if (++errors_ <= 3) std::fprintf(stderr, "decoder: get image 0x%x: %d (%s)\n", (unsigned)surf, (int)st, g_vaf.err(st));
                } else {
                    void *p = nullptr;
                    st = g_vaf.map(dpy, img.buf, &p);
                    if (st != VA_STATUS_SUCCESS || !p) {
                        if (++errors_ <= 3) std::fprintf(stderr, "decoder: map image 0x%x: %d (%s)\n", (unsigned)surf, (int)st, g_vaf.err(st));
                    } else {
                        if (img.format.fourcc != VA_FOURCC_NV12 && ++errors_ <= 3)
                            std::fprintf(stderr, "decoder: frame is not NV12 (fourcc 0x%x)\n", (unsigned)img.format.fourcc);
                        if (img.format.fourcc == VA_FOURCC_NV12) {
                            uint8_t *base = static_cast<uint8_t *>(p);
                            DecodedFrame d;
                            d.y = base + img.offsets[0];
                            d.linesize = (int)img.pitches[0];
                            d.uv = base + img.offsets[1];
                            d.uv_linesize = (int)img.pitches[1];
                            d.width = frame->width;
                            d.height = frame->height;
                            fn(user, d);
                            ++got;
                        }
                        g_vaf.unmap(dpy, img.buf);
                    }
                    g_vaf.destroy_image(dpy, img.image_id);
                }
            }
        }
        if (frame->format == AV_PIX_FMT_YUV420P || frame->format == AV_PIX_FMT_YUVJ420P) {   // full range (YUVJ) has the same layout
            // a software frame: planar YUV 4:2:0 to NV12 (luma copied row by row, chroma interleaved)
            const int w = frame->width;
            const int h = frame->height;
            nv_.resize((size_t)w * (size_t)h * 3 / 2);
            uint8_t *uv = nv_.data() + (size_t)w * (size_t)h;
            for (int y = 0; y < h; ++y)
                std::memcpy(nv_.data() + (size_t)y * (size_t)w, frame->data[0] + (size_t)y * (size_t)frame->linesize[0],
                            (size_t)w);
            for (int y = 0; y < h / 2; ++y) {
                const uint8_t *u = frame->data[1] + (size_t)y * (size_t)frame->linesize[1];
                const uint8_t *v = frame->data[2] + (size_t)y * (size_t)frame->linesize[2];
                uint8_t *row = uv + (size_t)y * (size_t)w;
                for (int x = 0; x < w / 2; ++x) {
                    row[2 * x] = u[x];
                    row[2 * x + 1] = v[x];
                }
            }
            DecodedFrame d;
            d.y = nv_.data();
            d.linesize = w;
            d.uv = uv;
            d.uv_linesize = w;
            d.width = w;
            d.height = h;
            fn(user, d);
            ++got;
        }
        av_frame_unref(frame);
    }
    return got;
    };
    // EAGAIN: the decoder has frames to give out before it takes the packet. Take them out and send again
    // (up to three times), so the picture is not lost.
    r = AVERROR(EAGAIN);
    for (int attempt = 0; attempt < 3 && r == AVERROR(EAGAIN); ++attempt) {
        r = avcodec_send_packet(ctx, pkt);
        if (r == AVERROR(EAGAIN)) frames += drain();
    }
    av_packet_unref(pkt);
    if (r == AVERROR(EAGAIN) && ++errors_ <= 3) std::fprintf(stderr, "decoder: picture not accepted after drain\n");
    if (r < 0 && r != AVERROR(EAGAIN)) {
        if (++errors_ <= 3) std::fprintf(stderr, "decoder: picture refused, error %d\n", r);
        return frames;
    }
    frames += drain();
    return frames;
}
