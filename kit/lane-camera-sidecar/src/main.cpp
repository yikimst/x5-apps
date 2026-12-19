// SPDX-License-Identifier: GPL-3.0-or-later
// 0.1.46: rear check: the minimum box height is 0.06 of the half (29 rows, was 0.10): farther vehicles count.
// 0.1.49: rear zones (DetectRule::zone_left, zone_right) extended to the frame edges; the right one is mirrored for the left.
// 0.1.49: side zones (DetectRule::side_zone_left, side_zone_right) replace the side band; the left one is mirrored.
// 0.1.48: the UI app sends the car's local offset ("tz" line, minutes); the log and status times use it.
// 0.1.47: log and status times in America/Los_Angeles (POSIX TZ rule with daylight saving).
// 0.1.45: the sampling rate (5, 3 or 2 fps per recorder pair) is set by the UI app ("fps" line on the command socket),
// kept in a file (--fps-file) and loaded again at the next start.
// 0.1.44: --bench-live N: the workers decode and infer on the live rolling stream as if a request were on, N samples
// per pair, print the statistics and exit (benchmark on the unit; no UI needed).
// 0.1.43: per-sample decode and inference timing printed to stderr every 50 samples (avg and max per window); removed in 0.1.97.
// 0.1.107: SIGTERM / SIGINT (systemd stop, suspend) end the main loop; the AVB receiver is stopped with a 1 s bound
// (shutdown_stop.h) and the process exits at once. The service's TimeoutStopSec is 3 s.
// lane-camera-sidecar 0.1.42: threads get a 1 MB stack by default (was 8 MB); with the page lock the stacks were resident in full.
// 0.1.41: the default model folder is found next to the executable (the unit starts in / and found no model).
// 0.1.40: the decoded picture and the detector's input and output buffers are reused (no allocation per sample).
// 0.1.38: one shared ncnn model for both pair detectors; malloc arenas limited to 2 (0.1.37 below).
// 0.1.37: camera (AVB) -> every third picture of each recorder pair (5 fps) -> one worker thread per
// pair (own decoder and own YOLO11n INT8 320x160 detector, pinned to its own CPU: rear pair 9 checks the rear camera,
// side pair 10 checks the signalled side) -> results to the main thread, which decides the warning and pushes the
// status to the UI.
// The UI app sends the control on a command socket: "set" (receive on/off, side to check) and "speed" (the car speed,
// km/h or na). On a request the workers first work the last 1 s of samples, then every new sample (0.2 s).
// The status socket answers the state (protocol v1); the event socket pushes the status and the log.
//   lane-camera-sidecar [--socket PATH] [--cmd PATH] [--event PATH] [--avb STREAM] [--no-avb] [--model DIR]
//                       [--bench-live N]
//     status  default /dev/shm/lane-camera-sidecar/ctl.sock
//     command default /dev/shm/lane-camera-sidecar/cmd.sock
// 0.1.36: the motion check (0.1.22..0.1.35) is no longer in the run path; its sources stay in src/ (not built).
#include <malloc.h>
#include <ctime>
#include <atomic>
#include <cerrno>
#include <pthread.h>
#include <unistd.h>
#include <chrono>
#include <condition_variable>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "au_stream.h"
#include "avb_source.h"
#include "shutdown_stop.h"
#include "detect_inferencer.h"
#include "frame_decoder.h"
#include "input_state.h"
#include "lane_logic.h"
#include "log_tap.h"
#include "rtp_h264.h"
#include "sps.h"
#include "status.h"
#include "status_server.h"
#include "yolo_worker.h"
#include "runtime_detector.h"
#ifdef LCS_MSDK
#include "msdk_decoder.h"
#endif
#ifdef LCS_FFMPEG
#include "ff_frame_decoder.h"
#endif
#ifdef LCS_NCNN
#include "ncnn_detector.h"
#endif

