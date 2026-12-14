// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-aniscaler: the H.264 encoder (0.1.115): FFmpeg h264_qsv. See encoder.h.
#include "encoder.h"

#include <cstdio>
#include <string>
#include <vector>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/error.h>
#include <libavutil/frame.h>
#include <libavutil/hwcontext.h>
#include <libavutil/opt.h>

static const int kAsyncDepth = 8;   // 0.1.132
}

namespace {
const int kSlots = 10;  // NV12 buffers the caller can fill before a submit: more than the encoder's async_depth (8), so a
                        // slot is not still referenced by the encoder when it comes round (0.1.136; av_frame_make_writable copied before)
const int kGop = 250;   // I-frame interval inside a chunk

std::string av_err(int rc) {
    char b[256];
    av_strerror(rc, b, sizeof b);
    return std::string(b);
}

// 0.1.133: NAL unit types present in an Annex-B packet, as a bit mask (1 << type)
uint32_t nal_mask(const uint8_t *p, size_t n) {
    uint32_t m = 0;
    for (size_t i = 0; i + 3 < n; i++) {
        if (p[i] == 0 && p[i + 1] == 0 && p[i + 2] == 1) {
            m |= 1u << (p[i + 3] & 0x1f);
            i += 2;
        }
    }
    return m;
}
}  // namespace

struct Encoder::State {
    AVCodecContext *ctx = nullptr;
    AVFrame *sw[kSlots] = {};
    int next = 0;
    int slot = -1;
    int64_t pts = 0;
    uint64_t n_in = 0, n_out = 0, n_key = 0, n_bytes = 0;
    bool eof = false;
    uint64_t key_seen = 0, key_sps = 0, key_pps = 0;   // 0.1.133: keyframes, and how many carry SPS / PPS
    uint64_t n_prefixed = 0;                           // 0.1.137: keyframes that got the SPS/PPS prefix
    std::vector<uint8_t> pend;
    std::vector<EncFrame> pend_frames;

    bool note(std::string *err, const std::string &msg) {
        if (err) *err = msg;
        fprintf(stderr, "rideani-aniscaler: encoder error: %s\n", msg.c_str());
        return false;
    }
    bool fail(std::string *err, const std::string &what, int rc) {
        return note(err, what + " failed: rc " + std::to_string(rc) + " (" + av_err(rc) + ")");
    }

