// SPDX-License-Identifier: GPL-3.0-or-later
#include "ff_h264.h"

#include <cstdio>
#include <cstring>
#include <vector>

#if defined(__SSE2__)
#include <emmintrin.h>
#endif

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
    // 0.1.32: the motion check uses luma only, so the chroma is not decoded (GRAY) and the approximate integer paths are used (FAST)
    if (luma_only) ctx->flags |= AV_CODEC_FLAG_GRAY;
    ctx->flags2 |= AV_CODEC_FLAG2_FAST;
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

namespace {
// 0.1.45: interleaves n chroma samples of U and V into NV12 (u0 v0 u1 v1 ...), 16 pairs per step with SSE2 on the unit.
void interleave_uv(const uint8_t *u, const uint8_t *v, uint8_t *row, int n) {
    int x = 0;
#if defined(__SSE2__)
    for (; x + 16 <= n; x += 16) {
        const __m128i a = _mm_loadu_si128(reinterpret_cast<const __m128i *>(u + x));
        const __m128i b = _mm_loadu_si128(reinterpret_cast<const __m128i *>(v + x));
        _mm_storeu_si128(reinterpret_cast<__m128i *>(row + 2 * x), _mm_unpacklo_epi8(a, b));
        _mm_storeu_si128(reinterpret_cast<__m128i *>(row + 2 * x + 16), _mm_unpackhi_epi8(a, b));
    }
#endif
    for (; x < n; ++x) {
        row[2 * x] = u[x];
        row[2 * x + 1] = v[x];
    }
}

// 0.1.33: frame_num. The two recorder pairs alternate in the stream, but each pair has its own decoder, so one
// decoder sees frame_num jump by 2 (and wrap at MaxFrameNum). FFmpeg then refuses the pictures after the wrap
// ("no picture ooo"). Each picture's slice header gets frame_num = the decoder's own count mod MaxFrameNum, which
// is consecutive. Nothing else in the picture is changed (the luma was checked equal to the two-pair decode).
struct RbspBits {
    const std::vector<uint8_t> &v;
    size_t pos;
    int bit() {
        if ((pos >> 3) >= v.size()) { ++pos; return 0; }
        const int b = (v[pos >> 3] >> (7 - (pos & 7))) & 1;
        ++pos;
        return b;
    }
    unsigned u(int k) {
        unsigned x = 0;
        for (int i = 0; i < k; ++i) x = (x << 1) | static_cast<unsigned>(bit());
        return x;
    }
    unsigned ue() {
        int z = 0;
        while (bit() == 0) {
            if (++z > 31) return 0;
        }
        unsigned x = 1;
        for (int i = 0; i < z; ++i) x = (x << 1) | static_cast<unsigned>(bit());
        return x - 1;
    }
    int se() {
        const unsigned k = ue();
        return (k & 1) ? static_cast<int>((k + 1) / 2) : -static_cast<int>(k / 2);
    }
};

// NAL payload without emulation prevention bytes
std::vector<uint8_t> rbsp_of(const uint8_t *p, size_t n) {
    std::vector<uint8_t> r;
    r.reserve(n);
    int zeros = 0;
    for (size_t i = 0; i < n; ++i) {
        if (zeros >= 2 && p[i] == 3) {
            zeros = 0;
            continue;
        }
        r.push_back(p[i]);
        zeros = p[i] == 0 ? zeros + 1 : 0;
    }
    return r;
}

// the inverse: emulation prevention bytes added back
void append_epb(const std::vector<uint8_t> &r, std::vector<uint8_t> &out) {
    int zeros = 0;
    for (uint8_t c : r) {
        if (zeros >= 2 && c <= 3) {
            out.push_back(3);
            zeros = 0;
        }
        out.push_back(c);
        zeros = c == 0 ? zeros + 1 : 0;
    }
}

void skip_scaling_list(RbspBits &b, int size) {
    int last = 8, next = 8;
    for (int j = 0; j < size; ++j) {
        if (next != 0) next = (last + b.se() + 256) % 256;
        last = next == 0 ? last : next;
    }
}

// log2_max_frame_num and separate_colour_plane_flag from an SPS (RBSP after the NAL header)
bool parse_sps(const std::vector<uint8_t> &r, int &log2_fn, int &sep) {
    RbspBits b{r, 0};
    const unsigned profile = b.u(8);
    b.u(16);                       // constraint flags, level_idc
    b.ue();                        // seq_parameter_set_id
    sep = 0;
    switch (profile) {
    case 100: case 110: case 122: case 244: case 44: case 83: case 86: case 118: case 128: case 134: case 135: case 138: case 139:
    {
        const unsigned chroma = b.ue();
        if (chroma == 3) sep = b.bit();
        b.ue();                    // bit_depth_luma_minus8
        b.ue();                    // bit_depth_chroma_minus8
        b.bit();                   // qpprime_y_zero_transform_bypass_flag
        if (b.bit()) {             // seq_scaling_matrix_present_flag
            const int lists = chroma != 3 ? 8 : 12;
            for (int i = 0; i < lists; ++i)
                if (b.bit()) skip_scaling_list(b, i < 6 ? 16 : 64);
        }
        break;
    }
    default:
        break;
    }
    const unsigned l = b.ue();     // log2_max_frame_num_minus4
    if (l > 12) return false;
    log2_fn = static_cast<int>(l) + 4;
    return true;
}

// Re-emits the picture's NAL units with 4-byte start codes; the slice NAL of a non-IDR picture gets
// frame_num = count mod 2^log2_fn. Without an SPS yet the slices are re-emitted unchanged.
void rewrite_frame_num(const uint8_t *d, size_t n, unsigned count, int &log2_fn, int &sep, std::vector<uint8_t> &out) {
    out.clear();
    // payload starts: after each 00 00 01 (a 00 before it is the first byte of a 4-byte start code)
    std::vector<size_t> pay;
    for (size_t i = 0; i + 3 <= n; ++i)
        if (d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1) {
            pay.push_back(i + 3);
            i += 2;
        }
    for (size_t k = 0; k < pay.size(); ++k) {
        const size_t b = pay[k];
        size_t e = k + 1 < pay.size() ? pay[k + 1] - 3 : n;
        if (e > b && k + 1 < pay.size() && d[e - 1] == 0) --e;   // the leading zero of a 4-byte start code
        if (e <= b) continue;
        const uint8_t hdr = d[b];
        const int type = hdr & 0x1f;
        const size_t body = b + 1;
        const uint8_t sc[4] = {0, 0, 0, 1};
        out.insert(out.end(), sc, sc + 4);
        out.push_back(hdr);
        if (type == 7 && e > body) {
            parse_sps(rbsp_of(d + body, e - body), log2_fn, sep);
        }
        if (type == 1 && log2_fn > 0 && e > body) {
            std::vector<uint8_t> r = rbsp_of(d + body, e - body);
            RbspBits bits{r, 0};
            bits.ue();             // first_mb_in_slice
            bits.ue();             // slice_type
            bits.ue();             // pic_parameter_set_id
            if (sep) bits.u(2);    // colour_plane_id
            const size_t fpos = bits.pos;
            if (fpos + static_cast<size_t>(log2_fn) <= r.size() * 8) {
                const unsigned fn = count & ((1u << log2_fn) - 1u);
                for (int j = 0; j < log2_fn; ++j) {
                    const size_t bp = fpos + static_cast<size_t>(j);
                    const uint8_t mask = static_cast<uint8_t>(1u << (7 - (bp & 7)));
                    const uint8_t v = ((fn >> (log2_fn - 1 - j)) & 1u) ? mask : 0;
                    r[bp >> 3] = static_cast<uint8_t>((r[bp >> 3] & ~mask) | v);
                }
            }
            append_epb(r, out);
        } else {
            out.insert(out.end(), d + body, d + e);
        }
    }
}
}  // namespace

