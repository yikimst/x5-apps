// SPDX-License-Identifier: GPL-3.0-or-later
#include "ff_h264.h"

#include <cstdio>
#include <cstring>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/error.h>
#include <libavutil/frame.h>
#include <libavutil/pixfmt.h>
}

FfH264Decoder::~FfH264Decoder() {
    AVFrame *frame = static_cast<AVFrame *>(frame_);
    AVPacket *pkt = static_cast<AVPacket *>(pkt_);
    AVCodecContext *ctx = static_cast<AVCodecContext *>(codec_);
    av_frame_free(&frame);
    av_packet_free(&pkt);
    if (ctx) avcodec_free_context(&ctx);
}

bool FfH264Decoder::open(std::string *err, bool skip_loop_filter, bool luma_only) {
    if (codec_) return true;
    luma_only_ = luma_only;
    const AVCodec *codec = avcodec_find_decoder(AV_CODEC_ID_H264);
    if (!codec) {
        *err = "no H.264 decoder in libavcodec";
        return false;
    }
    AVCodecContext *ctx = avcodec_alloc_context3(codec);
    if (!ctx) {
        *err = "avcodec_alloc_context3 failed";
        return false;
    }
    ctx->thread_count = 1;                    // one picture in, its frame out: no frame threads delaying the output
    ctx->flags |= AV_CODEC_FLAG_LOW_DELAY;    // no reorder delay
    ctx->flags2 |= AV_CODEC_FLAG2_SHOW_ALL;   // the camera's pictures have no IDR: show them from the first one
    // 0.1.23: the deblocking filter is skipped unless --keep-loop-filter (A/B on the unit: decode ms in the analysis line)
    ctx->skip_loop_filter = skip_loop_filter ? AVDISCARD_ALL : AVDISCARD_DEFAULT;
    int r = avcodec_open2(ctx, codec, nullptr);
    if (r < 0) {
        avcodec_free_context(&ctx);
        *err = "avcodec_open2 failed: error " + std::to_string(r);
        return false;
    }
    codec_ = ctx;
    pkt_ = av_packet_alloc();
    frame_ = av_frame_alloc();
    if (!pkt_ || !frame_) {
        *err = "out of memory for the decoder's frames";
        return false;
    }
    std::fprintf(stderr, "decoder: FFmpeg H.264 ready (software, loop filter %s, %s)\n",
                 skip_loop_filter ? "skipped" : "kept", luma_only_ ? "luma only" : "NV12");
    return true;
}

void FfH264Decoder::flush() {
    if (codec_) avcodec_flush_buffers(static_cast<AVCodecContext *>(codec_));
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
            if (frame->format == AV_PIX_FMT_YUV420P || frame->format == AV_PIX_FMT_YUVJ420P) {   // full range (YUVJ) has the same layout
                // planar YUV 4:2:0 to NV12 (luma copied row by row, chroma interleaved; luma only: no chroma)
                const int w = frame->width;
                const int h = frame->height;
                nv_.resize(luma_only_ ? (size_t)w * (size_t)h : (size_t)w * (size_t)h * 3 / 2);
                uint8_t *uv = nv_.data() + (size_t)w * (size_t)h;
                for (int y = 0; y < h; ++y)
                    std::memcpy(nv_.data() + (size_t)y * (size_t)w, frame->data[0] + (size_t)y * (size_t)frame->linesize[0],
                                (size_t)w);
                for (int y = 0; y < (luma_only_ ? 0 : h / 2); ++y) {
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
                d.uv = luma_only_ ? nullptr : uv;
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