namespace {

double now_s() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// Used where the decoder or the detector is not built (host build): nothing is decoded, nothing is found.
class NullFrameDecoder : public FrameDecoder {
public:
    bool decode(const std::vector<uint8_t> &, Frame &) override { return false; }
};

class NullDetector : public Detector {
public:
    std::vector<Detection> detect(const std::vector<float> &, int, int) override { return {}; }
};

// The warning decision (main thread): a hit of either pair's check on the signalled side warns for kHitHoldS.
constexpr double kHitHoldS = 1.0;

class Judge {
public:
    // one result from a worker; returns the status to show for it
    void add(const SampleResult &r) {
        ++results_;
        if (r.hit) {
            hit_t_[r.pair] = r.t_s;
            hit_score_[r.pair] = r.score;
        }
        if (!r.decoded) ++undecoded_;
        last_side_ = r.side;
        if (r.hit) ++hits_;
    }
    bool warn(double now_t, double &score) const {
        bool w = false;
        score = 0.0;
        for (int p = 0; p < 2; ++p) {
            if (hit_t_[p] >= 0.0 && now_t - hit_t_[p] <= kHitHoldS) {
                w = true;
                if (hit_score_[p] > score) score = hit_score_[p];
            }
        }
        return w;
    }
    unsigned long results() const { return results_; }
    unsigned long hits() const { return hits_; }
    unsigned long undecoded() const { return undecoded_; }
    Blinker side() const { return last_side_; }

private:
    double hit_t_[2] = {-1.0, -1.0};
    double hit_score_[2] = {0.0, 0.0};
    unsigned long results_ = 0, hits_ = 0, undecoded_ = 0;
    Blinker last_side_ = Blinker::None;
};

// 0.1.31: the status goes to the UI on the event socket as soon as it changes (pushed, never polled by the UI).
// 0.1.61: the status line also carries the decoder and the model (fields 13 and 14), read from the workers' state
SidecarStatus with_worker_state(SidecarStatus s) {
    s.decoder = decoder_status_text();
    s.model = model_status_text();
    return s;
}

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
            const std::string line = format_status(with_worker_state(input_.status(now_s())));
            if (line != last) {
                event_send(line, 0);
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

void kick_status() {
    if (g_notifier) g_notifier->kick();
}

// 0.1.45: the sampling rate per recorder pair. The camera sends 15 pictures per second per pair; a sample is taken
// each time a credit of fps is added per picture reaches 15, so 5 gives every third picture, 3 every fifth, 2 every
// 7th or 8th (the average is exact). The rate is saved as one line "fps=N".
const int kPicturesPerS = 15;

bool valid_fps(int v) { return v == 5 || v == 4 || v == 3 || v == 2; }

int load_fps(const std::string &path) {
    FILE *f = std::fopen(path.c_str(), "r");
    if (!f) return 3;   // 0.1.45: no saved setting: 3 fps
    char line[64] = {0};
    int v = 3;
    if (std::fgets(line, sizeof line, f)) {
        int n = 0;
        if (std::sscanf(line, "fps=%d", &n) == 1 && valid_fps(n)) v = n;
    }
    std::fclose(f);
    return v;
}

bool save_fps(const std::string &path, int v) {
    const std::string tmp = path + ".tmp";
    FILE *f = std::fopen(tmp.c_str(), "w");
    if (!f) return false;
    const bool ok = std::fprintf(f, "fps=%d\n", v) > 0 && std::fflush(f) == 0 && fsync(fileno(f)) == 0;
    std::fclose(f);
    return ok && std::rename(tmp.c_str(), path.c_str()) == 0;
}

// The camera's H.264 packets are split into pictures. A picture of a recorder pair (SEI tag 9 or 10) means
// the camera is there; every kSampleEvery-th picture of each pair goes to that pair's worker (5 fps).
struct CameraFeed {
    RtpH264 rtp;                        // the AVB packets are RTP (H.264, RFC 6184)
    std::vector<uint8_t> annexb;        // their NAL units, Annex B, for the splitter
    AnnexBStream stream;
    InputState *input = nullptr;
    YoloPairWorker *workers[2] = {nullptr, nullptr};   // rear pair (9), side pair (10)
    unsigned long pair_count[2] = {0, 0};
    std::atomic<int> fps{3};   // 0.1.45: samples per second per recorder pair (5, 3 or 2)
    int credit[2] = {0, 0};    // 0.1.45: fps is added per picture; a sample when it reaches kPicturesPerS
    unsigned long packets = 0, pictures = 0, recorder = 0;
    unsigned long damaged = 0;   // 0.1.59: pictures dropped because a packet was lost
    bool sps_logged = false;
};

// 0.1.105: the workers wait without a timer; every change they must see (request, model, runtime, engine, app connection)
// wakes them. The command thread calls this.
static void wake_workers(CameraFeed &f) {
    for (YoloPairWorker *w : f.workers)
        if (w) w->wake();
}

void on_camera_bytes(void *user, const uint8_t *data, uint32_t size) {
    CameraFeed *f = static_cast<CameraFeed *>(user);
    ++f->packets;
    f->input->note_packet(now_s());
    f->annexb.clear();
    const bool rtp = f->rtp.feed(data, size, f->annexb);
    if (f->rtp.take_loss()) {   // 0.1.59: a packet is missing: the picture being built is damaged, so it is dropped
        f->stream.drop_picture();
        if (f->damaged++ % 50 == 0)
            std::fprintf(stderr, "camera: packet lost (%lu missing so far), damaged picture dropped (%lu so far), %lu NAL unit(s) cut\n",
                         f->rtp.lost(), f->damaged, f->rtp.discarded());
    }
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
        const int k = p.tag == 9 ? 0 : 1;
        f->pair_count[k]++;
        f->input->note_picture(now_s());
        f->credit[k] += f->fps.load();
        if (f->credit[k] < kPicturesPerS) continue;   // a sample each time the credit reaches 15
        f->credit[k] -= kPicturesPerS;
        if (YoloPairWorker *w = f->workers[k]) w->push({now_s(), static_cast<size_t>(f->pictures), p.annexb});
    }
}

}  // namespace

