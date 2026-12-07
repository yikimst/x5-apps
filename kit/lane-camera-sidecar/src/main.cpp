// SPDX-License-Identifier: GPL-3.0-or-later
// lane-camera-sidecar 0.1.31: camera (AVB) -> pictures -> one worker thread per recorder pair (own decoder, pinned to its
// own CPU) -> motion check (5 fps per pair, 2 s) -> joined warning.
// The UI app sends the control on a command socket: "set" (receive on/off, side to analyse) and "speed"
// (the car speed, km/h or na). The status socket answers the state (protocol v1). Pictures go to a worker
// thread, so the AVB callback never waits for decoding or the check. 0.1.22 removed the YOLO detector from
// the run path (the files stay; --model is accepted and ignored).
//   lane-camera-sidecar [--socket PATH] [--cmd PATH] [--avb STREAM] [--no-avb] [--keep-loop-filter] [--model DIR]
//     status  default /dev/shm/lane-camera-sidecar/ctl.sock
//     command default /dev/shm/lane-camera-sidecar/cmd.sock
#include <chrono>
#include <cstdlib>
#include <pthread.h>
#include <sched.h>
#include <condition_variable>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "au_stream.h"
#include "avb_source.h"
#include "frame_decoder.h"
#include "inferencer.h"
#include "input_state.h"
#include "lane_logic.h"
#include "pipeline.h"
#include "rtp_h264.h"
#include "sps.h"
#include "status.h"
#include "status_server.h"
#include "log_tap.h"
#include "pair_verdict.h"
#ifdef LCS_FFMPEG
#include "ff_frame_decoder.h"
#endif

namespace {

double now_s() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// Used where the unit's decoder or detector is not built (host build): nothing decodes, nothing warns.
class NullFrameDecoder : public FrameDecoder {
public:
    bool decode(const std::vector<uint8_t> &, Frame &) override { return false; }
};

class NullInferencer : public Inferencer {
public:
    Verdict infer(const std::vector<Frame> &, Blinker) override { return Verdict(); }
};

// One picture for the worker: its pair tag (9 or 10), arrival time, stream index and Annex B bytes.
struct PictureJob {
    int tag;
    double t_s;
    size_t index;
    std::vector<uint8_t> annexb;
};

// 0.1.31: the status goes to the UI on the event socket as soon as it changes (pushed, never polled by the UI).
// A thread sends the status line when a kick says something changed, and checks on a 200 ms timer for changes
// with no event (the camera going silent); a line is sent only when it differs from the last one sent.
class StatusNotifier {
public:
    explicit StatusNotifier(InputState &input) : input_(input) {}
    void kick() {
        std::lock_guard<std::mutex> g(m_);
        kicked_ = true;
        cv_.notify_one();
    }
    void run() {
        std::string last;
        for (;;) {
            {
                std::unique_lock<std::mutex> l(m_);
                cv_.wait_for(l, std::chrono::milliseconds(200), [this]() { return kicked_; });
                kicked_ = false;
            }
            const std::string line = format_status(input_.status(now_s()));
            if (line != last) {
                event_send(line);
                last = line;
            }
        }
    }

private:
    InputState &input_;
    std::mutex m_;
    std::condition_variable cv_;
    bool kicked_ = false;
};
StatusNotifier *g_notifier = nullptr;

// 0.1.28: pins the calling thread to one CPU, so the two pairs decode on two cores (-1 = not pinned).
bool pin_to_cpu(int cpu) {
    if (cpu < 0) return false;
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(cpu, &set);
    return pthread_setaffinity_np(pthread_self(), sizeof set, &set) == 0;
}

// Runs one recorder pair's pipeline on its own thread (0.1.28; before: one thread for both pairs). The queue keeps
// the newest pictures: when decoding is slower than the camera, the oldest waiting picture is dropped (and counted).
class PictureWorker {
public:
    PictureWorker(Pipeline &pipe, InputState &input, PairCombiner &combiner, int pair, int cpu)
        : pipe_(pipe), input_(input), combiner_(combiner), pair_(pair), cpu_(cpu) {}

    void push(PictureJob &&job) {
        std::lock_guard<std::mutex> g(m_);
        if (q_.size() >= kMaxQueue) {
            q_.pop_front();
            if (++dropped_ % 100 == 1) std::fprintf(stderr, "worker %d: queue full, %lu picture(s) dropped\n", pair_, dropped_);
        }
        q_.push_back(std::move(job));
        cv_.notify_one();
    }

