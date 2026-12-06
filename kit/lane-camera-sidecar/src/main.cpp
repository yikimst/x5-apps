// SPDX-License-Identifier: GPL-3.0-or-later
// lane-camera-sidecar: status (protocol v1) on a read socket; the UI app sends the control
// (receive on/off, side to analyse) on a command socket. No camera input yet.
//   lane-camera-sidecar [--socket PATH] [--cmd PATH]
//     status  default /dev/shm/lane-camera-sidecar/ctl.sock
//     command default /dev/shm/lane-camera-sidecar/cmd.sock
#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include "au_stream.h"
#include "rtp_h264.h"
#include "sps.h"
#ifdef LCS_DECODE
#include <cstdio>
#ifdef LCS_FFMPEG
#include "ff_h264.h"
using PictureDecoder = FfH264Decoder;   // FFmpeg with VA-API (the unit build)
#else
#include "h264_decoder.h"
using PictureDecoder = H264Decoder;   // Media SDK
#endif
#endif
#include "avb_source.h"
#include "input_state.h"
#include "status.h"
#include "status_server.h"

static double now_s() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// The camera's H.264 packets are split into pictures. A picture of a recorder pair (SEI tag 9 or 10) means the
// camera is there (note_picture). Other pictures are not the recorder's view and count for nothing.
struct CameraFeed {
    RtpH264 rtp;                        // the AVB packets are RTP (H.264, RFC 6184)
    std::vector<uint8_t> annexb;        // their NAL units, Annex B, for the splitter
    AnnexBStream stream;
    InputState *input = nullptr;
    unsigned long packets = 0, pictures = 0, recorder = 0;
    bool flowing = false;   // set on the first packet from the bridge
    bool sps_logged = false;
#ifdef LCS_DECODE
    PictureDecoder dec;
    bool dec_ok = false;
    unsigned long frames = 0;          // frames the decoder gave
    bool dumped = false;               // the first frame is written to /tmp for a look
    double dec_sum_ms = 0.0, dec_max_ms = 0.0;
    unsigned long dec_pictures = 0;
#endif
};

#ifdef LCS_DECODE
static void dump_first_frame(const DecodedFrame &fr) {
    FILE *fp = std::fopen("/tmp/lcs_frame0.pgm", "wb");
    if (!fp) return;
    std::fprintf(fp, "P5\n%d %d\n255\n", fr.width, fr.height);
    for (int y = 0; y < fr.height; ++y) std::fwrite(fr.y + (size_t)y * fr.linesize, 1, (size_t)fr.width, fp);
    std::fclose(fp);
}

static void on_decoded(void *user, const DecodedFrame &fr) {
    CameraFeed *f = static_cast<CameraFeed *>(user);
    ++f->frames;
    if (!f->dumped) {
        f->dumped = true;
        std::fprintf(stderr, "decode: first frame %dx%d, linesize %d\n", fr.width, fr.height, fr.linesize);
        dump_first_frame(fr);
    }
}
#endif