// 0.1.107: the stop request. The handler only sets the flag (the one thing a signal handler may do here); the main loop
// checks it at least every 200 ms (its pop timeout) and then stops the AVB receiver with a bound.
static std::atomic<bool> g_stop{false};
static void on_stop_signal(int) { g_stop.store(true); }
static const int kStopWaitMs = 1000;   // the AVB stop may take this long; the service allows 3 s in all

// 0.1.107: the stop path: the AVB receiver is stopped for at most kStopWaitMs, then the process ends with _Exit (no
// static destructors, and no waiting for the detached worker and server threads). A stop that did not finish is logged.
[[noreturn]] static void stop_and_exit(AvbSource &avb) {
    const bool released = shutdown_stop::stop_bounded([&avb]() { avb.stop(); }, kStopWaitMs);
    std::fprintf(stderr, "stop: AVB receiver %s, exiting\n", released ? "released" : "NOT released within 1 s");
    std::fflush(stderr);
    std::_Exit(0);
}

int main(int argc, char **argv) {
    // 0.1.47: the log and status times are America/Los_Angeles (the unit's clock zone is UTC). The POSIX rule has the US
    // daylight saving dates (second Sunday of March to first Sunday of November), so no zoneinfo file is needed.
    setenv("TZ", "PST8PDT,M3.2.0,M11.1.0", 1);
    tzset();
#if defined(__GLIBC__)
    // 0.1.38: glibc gives each thread its own malloc arena; two arenas are enough for this process (its threads
    // allocate in turn), which keeps the freed blocks of the workers from piling up in more arenas.
    mallopt(M_ARENA_MAX, 2);
#endif
    // 0.1.42: every thread created from now on (std::thread uses the default attributes) gets a 1 MB stack instead of 8 MB.
    // The stack used to be resident in full under the page lock, so the default was 8 MB of RAM per thread. 1 MB is far
    // above what the threads use (no deep recursion). If setting it fails, the default stays and the sidecar goes on.
    {
        pthread_attr_t attr;
        if (pthread_attr_init(&attr) == 0 && pthread_attr_setstacksize(&attr, 1u << 20) == 0 && pthread_setattr_default_np(&attr) != 0)
            std::fprintf(stderr, "thread stack size: default kept (pthread_setattr_default_np failed)\n");
        pthread_attr_destroy(&attr);
    }
    // No page lock (mlockall removed): the kernel pages memory as usual, so untouched pages are not resident.
    std::string status_path = "/dev/shm/lane-camera-sidecar/ctl.sock";
    std::string cmd_path = "/dev/shm/lane-camera-sidecar/cmd.sock";
    std::string event_path = "/dev/shm/lane-camera-sidecar/event.sock";   // pushed status lines (0.1.71: status only)
    std::string log_path = "/dev/shm/lane-camera-sidecar/log.sock";       // pushed log lines (0.1.71)
    std::string fps_path = "/var/opt/public/oap/oap_12234/data/lane_camera_sidecar.conf";   // 0.1.45: the saved sampling rate
    std::string runtime_path = "/var/opt/public/oap/oap_12234/data/lane_camera_sidecar_runtime.conf";   // 0.1.81: the saved runtime
    std::string avb_stream = "media_transport.avb_streaming.1";
    std::string model_dir = "models/yolo11n_320x160_int8roi160_ncnn";   // the detector model (ncnn folder), relative to the executable
    bool model_given = false;   // 0.1.41: --model was passed (then the path is used as it is)
    bool use_avb = true;
    for (int i = 1; i < argc; ++i) {
        if (!std::strcmp(argv[i], "--socket") && i + 1 < argc) status_path = argv[++i];
        else if (!std::strcmp(argv[i], "--cmd") && i + 1 < argc) cmd_path = argv[++i];
        else if (!std::strcmp(argv[i], "--event") && i + 1 < argc) event_path = argv[++i];
        else if (!std::strcmp(argv[i], "--avb") && i + 1 < argc) avb_stream = argv[++i];
        else if (!std::strcmp(argv[i], "--model") && i + 1 < argc) { model_dir = argv[++i]; model_given = true; }
        else if (!std::strcmp(argv[i], "--no-avb")) use_avb = false;
        else if (!std::strcmp(argv[i], "--fps-file") && i + 1 < argc) fps_path = argv[++i];
        else if (!std::strcmp(argv[i], "--runtime-file") && i + 1 < argc) runtime_path = argv[++i];
        else if (!std::strcmp(argv[i], "--bench-live") && i + 1 < argc) g_bench_live = std::strtoul(argv[++i], nullptr, 10);
        else return 2;
    }
    // 0.1.41: the unit starts the sidecar in / (no WorkingDirectory), so a relative default found no model on the car.
    // The default is the folder next to the executable (current/models/...), as installed by component.json.
    if (!model_given && model_dir.compare(0, 1, "/") != 0) {
        char exe[4096];
        const ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
        if (n > 0) {
            exe[n] = '\0';
            const std::string self(exe);
            const size_t slash = self.rfind('/');
            if (slash != std::string::npos) model_dir = self.substr(0, slash + 1) + model_dir;
        }
    }

    // the sidecar's log lines are kept for the status socket's "log" request, from the first line on (0.1.21)
    log_tap().start();
    // 0.1.31: each log line is pushed to the event clients as it is written
    log_tap().set_listener([](const std::string &l) { event_send("log\t" + l + "\n", 1); });   // 0.1.71: the log channel
    // a write to a closed client must return EPIPE, not kill the process
    std::signal(SIGPIPE, SIG_IGN);
    std::signal(SIGTERM, on_stop_signal);   // 0.1.107
    std::signal(SIGINT, on_stop_signal);

    InputState input;
    StatusNotifier notifier(input);
    g_notifier = &notifier;
    std::thread([&notifier]() { notifier.run(); }).detach();

    // one decoder of each kind and one detector per worker (each is used by one thread only). 0.1.57: both decoders when
    // built: the Intel Media SDK (GPU, 0.1.50) and FFmpeg (software); the UI's H/W GPU decoder setting picks one.
    std::unique_ptr<FrameDecoder> hw_dec[2], sw_dec[2];
#ifdef LCS_MSDK
    for (int p = 0; p < 2; ++p) {
        std::unique_ptr<MsdkFrameDecoder> md(new MsdkFrameDecoder());
        std::string err;
        if (md->open(&err)) hw_dec[p] = std::move(md);
        else std::fprintf(stderr, "decoder %d (GPU): %s\n", p, err.c_str());
    }
#endif
#ifdef LCS_FFMPEG
    for (int p = 0; p < 2; ++p) {
        std::unique_ptr<FfFrameDecoder> ff(new FfFrameDecoder());
        std::string err;
        if (ff->open(&err, true, false)) sw_dec[p] = std::move(ff);   // colour: the detector reads the chroma planes
        else std::fprintf(stderr, "decoder %d (software): %s\n", p, err.c_str());
    }
#endif
    // 0.1.61: which decoders opened, in the log (the UI's decoder setting then shows its effect there)
    set_decoder_available(hw_dec[0] && hw_dec[1], sw_dec[0] && sw_dec[1]);
    // 0.1.60: the folder of the model folders (the default's parent), where the UI's INT8 / FP16 / FP32 choice is found
    {
        const size_t slash = model_dir.find_last_of('/');
        set_model_root(slash == std::string::npos ? std::string() : model_dir.substr(0, slash + 1));
    }
    // 0.1.81: the saved runtime choice, applied before the workers start (the UI sends a choice only when it changes)
    set_runtime_file(runtime_path);
    {
        std::string err;
        if (!restore_runtime(&err) && !err.empty()) std::fprintf(stderr, "runtime: saved choice not used: %s\n", err.c_str());
    }
    // 0.1.80: each pair's detector is a RuntimeDetector: its ncnn detector (when ncnn opened) and, in a build with
    // LCS_OPENVINO, its OpenVINO detector (created on the UI's first switch to it). The worker switches between them.
    std::unique_ptr<Detector> ncnn_det[2];
#ifdef LCS_NCNN
    // 0.1.38: the model is loaded once; the second detector shares its weights (the first one owns them)
    NcnnDetector *model_owner = nullptr;
    for (int p = 0; p < 2; ++p) {
        std::unique_ptr<NcnnDetector> nd(new NcnnDetector());
        std::string err;
        // the ROI input: 320 wide, rows 160..480 of each half, 160 high (0.1.79)
        const bool ok = model_owner ? nd->open_shared(*model_owner, 320, 160, 0.25f, 0.45f, &err)
                                    : nd->open(model_dir, 320, 160, 0.25f, 0.45f, 1, &err);
        if (ok) {
            if (!model_owner) model_owner = nd.get();
            ncnn_det[p] = std::move(nd);
        } else {
            std::fprintf(stderr, "detector %d: %s (model %s)\n", p, err.c_str(), model_dir.c_str());
        }
    }
#endif
    std::unique_ptr<Detector> detector[2];
    for (int p = 0; p < 2; ++p) detector[p].reset(new RuntimeDetector(ncnn_det[p].get(), 320, 160, 0.25f, 0.45f));
    DetectRule rule;
    rule.input_h = 160;
    rule.roi_r0 = 160;   // 0.1.79: rows 160-480 of the half, 2x uniform (320x240) then the lower 160 rows; no distortion
    rule.roi_r1 = 480;
    DetectInferencer engine_rear(*detector[0], 320, 0.25f, 0.45f, rule);
    DetectInferencer engine_side(*detector[1], 320, 0.25f, 0.45f, rule);

    ResultQueue results;
    YoloPairWorker worker_rear(0, hw_dec[0].get(), sw_dec[0].get(), engine_rear, input, results);
    YoloPairWorker worker_side(1, hw_dec[1].get(), sw_dec[1].get(), engine_side, input, results);
    CameraFeed feed;
    feed.fps = load_fps(fps_path);
    std::fprintf(stderr, "sampling: %d fps per pair (%s)\n", feed.fps.load(), fps_path.c_str());
    feed.input = &input;
    feed.workers[0] = &worker_rear;
    feed.workers[1] = &worker_side;
    std::thread wr([&worker_rear]() { worker_rear.run(); });
    std::thread ws([&worker_side]() { worker_side.run(); });
    wr.detach();
    ws.detach();

    AvbSource avb;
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

    // The command, event and status servers run for the life of the process. If one stops, exit at once so
    // systemd restarts it (the server threads never return).
    set_command_client_hook([&input, &feed](bool up) { input.set_app_connected(up); wake_workers(feed); });   // 0.1.126, 0.1.105
    std::thread cmd([&input, &feed, &fps_path, cmd_path]() {
        int rc = serve_commands(cmd_path, [&input, &feed, &fps_path](const std::string &line) {
            if (line.compare(0, 3, "tz\t") == 0) {   // 0.1.48: the car's local offset in minutes (east positive, DST included)
                static long last_tz = 1000000;
                const long m = std::atol(line.c_str() + 3);
                if (m < -840 || m > 840) return std::string("err\ttz offset out of range\n");
                if (m != last_tz) {
                    last_tz = m;
                    const long p = -m;   // POSIX offset: positive = west of Greenwich
                    const long a = p < 0 ? -p : p;
                    char tz[32];
                    std::snprintf(tz, sizeof tz, p < 0 ? "LCS-%ld:%02ld" : "LCS%ld:%02ld", a / 60, a % 60);
                    setenv("TZ", tz, 1);
                    tzset();
                    std::fprintf(stderr, "time zone from the car: %+ld min from UTC\n", m);
                }
                return std::string("ok\n");
            }
            if (line.compare(0, 4, "fps\t") == 0) {   // 0.1.45: the sampling rate from the UI app (5, 3 or 2 fps per pair)
                const int v = std::atoi(line.c_str() + 4);
                if (!valid_fps(v)) return std::string("err\tfps must be 5, 4, 3 or 2\n");
                if (v != feed.fps.load()) {   // saved only on a change (the app repeats the value now and then)
                    feed.fps = v;
                    std::fprintf(stderr, "sampling: %d fps per pair (saved)\n", v);
                    if (!save_fps(fps_path, v)) std::fprintf(stderr, "sampling: could not save to %s\n", fps_path.c_str());
                }
                return std::string("ok\n");
            }
            if (line.compare(0, 8, "decoder\t") == 0) {   // the UI's H/W GPU decoder setting: 1 = GPU, 0 = software
                set_decoder_hw(line.size() > 8 && line[8] == '1');
                wake_workers(feed);   // 0.1.105
                return std::string("ok\n");
            }
            if (line.compare(0, 6, "model\t") == 0) {   // 0.1.60: the UI's detection model (int8, fp16 or fp32)
                std::string err;
                if (!set_model_choice(line.substr(6), &err)) return std::string("err\t" + err + "\n");
                wake_workers(feed);   // 0.1.105
                kick_status();   // 0.1.91: push the new model to the status line
                return std::string("ok\n");
            }
            if (line.compare(0, 13, "runtime_clear") == 0) {   // 0.1.84: the UI's "clear model" setting
                std::string err;
                if (!clear_runtime(&err)) return std::string("err\t" + err + "\n");
                wake_workers(feed);   // 0.1.105
                kick_status();   // 0.1.91: push the new model to the status line
                return std::string("ok\n");
            }
            if (line.compare(0, 8, "runtime\t") == 0) {   // 0.1.80: the UI's runtime (ncnn-int8, ov-int8, ov-fp32, ...)
                std::string err;
                if (!set_runtime_choice(line.substr(8), &err)) return std::string("err\t" + err + "\n");
                wake_workers(feed);   // 0.1.105
                kick_status();   // 0.1.91: push the new model to the status line
                return std::string("ok\n");
            }
            if (line.compare(0, 7, "engine\t") == 0) {   // 0.1.77: the UI's inference engine (ncnn or openvino)
                std::string err;
                if (!set_engine_choice(line.substr(7), &err)) return std::string("err\t" + err + "\n");
                wake_workers(feed);   // 0.1.105
                kick_status();   // 0.1.91: push the new model to the status line
                return std::string("ok\n");
            }
            if (line.compare(0, 6, "speed\t") == 0) {   // the car speed from the UI app (kept for the status line)
                double kmh = -1.0;
                parse_speed(line, kmh);
                input.set_speed(kmh, now_s());
                kick_status();
                return std::string("ok\n");
            }
            bool receive = false;
            Blinker analyse = Blinker::None;
            if (!parse_set(line, receive, analyse)) return std::string("err\tbad command\n");
            input.update(receive, analyse, now_s());
            wake_workers(feed);   // 0.1.105: the worker applies the new request at once
            kick_status();
            return std::string("ok\n");
        });
        std::_Exit(rc ? rc : 1);
    });
    cmd.detach();
    std::thread([&input, event_path]() {
        int rc = serve_events(event_path, [&input]() {
            return format_status(with_worker_state(input.status(now_s())));
        }, 0);
        std::_Exit(rc ? rc : 1);
    }).detach();
    // 0.1.71: the log lines on their own socket: the newest 200 at connect, then each line as it is written
    std::thread([log_path]() {
        int rc = serve_events(log_path, []() {
            std::string out;
            const std::string logs = log_tap().dump(200);
            size_t p = 0;
            for (size_t e; (e = logs.find('\n', p)) != std::string::npos; p = e + 1) out += "log\t" + logs.substr(p, e - p) + "\n";
            return out;
        }, 1);
        std::_Exit(rc ? rc : 1);
    }).detach();
    std::thread([&input, status_path]() {
        int rc = serve_status(status_path, [&input](const std::string &request) {
            if (request.compare(0, 3, "log") == 0) return log_tap().dump(200);
            return format_status(with_worker_state(input.status(now_s())));
        });
        std::_Exit(rc ? rc : 1);
    }).detach();

    // The main thread judges: each worker result gives the warning (a hit within kHitHoldS), the status and the log.
    Judge judge;
    unsigned long analysed = 0;
    double last_log_s = -1.0;
    bool last_warn = false;
    for (;;) {
        if (g_stop.load()) break;   // 0.1.107
        SampleResult r;
        if (!results.pop(r, 200)) continue;
        judge.add(r);
        ++analysed;
        double score = 0.0;
        const bool warn = judge.warn(r.t_s, score);
        input.set_result(Phase::Ready, true, warn, true, score, now_s());
        kick_status();
        char text[200];
        std::snprintf(text, sizeof text, "#%lu %s, %s %s, score %.2f, decode %.0f ms, infer %.1f ms",
                      analysed, warn ? "WARN" : "clear", r.pair == 0 ? "rear" : "side", r.hit ? "hit" : "-",
                      r.score, r.decode_ms, r.infer_ms);
        input.set_analysis(text);
        if (r.hit || warn != last_warn || r.t_s - last_log_s >= 1.0) {   // the log: changes, hits, and once a second
            last_warn = warn;
            last_log_s = r.t_s;
            // 0.1.69: a picture that FFmpeg gave after the GPU failed also says why the GPU failed
            const std::string dec_txt = r.decoded ? (r.gpu_why.empty() ? std::string("ok") : "ok, GPU: " + r.gpu_why)
                                                  : "no picture, " + r.why;
            std::fprintf(stderr, "%s analysis %lu: %s, %s hit %d, score %.2f, decode %.0f ms (%s), infer %.1f ms, side %s\n",
                         r.decoder, analysed, warn ? "WARN" : "clear", r.pair == 0 ? "rear" : "side", r.hit ? 1 : 0, r.score,
                         r.decode_ms, dec_txt.c_str(), r.infer_ms,
                         r.side == Blinker::Left ? "left" : (r.side == Blinker::Right ? "right" : "none"));
        }
    }
    stop_and_exit(avb);   // 0.1.107
}