    void run() {
        const char *name = pair_ == 0 ? "rear" : "side";
        if (cpu_ >= 0) {
            if (pin_to_cpu(cpu_)) std::fprintf(stderr, "worker %s: pinned to cpu %d\n", name, cpu_);
            else std::fprintf(stderr, "worker %s: not pinned to cpu %d (no such cpu?)\n", name, cpu_);
        }
        for (;;) {
            PictureJob job;
            {
                std::unique_lock<std::mutex> l(m_);
                cv_.wait(l, [this]() { return !q_.empty(); });
                job = std::move(q_.front());
                q_.pop_front();
            }
            apply_control();
            const double job_speed = input_.speed(now_s());
            PipelineResult r = pipe_.on_picture(job.tag, job.t_s, job.index, std::move(job.annexb), job_speed);
            const double t = now_s();
            if (!r.analysed) {   // phase only: the warning and the analysis text keep the last analysis
                input_.set_result(r.phase, false, false, false, 0.0, t);
                if (g_notifier) g_notifier->kick();
                continue;
            }
            const PairCombiner::Joined j = combiner_.report(pair_, r.motion, t, analyse_);
            input_.set_result(r.phase, true, j.v.warn, true, j.v.score, t);
            if (g_notifier) g_notifier->kick();
            // the Status page gets a short line for every analysis (one row, about 90 characters)
            char text[160];
            std::snprintf(text, sizeof text, "#%lu %s, share %.2f, skip %d, %.0f km/h, %.1f fps, decode %.0f ms, check %.1f ms",
                          j.n, j.v.warn ? "WARN" : "clear", j.v.score, j.v.no_compare, job_speed,
                          r.fps, r.decode_ms, r.infer_ms);
            input_.set_analysis(text);
            // the log (the UI's Log page) gets the full line once a second, and at every change of the warning
            if (j.log) {
                std::fprintf(stderr, "analysis %lu: %s, share %.2f, skip %d, speed %.0f km/h, %.1f fps, picks %zu, decoded %zu, "
                             "decode %.0f ms, check %.1f ms, pair %s (left %.2f right %.2f)\n",
                             j.n, j.v.warn ? "WARN" : "clear", j.v.score, j.v.no_compare, job_speed,
                             r.fps, r.picks, r.decoded, r.decode_ms, r.infer_ms, name, j.v.score_left, j.v.score_right);
            }
        }
    }

private:
    static const size_t kMaxQueue = 8;

    // The worker is the only user of its pipeline, so the control is applied here, when it changes.
    void apply_control() {
        bool receive = false;
        Blinker analyse = Blinker::None;
        input_.control(receive, analyse);
        if (have_control_ && receive == receive_ && analyse == analyse_) return;
        have_control_ = true;
        receive_ = receive;
        analyse_ = analyse;
        pipe_.set_control(receive, analyse);
    }

    Pipeline &pipe_;
    InputState &input_;
    PairCombiner &combiner_;
    int pair_;
    int cpu_;
    std::mutex m_;
    std::condition_variable cv_;
    std::deque<PictureJob> q_;
    unsigned long dropped_ = 0;
    bool have_control_ = false;
    bool receive_ = false;
    Blinker analyse_ = Blinker::None;
};

// The camera's H.264 packets are split into pictures. A picture of a recorder pair (SEI tag 9 or 10) means
// the camera is there and goes to the worker. Other pictures are not the recorder's view and count for nothing.
struct CameraFeed {
    RtpH264 rtp;                        // the AVB packets are RTP (H.264, RFC 6184)
    std::vector<uint8_t> annexb;        // their NAL units, Annex B, for the splitter
    AnnexBStream stream;
    InputState *input = nullptr;
    PictureWorker *workers[2] = {nullptr, nullptr};   // 0.1.28: rear pair (9), side pair (10)
    unsigned long packets = 0, pictures = 0, recorder = 0;
    bool flowing = false;   // set on the first packet from the bridge
    bool sps_logged = false;
};

void on_camera_bytes(void *user, const uint8_t *data, uint32_t size) {
    CameraFeed *f = static_cast<CameraFeed *>(user);
    ++f->packets;
    f->input->note_packet(now_s());
    f->annexb.clear();
    const bool rtp = f->rtp.feed(data, size, f->annexb);
    const uint8_t *in = rtp ? f->annexb.data() : data;   // a packet that is not RTP is taken as Annex B
    const size_t inn = rtp ? f->annexb.size() : size;
    if (!f->sps_logged) {   // the stream's size and rate, once, from its SPS (log only)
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
        if (!pair) continue;
        ++f->recorder;
        const double t = now_s();
        f->input->note_picture(t);
        PictureWorker *w = f->workers[p.tag == 9 ? 0 : 1];
        if (w) w->push({p.tag, t, static_cast<size_t>(f->pictures), std::vector<uint8_t>(p.annexb)});
    }
}

}  // namespace

