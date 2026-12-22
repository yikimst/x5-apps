// lane-camera-control native core (the car's camera, decode and inference). Same pipeline as lane-camera-sidecar's main
// (AVB join with retry, RTP to Annex B, sampling of the SEI-tagged pictures, one worker per pair, the judge), but
// without the sidecar's sockets: the addon drives it through core.h and it reports by the two callbacks.
// The sidecar's CameraFeed, on_camera_bytes and Judge are copied here (they are in main.cpp's anonymous namespace).
#include "core.h"
#include "camera_link.h"

#include "au_stream.h"
#include "avb_source.h"
#include "detect_inferencer.h"
#include "frame_decoder.h"
#include "input_state.h"
#include "lane_logic.h"
#include "rtp_h264.h"
#include "runtime_detector.h"
#include "sps.h"
#include "status.h"
#include "yolo_worker.h"
#ifdef LCS_MSDK
#include "msdk_decoder.h"
#endif
#ifdef LCS_FFMPEG
#include "ff_frame_decoder.h"
#endif
#ifdef LCS_NCNN
#include "ncnn_detector.h"
#endif

#include <atomic>
#include <chrono>
#include <cstdio>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {

const char *kStream = "media_transport.avb_streaming.1";
const int kPicturesPerS = 15;
constexpr double kHitHoldS = 1.0;

double now_s() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

int64_t now_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

std::string json_escape(const std::string &s) {
    std::string o;
    for (char c : s) {
        if (c == '"' || c == '\\') { o += '\\'; o += c; }
        else if (c == '\n') o += "\\n";
        else o += c;
    }
    return o;
}

// The warning decision: a hit of either pair's check warns for kHitHoldS.
class Judge {
public:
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

private:
    double hit_t_[2] = {-1.0, -1.0};
    double hit_score_[2] = {0.0, 0.0};
    unsigned long results_ = 0, hits_ = 0, undecoded_ = 0;
    Blinker last_side_ = Blinker::None;
};

// Sampling: each picture adds fps credit; a sample is taken each time the credit reaches kPicturesPerS.
struct Feed {
    RtpH264 rtp;
    std::vector<uint8_t> annexb;
    AnnexBStream stream;
    InputState *input = nullptr;
    YoloPairWorker *workers[2] = {nullptr, nullptr};
    std::atomic<int> fps{3};
    int credit[2] = {0, 0};
    unsigned long damaged = 0;
    bool sps_logged = false;
    size_t pictures = 0;
    CameraLink *link = nullptr;   // guarded by link_m
    std::mutex *link_m = nullptr;
};

void on_camera_bytes(void *user, const uint8_t *data, uint32_t size) {
    Feed *f = static_cast<Feed *>(user);
    const double t = now_s();
    f->input->note_packet(t);
    {
        std::lock_guard<std::mutex> g(*f->link_m);
        f->link->on_packet(now_ms());
    }
    f->annexb.clear();
    const bool rtp = f->rtp.feed(data, size, f->annexb);
    if (f->rtp.take_loss()) {
        f->stream.drop_picture();
        if (f->damaged++ % 50 == 0)
            std::fprintf(stderr, "camera: packet lost, damaged picture dropped (%lu so far)\n", f->damaged);
    }
    const uint8_t *in = rtp ? f->annexb.data() : data;
    const size_t inn = rtp ? f->annexb.size() : size;
    if (!f->sps_logged) {
        SpsInfo s;
        if (find_sps(in, inn, s)) {
            f->sps_logged = true;
            std::fprintf(stderr, "camera stream: H.264 profile %d, level %d.%d, %dx%d\n", s.profile, s.level / 10,
                         s.level % 10, s.width, s.height);
        }
    }
    for (const StreamPicture &p : f->stream.feed(in, inn)) {
        // 0.1.57: rear pictures (tag 9) are not received: the rear inference is off
        // ++f->pictures;
        // const bool pair = p.tag == 9 || p.tag == 10;
        // if (!pair) continue;
        // const int k = p.tag == 9 ? 0 : 1;
        if (p.tag != 10) continue;   // the side pair only
        ++f->pictures;
        const int k = 1;
        f->input->note_picture(now_s());
        f->credit[k] += f->fps.load();
        if (f->credit[k] < kPicturesPerS) continue;
        f->credit[k] -= kPicturesPerS;
        if (YoloPairWorker *w = f->workers[k]) w->push({now_s(), f->pictures, p.annexb});
    }
}