static void on_camera_bytes(void *user, const uint8_t *data, uint32_t size) {
    CameraFeed *f = static_cast<CameraFeed *>(user);
    ++f->packets;
    f->input->note_packet(now_s());
    if (!f->flowing) {
        f->flowing = true;
        std::fprintf(stderr, "avb: receiving, first packet %u bytes\n", (unsigned)size);
    }
    if (f->packets <= 8 || f->packets % 300 == 0) {
        std::fprintf(stderr, "avb packet %lu: %u bytes, starts", f->packets, (unsigned)size);
        for (uint32_t i = 0; i < size && i < 16; ++i) std::fprintf(stderr, " %02x", (unsigned)data[i]);
        std::fprintf(stderr, "\n");
    }
    f->annexb.clear();
    const bool rtp = f->rtp.feed(data, size, f->annexb);
    const uint8_t *in = rtp ? f->annexb.data() : data;   // a packet that is not RTP is taken as Annex B
    const size_t inn = rtp ? f->annexb.size() : size;
    if (!f->sps_logged) {   // the stream's size and rate, once, from its SPS (not a decoder: only the log)
        SpsInfo s;
        if (find_sps(in, inn, s)) {
            f->sps_logged = true;
            std::fprintf(stderr, "camera stream: H.264 profile %d, level %d.%d, %dx%d, chroma %d, %s\n", s.profile,
                         s.level / 10, s.level % 10, s.width, s.height, s.chroma,
                         s.fps > 0 ? (std::to_string(s.fps).substr(0, 5) + " fps (VUI)").c_str() : "no frame rate in VUI");
        }
    }
    for (const StreamPicture &p : f->stream.feed(in, inn)) {
        ++f->pictures;
        const bool pair = p.tag == 9 || p.tag == 10;
        if (pair) {
            ++f->recorder;
            f->input->note_picture(now_s());
        }
        if (f->pictures <= 8 || f->pictures % 300 == 0)
            std::fprintf(stderr, "camera picture %lu: tag %d (%s), %d slice(s), %zu bytes\n", f->pictures, p.tag,
                         pair ? "recorder pair" : "not a recorder pair", p.slices, p.annexb.size());
#ifdef LCS_DECODE
        if (f->dec_ok) {   // the cost of decoding each picture, logged every 300 pictures
            const double t0 = now_s();
            f->dec.decode(p.annexb.data(), p.annexb.size(), on_decoded, f);
            const double ms = (now_s() - t0) * 1000.0;
            f->dec_pictures++;
            f->dec_sum_ms += ms;
            if (ms > f->dec_max_ms) f->dec_max_ms = ms;
            if (f->pictures % 300 == 0)
                std::fprintf(stderr, "decode: %lu frames, %.2f ms per picture on average, max %.2f ms\n", f->frames,
                             f->dec_sum_ms / (double)f->dec_pictures, f->dec_max_ms);
        }
#endif
    }
}

int main(int argc, char **argv) {
    std::string status_path = "/dev/shm/lane-camera-sidecar/ctl.sock";
    std::string cmd_path = "/dev/shm/lane-camera-sidecar/cmd.sock";
    std::string avb_stream = "media_transport.avb_streaming.1";
    bool use_avb = true;
    for (int i = 1; i < argc; ++i) {
        if (!std::strcmp(argv[i], "--socket") && i + 1 < argc) status_path = argv[++i];
        else if (!std::strcmp(argv[i], "--cmd") && i + 1 < argc) cmd_path = argv[++i];
        else if (!std::strcmp(argv[i], "--avb") && i + 1 < argc) avb_stream = argv[++i];
        else if (!std::strcmp(argv[i], "--no-avb")) use_avb = false;
        else return 2;
    }

    // a write to a closed client must return EPIPE, not kill the process
    std::signal(SIGPIPE, SIG_IGN);

    InputState input;
    AvbSource avb;
    CameraFeed feed;
    feed.input = &input;
#ifdef LCS_DECODE
    {
        std::string derr;
        feed.dec_ok = feed.dec.open(&derr, false);   // software: FFmpeg's H.264 on the CPU (the VA-API copy does not map here)
        if (!feed.dec_ok) std::fprintf(stderr, "decoder: %s\n", derr.c_str());
    }
#endif
    if (use_avb) {
        std::string err;
        if (avb.start(avb_stream, on_camera_bytes, &feed, &err)) {
            input.set_camera_link(InputState::CamLink::Joined);
            std::fprintf(stderr, "avb: joined %s, waiting for packets\n", avb_stream.c_str());
        } else {
            input.set_camera_link(InputState::CamLink::Failed);
            std::fprintf(stderr, "avb: not receiving %s: %s\n", avb_stream.c_str(), err.c_str());
        }
    } else {
        input.set_camera_link(InputState::CamLink::Off);
    }
    // Both servers run for the life of the process. If either stops, exit at once so systemd restarts it
    // (the command thread cannot be joined: it never returns).
    std::thread cmd([&input, cmd_path]() {
        int rc = serve_commands(cmd_path, [&input](const std::string &line) {
            bool receive = false;
            Blinker analyse = Blinker::None;
            if (!parse_set(line, receive, analyse)) return std::string("err\tbad command\n");
            input.update(receive, analyse, now_s());
            return std::string("ok\n");
        });
        std::_Exit(rc ? rc : 1);
    });
    cmd.detach();
    int rc = serve_status(status_path, [&input]() { return format_status(input.status(now_s())); });
    std::_Exit(rc ? rc : 1);
}