int main(int argc, char **argv) {
    std::string status_path = "/dev/shm/lane-camera-sidecar/ctl.sock";
    std::string cmd_path = "/dev/shm/lane-camera-sidecar/cmd.sock";
    std::string avb_stream = "media_transport.avb_streaming.1";
    std::string model_dir;   // 0.1.22: not used (the detector is off); accepted for old service files
    bool use_avb = true;
    bool keep_loop_filter = false;   // 0.1.23: --keep-loop-filter decodes with the deblocking filter (A/B)
    (void)keep_loop_filter;          // used by the FFmpeg decoder (LCS_FFMPEG) only
    int cpu_rear = 1, cpu_side = 2;  // 0.1.28: the CPU of each pair's worker thread (-1 = not pinned)
    std::string event_path = "/dev/shm/lane-camera-sidecar/event.sock";   // 0.1.31: pushed status and log lines
    for (int i = 1; i < argc; ++i) {
        if (!std::strcmp(argv[i], "--socket") && i + 1 < argc) status_path = argv[++i];
        else if (!std::strcmp(argv[i], "--cmd") && i + 1 < argc) cmd_path = argv[++i];
        else if (!std::strcmp(argv[i], "--avb") && i + 1 < argc) avb_stream = argv[++i];
        else if (!std::strcmp(argv[i], "--model") && i + 1 < argc) model_dir = argv[++i];
        else if (!std::strcmp(argv[i], "--no-avb")) use_avb = false;
        else if (!std::strcmp(argv[i], "--keep-loop-filter")) keep_loop_filter = true;
        else if (!std::strcmp(argv[i], "--event") && i + 1 < argc) event_path = argv[++i];
        else if (!std::strcmp(argv[i], "--cpu-rear") && i + 1 < argc) cpu_rear = std::atoi(argv[++i]);
        else if (!std::strcmp(argv[i], "--cpu-side") && i + 1 < argc) cpu_side = std::atoi(argv[++i]);
        else return 2;
    }

    // the sidecar's log lines are kept for the status socket's "log" request, from the first line on (0.1.21)
    log_tap().start();
    // 0.1.31: each log line is pushed to the event clients as it is written
    log_tap().set_listener([](const std::string &l) { event_send("log\t" + l + "\n"); });

    // a write to a closed client must return EPIPE, not kill the process
    std::signal(SIGPIPE, SIG_IGN);

    std::unique_ptr<FrameDecoder> decoder[2];   // 0.1.28: one decoder per recorder pair (rear 9, side 10)
    for (int p = 0; p < 2; ++p) decoder[p].reset(new NullFrameDecoder());
    std::unique_ptr<Inferencer> engine(new NullInferencer());   // 0.1.22: the motion check does not use it
#ifdef LCS_FFMPEG
    for (int p = 0; p < 2; ++p) {
        std::unique_ptr<FfFrameDecoder> ff(new FfFrameDecoder());
        std::string err;
        if (ff->open(&err, !keep_loop_filter, true)) decoder[p] = std::move(ff);
        else std::fprintf(stderr, "decoder %d: %s\n", p, err.c_str());
    }
#endif

    InputState input;
    StatusNotifier notifier(input);
    g_notifier = &notifier;
    std::thread([&notifier]() { notifier.run(); }).detach();
    AvbSource avb;
    CameraFeed feed;
    feed.input = &input;

    LogicConfig cfg;   // the pair tags are fixed: rear 9, side 10 (lane_logic.h)
    PairCombiner combiner;
    Pipeline pipe_rear(cfg, *decoder[0], *engine, true);   // motion check (0.1.22), rear pair only (0.1.28)
    Pipeline pipe_side(cfg, *decoder[1], *engine, true);   // side pair only
    pipe_rear.set_pair(9);
    pipe_side.set_pair(10);
    PictureWorker worker_rear(pipe_rear, input, combiner, 0, cpu_rear);
    PictureWorker worker_side(pipe_side, input, combiner, 1, cpu_side);
    feed.workers[0] = &worker_rear;
    feed.workers[1] = &worker_side;
    std::thread wr([&worker_rear]() { worker_rear.run(); });
    std::thread ws([&worker_side]() { worker_side.run(); });
    wr.detach();
    ws.detach();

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
            if (line.compare(0, 6, "speed\t") == 0) {   // the car speed from the UI app (0.1.22)
                double kmh = -1.0;
                parse_speed(line, kmh);
                input.set_speed(kmh, now_s());
                if (g_notifier) g_notifier->kick();
                return std::string("ok\n");
            }
            bool receive = false;
            Blinker analyse = Blinker::None;
            if (!parse_set(line, receive, analyse)) return std::string("err\tbad command\n");
            input.update(receive, analyse, now_s());
            if (g_notifier) g_notifier->kick();
            return std::string("ok\n");
        });
        std::_Exit(rc ? rc : 1);
    });
    cmd.detach();
    std::thread([&input, event_path]() {
        int rc = serve_events(event_path, [&input]() {
            std::string out = format_status(input.status(now_s()));
            const std::string logs = log_tap().dump(200);
            size_t p = 0;
            for (size_t e; (e = logs.find('\n', p)) != std::string::npos; p = e + 1) out += "log\t" + logs.substr(p, e - p) + "\n";
            return out;
        });
        std::_Exit(rc ? rc : 1);
    }).detach();
    int rc = serve_status(status_path, [&input](const std::string &request) {
        if (request.compare(0, 3, "log") == 0) return log_tap().dump(200);
        return format_status(input.status(now_s()));
    });
    std::_Exit(rc ? rc : 1);
}