// 0.1.49: the runtime name (ncnn-int8, ov-fp32, ...) for an engine and a model folder; set_model and start use it.
bool runtime_key_of(const std::string &dir, const std::string &engine, std::string *key, std::string *err) {
    std::string k;
    if (engine == "ncnn") k = "ncnn-";
    else if (engine == "openvino") k = "ov-";
    else { if (err) *err = "unknown engine " + engine; return false; }
    if (dir.find("int8") != std::string::npos) k += "int8";
    else if (dir.find("fp16") != std::string::npos) k += "fp16";
    else if (dir.find("fp32") != std::string::npos) k += "fp32";
    else { if (err) *err = "model folder name has no int8, fp16 or fp32"; return false; }
    *key = k;
    return true;
}

// The AVB join: the receiver the camera link drives (the bridge is dlopen'ed by AvbSource).
class AvbReceiver : public CameraReceiver {
public:
    explicit AvbReceiver(Feed &feed) : feed_(feed) {}
    bool start(std::string *err) override {
        std::string e;
        const bool ok = avb.start(kStream, on_camera_bytes, &feed_, &e);
        // 0.1.48: the join is logged when it changes (the link retries, so not on every try)
        if (!logged_ || ok != last_ok_) {
            logged_ = true;
            last_ok_ = ok;
            if (ok) std::fprintf(stderr, "avb: joined %s, waiting for packets\n", kStream);
            else std::fprintf(stderr, "avb: not receiving %s: %s\n", kStream, e.c_str());
        }
        if (err && !ok) *err = e;
        return ok;
    }
    void stop() override { avb.stop(); }
    AvbSource avb;

private:
    Feed &feed_;
    bool logged_ = false;
    bool last_ok_ = false;
};

}  // namespace

class RealCore : public Core {
public:
    ~RealCore() override { stop(); }

    bool start(const CoreConfig &cfg, std::string *err) override {
        if (cfg.model_dir.empty()) { if (err) *err = "no model directory"; return false; }
        std::lock_guard<std::mutex> g(m_);
        if (running_) return true;
        const size_t slash = cfg.model_dir.find_last_of('/');
        set_model_root(slash == std::string::npos ? std::string() : cfg.model_dir.substr(0, slash + 1));
        set_runtime_file(std::string());   // the daemon keeps the choice; the sidecar's own file is not used
        // 0.1.49: the workers load the configured model (the engine and folder from the daemon); before this, the
        // start only waited for a UI change, so no model was loaded after a daemon start
        {
            std::string key, kerr;
            if (runtime_key_of(cfg.model_dir, cfg.engine, &key, &kerr)) {
                std::string serr;
                if (!set_runtime_choice(key, &serr)) std::fprintf(stderr, "start: runtime %s not set: %s\n", key.c_str(), serr.c_str());
            } else {
                std::fprintf(stderr, "start: %s\n", kerr.c_str());
            }
        }
        retry_ms_ = cfg.camera_retry_ms;
        lost_ms_ = cfg.camera_lost_ms;
        build(cfg.model_dir);
        running_ = true;
        return true;
    }

    void set_check(bool receive, const std::string &side) override {
        std::lock_guard<std::mutex> g(m_);
        if (!p_) return;
        Blinker b = Blinker::None;
        if (side == "left") b = Blinker::Left;
        else if (side == "right") b = Blinker::Right;
        p_->input.update(receive, b, now_s());
        wake_workers();
    }

    void set_speed(bool known, double kmh) override {
        std::lock_guard<std::mutex> g(m_);
        if (!p_) return;
        p_->input.set_speed(known ? kmh : -1.0, now_s());
    }

    bool set_model(const std::string &dir, const std::string &engine, std::string *err) override {
        std::lock_guard<std::mutex> g(m_);
        std::string key;
        if (!runtime_key_of(dir, engine, &key, err)) return false;
        const size_t slash = dir.find_last_of('/');
        set_model_root(slash == std::string::npos ? std::string() : dir.substr(0, slash + 1));
        const bool ok = set_runtime_choice(key, err);
        if (ok) wake_workers();
        return ok;
    }

    void set_options(int sample_fps, bool hw_decoder) override {
        std::lock_guard<std::mutex> g(m_);
        if (sample_fps == 5 || sample_fps == 4 || sample_fps == 3 || sample_fps == 2) {
            if (p_) p_->feed.fps = sample_fps;
        }
        set_decoder_hw(hw_decoder);
        wake_workers();
    }