    // the encoder's extradata (SPS and PPS, Annex-B) is usable as a prefix: start codes, and both parameter sets
    bool usable_extradata() const {
        const uint8_t *e = ctx->extradata;
        const int n = ctx->extradata_size;
        if (!e || n < 5) return false;
        const bool annexb = (e[0] == 0 && e[1] == 0 && e[2] == 0 && e[3] == 1) || (e[0] == 0 && e[1] == 0 && e[2] == 1);
        const uint32_t m = nal_mask(e, (size_t)n);
        return annexb && (m & (1u << 7)) && (m & (1u << 8));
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
            n_out++;
            // 0.1.137: a keyframe (IDR) must carry SPS and PPS in its own access unit, because the player starts there.
            // Only when one is missing, the encoder's extradata (SPS and PPS) is put in front of it.
            size_t prefix = 0;
            if (pkt->flags & AV_PKT_FLAG_KEY) {
                n_key++;
                const uint32_t m = nal_mask(pkt->data, (size_t)pkt->size);
                key_seen++;
                if (m & (1u << 7)) key_sps++;
                if (m & (1u << 8)) key_pps++;
                if (key_seen <= 3 && pkt->size >= 5)
                    fprintf(stderr, "rideani-aniscaler: keyframe %llu: %d bytes, NAL types 0x%x (SPS %d PPS %d IDR %d), "
                            "first bytes %02x %02x %02x %02x %02x\n",
                            (unsigned long long)key_seen, pkt->size, m, (m >> 7) & 1, (m >> 8) & 1, (m >> 5) & 1,
                            pkt->data[0], pkt->data[1], pkt->data[2], pkt->data[3], pkt->data[4]);
                if (!((m & (1u << 7)) && (m & (1u << 8)))) {
                    if (!usable_extradata()) {
                        ok = note(err, "keyframe without SPS/PPS, and the encoder's extradata is not usable as a prefix");
                        av_packet_unref(pkt);
                        break;
                    }
                    prefix = (size_t)ctx->extradata_size;
                    pend.insert(pend.end(), ctx->extradata, ctx->extradata + prefix);
                    n_prefixed++;
                }
            }
            pend.insert(pend.end(), pkt->data, pkt->data + pkt->size);
            n_bytes += (uint64_t)(prefix + pkt->size);
            EncFrame ef;
            ef.size = (uint32_t)(prefix + pkt->size);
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

bool Encoder::open(uint32_t w, uint32_t h, uint32_t kbps, AVBufferRef *dev, std::string *err) {
    State &s = *s_;
    if (s.ctx) return s.note(err, "encoder already open");
    fprintf(stderr, "rideani-aniscaler: encoder: opening h264_qsv %ux%u, %s\n", w, h, kbps > 0 ? "CBR" : "CQP qp28");

    for (int i = 0; i < kSlots; i++) {
        s.sw[i] = av_frame_alloc();
        if (!s.sw[i]) return s.note(err, "av_frame_alloc returned NULL");
        s.sw[i]->format = AV_PIX_FMT_NV12;
        s.sw[i]->width = (int)w;
        s.sw[i]->height = (int)h;
        int rc = av_frame_get_buffer(s.sw[i], 64);
        if (rc < 0) return s.fail(err, "av_frame_get_buffer", rc);
    }

    const AVCodec *codec = avcodec_find_encoder_by_name("h264_qsv");
    if (!codec) return s.note(err, "FFmpeg has no h264_qsv encoder (ffmpeg-root built without libmfx?)");
    s.ctx = avcodec_alloc_context3(codec);
    if (!s.ctx) return s.note(err, "avcodec_alloc_context3 returned NULL");
    s.ctx->width = (int)w;
    s.ctx->height = (int)h;
    s.ctx->time_base = {1, 30};
    s.ctx->framerate = {30, 1};
    s.ctx->pix_fmt = AV_PIX_FMT_NV12;
    s.ctx->gop_size = kGop;
    s.ctx->max_b_frames = 0;
    if (dev) s.ctx->hw_device_ctx = av_buffer_ref(dev);
    if (kbps > 0) {
        s.ctx->bit_rate = (int64_t)kbps * 1000;
        s.ctx->rc_max_rate = s.ctx->bit_rate;
    } else {
        // h264_qsv: CQP needs the qscale codec flag with global_quality (without it global_quality selects ICQ)
        s.ctx->flags |= AV_CODEC_FLAG_QSCALE;
        s.ctx->global_quality = 28;
    }
    // 0.1.132: async_depth (FFmpeg default 4). Deeper queue = more frames in flight inside MSDK.
    {
        int orc = av_opt_set_int(s.ctx->priv_data, "async_depth", kAsyncDepth, 0);
        fprintf(stderr, "rideani-aniscaler: encoder: async_depth %d (rc %d)\n", kAsyncDepth, orc);
    }
    // 0.1.136: repeat_pps (FFmpeg default 0 -> MSDK RepeatPPS off): SPS and PPS go in front of every IDR, so each
    // keyframe can start a stream (the player's seek_point needs an SPS in the keyframe's access unit).
    {
        int rrc = av_opt_set_int(s.ctx->priv_data, "repeat_pps", 1, 0);
        fprintf(stderr, "rideani-aniscaler: encoder: repeat_pps 1 (rc %d)\n", rrc);
    }
    int rc = avcodec_open2(s.ctx, codec, nullptr);
    if (rc < 0) return s.fail(err, "avcodec_open2 (h264_qsv)", rc);
    fprintf(stderr, "rideani-aniscaler: encoder: h264_qsv opened, gop %d\n", kGop);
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
    sw->pts = s.pts++;
    s.n_in++;
    int rc = 0;
    for (;;) {
        rc = avcodec_send_frame(s.ctx, sw);
        if (rc != AVERROR(EAGAIN)) break;
        if (!s.drain(err)) return false;
    }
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
    if (s.ctx) {
        fprintf(stderr, "rideani-aniscaler: encoder: keyframes %llu, with SPS %llu, with PPS %llu, prefixed %llu, extradata %d bytes\n",
                (unsigned long long)s.key_seen, (unsigned long long)s.key_sps, (unsigned long long)s.key_pps,
                (unsigned long long)s.n_prefixed, s.ctx->extradata_size);
        avcodec_free_context(&s.ctx);
    }
    for (int i = 0; i < kSlots; i++) av_frame_free(&s.sw[i]);
    s.pend.clear();
    s.pend_frames.clear();
}