int FfH264Decoder::decode(const uint8_t *data, size_t n, FrameFn fn, void *user) {
    if (!codec_ || n == 0) return 0;
    AVCodecContext *ctx = static_cast<AVCodecContext *>(codec_);
    AVPacket *pkt = static_cast<AVPacket *>(pkt_);
    AVFrame *frame = static_cast<AVFrame *>(frame_);

    // 0.1.33: frame_num is this decoder's own count (one decoder per recorder pair)
    rewrite_frame_num(data, n, frame_count_++, fn_log2_, fn_sep_, rw_);
    const size_t m = rw_.size();

    av_packet_unref(pkt);
    if (av_new_packet(pkt, (int)m) < 0) {
        if (++errors_ <= 3) std::fprintf(stderr, "decoder: packet of %zu bytes not allocated\n", m);
        return 0;
    }
    std::memcpy(pkt->data, rw_.data(), m);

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
                // 0.1.45: the luma is passed straight from the decoder's frame (no copy). The chroma is interleaved to NV12
                // (one pass, SSE2 when available); luma only: no chroma at all.
                const int w = frame->width;
                const int h = frame->height;
                if (!luma_only_) {
                    nv_.resize((size_t)w * (size_t)(h / 2));
                    for (int y = 0; y < h / 2; ++y)
                        interleave_uv(frame->data[1] + (size_t)y * (size_t)frame->linesize[1],
                                      frame->data[2] + (size_t)y * (size_t)frame->linesize[2],
                                      nv_.data() + (size_t)y * (size_t)w, w / 2);
                }
                DecodedFrame d;
                d.y = frame->data[0];
                d.linesize = frame->linesize[0];
                d.uv = luma_only_ ? nullptr : nv_.data();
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
        // 0.1.68: a refused picture leaves the decoder's buffered state behind; flush it, so the next picture
        // (an intra one with its recovery point) starts clean instead of failing on the same leftovers
        if (++errors_ <= 3) std::fprintf(stderr, "decoder: picture refused, error %d\n", r);
        avcodec_flush_buffers(ctx);
        return frames;
    }
    frames += drain();
    return frames;
}