    void stop() override {
        std::lock_guard<std::mutex> g(m_);
        if (!running_) return;
        running_ = false;
        teardown();
    }

private:
    struct Pipeline {
        std::unique_ptr<FrameDecoder> hw[2], sw[2];
        std::unique_ptr<Detector> ncnn[2];
        std::unique_ptr<Detector> detector[2];
        DetectRule rule;
        std::unique_ptr<DetectInferencer> engine[2];
        InputState input;
        ResultQueue results;
        std::unique_ptr<YoloPairWorker> worker[2];
        Feed feed;
        std::mutex link_m;
        std::unique_ptr<AvbReceiver> rx;
        std::unique_ptr<CameraLink> link;
        std::atomic<bool> quit{false};
        std::thread wk[2], judge_th, loop_th;
    };

    void build(const std::string &model_dir) {
        p_.reset(new Pipeline());
        p_->input.set_app_connected(true);   // the daemon is the app: its checks hold while the core runs
#ifndef LCS_NCNN
        (void)model_dir;   // only the ncnn detector reads the folder
#endif
        Pipeline &p = *p_;

#ifdef LCS_MSDK
        // 0.1.57: the rear decoders are off (i = 0 is the rear pair)
        for (int i = 1; i < 2; ++i) {
            std::unique_ptr<MsdkFrameDecoder> md(new MsdkFrameDecoder());
            std::string e;
            if (md->open(&e)) p.hw[i] = std::move(md);
        }
#endif
#ifdef LCS_FFMPEG
        for (int i = 1; i < 2; ++i) {
            std::unique_ptr<FfFrameDecoder> ff(new FfFrameDecoder());
            std::string e;
            if (ff->open(&e, true, false)) p.sw[i] = std::move(ff);
        }
#endif
        set_decoder_available(p.hw[1] != nullptr, p.sw[1] != nullptr);   // 0.1.57: the side pair's decoders only
#ifdef LCS_NCNN
        NcnnDetector *owner = nullptr;
        // 0.1.57: the rear detector is off (i = 0); the side detector loads the model itself
        for (int i = 1; i < 2; ++i) {
            std::unique_ptr<NcnnDetector> nd(new NcnnDetector());
            std::string e;
            const bool ok = owner ? nd->open_shared(*owner, 320, 160, 0.25f, 0.45f, &e)
                                  : nd->open(model_dir, 320, 160, 0.25f, 0.45f, 1, &e);
            if (ok) {
                if (!owner) owner = nd.get();
                p.ncnn[i] = std::move(nd);
            } else {
                std::fprintf(stderr, "detector %d: %s (model %s)\n", i, e.c_str(), model_dir.c_str());
            }
        }
#endif
        // 0.1.57: the rear detector is off
        for (int i = 1; i < 2; ++i) {
            p.detector[i].reset(new RuntimeDetector(p.ncnn[i].get(), 320, 160, 0.25f, 0.45f));
        }
        p.rule.input_h = 160;
        p.rule.roi_r0 = 160;
        p.rule.roi_r1 = 480;
        // 0.1.57: the rear engine and worker are off (no rear frames are received)
        // for (int i = 0; i < 2; ++i) p.engine[i].reset(new DetectInferencer(*p.detector[i], 320, 0.25f, 0.45f, p.rule));
        for (int i = 1; i < 2; ++i) p.engine[i].reset(new DetectInferencer(*p.detector[i], 320, 0.25f, 0.45f, p.rule));

        // for (int i = 0; i < 2; ++i) {
        //     p.worker[i].reset(new YoloPairWorker(i, p.hw[i].get(), p.sw[i].get(), *p.engine[i], p.input, p.results));
        // }
        p.worker[1].reset(new YoloPairWorker(1, p.hw[1].get(), p.sw[1].get(), *p.engine[1], p.input, p.results));
        p.feed.input = &p.input;
        p.feed.link_m = &p.link_m;
        // p.feed.workers[0] = p.worker[0].get();   // 0.1.57: rear off
        p.feed.workers[1] = p.worker[1].get();
        p.rx.reset(new AvbReceiver(p.feed));
        p.link.reset(new CameraLink(*p.rx, retry_ms_, lost_ms_));
        p.feed.link = p.link.get();

        // for (int i = 0; i < 2; ++i) p.wk[i] = std::thread([&p, i]() { p.worker[i]->run(); });   // 0.1.57: rear off
        p.wk[1] = std::thread([&p]() { p.worker[1]->run(); });
        p.judge_th = std::thread([this]() { judge_loop(); });
        p.loop_th = std::thread([this]() { loop(); });
    }

    void teardown() {
        if (!p_) return;
        Pipeline &p = *p_;
        p.quit = true;
        if (p.loop_th.joinable()) p.loop_th.join();   // the link is not touched after this
        p.rx->stop();   // leaves the stream; waits for an in-flight packet callback
        p.worker[1]->request_stop();   // 0.1.57: the rear worker is off
        for (int i = 0; i < 2; ++i) if (p.wk[i].joinable()) p.wk[i].join();
        if (p.judge_th.joinable()) p.judge_th.join();
        p_.reset();
    }

    void wake_workers() {
        if (!p_) return;
        p_->worker[1]->wake();   // 0.1.57: the rear worker is off
    }

    // judge: one result at a time; the warning callback runs when the warning changes
    void judge_loop() {
        Pipeline &p = *p_;
        Judge judge;
        bool last_warn = false;
        unsigned long analysed = 0;
        double last_log_s = -1e9;
        while (!p.quit.load()) {
            SampleResult r;
            if (!p.results.pop(r, 200)) continue;
            judge.add(r);
            ++analysed;
            double score = 0.0;
            const bool warn = judge.warn(r.t_s, score);
            p.input.set_result(Phase::Ready, true, warn, true, score, now_s());
            char text[200];
            std::snprintf(text, sizeof text, "#%lu %s, %s %s, score %.2f, decode %.0f ms, infer %.1f ms", analysed,
                          warn ? "WARN" : "clear", r.pair == 0 ? "rear" : "side", r.hit ? "hit" : "-", r.score,
                          r.decode_ms, r.infer_ms);
            p.input.set_analysis(text);
            // 0.1.48: the sidecar's analysis line: a hit, a change of the warning, and once a second
            if (r.hit || warn != last_warn || r.t_s - last_log_s >= 1.0) {
                last_log_s = r.t_s;
                const std::string dec_txt = r.decoded ? (r.gpu_why.empty() ? std::string("ok") : "ok, GPU: " + r.gpu_why)
                                                      : "no picture, " + r.why;
                std::fprintf(stderr, "%s analysis %lu: %s, %s hit %d, score %.2f, decode %.0f ms (%s), infer %.1f ms, side %s\n",
                             r.decoder, analysed, warn ? "WARN" : "clear", r.pair == 0 ? "rear" : "side", r.hit ? 1 : 0, r.score,
                             r.decode_ms, dec_txt.c_str(), r.infer_ms,
                             r.side == Blinker::Left ? "left" : (r.side == Blinker::Right ? "right" : "none"));
            }
            if (warn != last_warn) {
                last_warn = warn;
                if (on_warn) on_warn(warn);
            }
        }
    }

    // loop: drives the camera link (joins, retries, loss) and reports the status when it changes
    void loop() {
        Pipeline &p = *p_;
        std::string last;
        while (!p.quit.load()) {
            {
                std::lock_guard<std::mutex> l(p.link_m);
                p.link->tick(now_ms());
            }
            const std::string j = status_json();
            if (j != last) {
                last = j;
                if (on_status) on_status(j);
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
    }

    std::string status_json() {
        Pipeline &p = *p_;
        bool receive = false;
        Blinker side = Blinker::None;
        p.input.control(receive, side);
        const char *side_s = side == Blinker::Left ? "left" : side == Blinker::Right ? "right" : "none";
        std::string cam;
        std::string cam_err;
        {
            std::lock_guard<std::mutex> l(p.link_m);
            cam = p.link->status();
            cam_err = p.link->last_error();
        }
        const SidecarStatus s = p.input.status(now_s());
        return std::string("{\"state\":\"ok\",\"warn\":") + (s.warn ? "1" : "0") + ",\"recv\":" + (receive ? "1" : "0") +
               ",\"side\":\"" + side_s + "\",\"camera\":\"" + cam + "\",\"camera_error\":\"" + json_escape(cam_err) +
               "\",\"analysis\":\"" + json_escape(s.analysis) + "\",\"decoder\":\"" + json_escape(decoder_status_text()) +
               "\",\"model\":\"" + json_escape(model_status_text()) + "\"}";
    }

    std::mutex m_;
    bool running_ = false;
    std::unique_ptr<Pipeline> p_;
    int64_t retry_ms_ = 5000;
    int64_t lost_ms_ = 3000;
};

Core *make_core() { return new RealCore(); }
