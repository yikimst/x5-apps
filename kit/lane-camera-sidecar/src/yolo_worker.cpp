// SPDX-License-Identifier: GPL-3.0-or-later
#include "yolo_worker.h"
#include "runtime_detector.h"

#include "au_prep.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <pthread.h>
#include <unistd.h>
#include <string>
#include <vector>

unsigned long g_bench_live = 0;

namespace {
std::atomic<bool> g_want_hw{true};   // the UI's H/W GPU decoder setting (on by default)
std::atomic<int> g_bench_done{0};   // 0.1.44: pairs that finished the --bench-live run

// avg, median, 95th percentile and max of a list of times (ms)
void print_stats(const char *label, std::vector<double> v) {
    if (v.empty()) {
        std::fprintf(stderr, "bench %s: no samples\n", label);
        return;
    }
    double sum = 0.0;
    for (double x : v) sum += x;
    std::sort(v.begin(), v.end());
    std::fprintf(stderr, "bench %s: n=%zu avg %.1f p50 %.1f p95 %.1f max %.1f ms\n", label, v.size(), sum / v.size(),
                 v[v.size() / 2], v[(v.size() * 95) / 100], v.back());
}

double now_s() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
double ms_since(double t0) { return (now_s() - t0) * 1000.0; }

}  // namespace

void ResultQueue::push(const SampleResult &r) {
    std::lock_guard<std::mutex> g(m_);
    q_.push_back(r);
    cv_.notify_one();
}

bool ResultQueue::pop(SampleResult &r, int timeout_ms) {
    std::unique_lock<std::mutex> l(m_);
    if (!cv_.wait_for(l, std::chrono::milliseconds(timeout_ms), [this]() { return !q_.empty(); })) return false;
    r = q_.front();
    q_.pop_front();
    return true;
}

// 0.1.60/0.1.61: the model and decoder state, shared by the command thread and the workers
namespace {
std::mutex g_model_m;
std::string g_model_root;           // 0.1.60: folder of the model folders, with a trailing '/'
std::string g_model_want;           // 0.1.60: the model folder the UI asked for
unsigned long g_model_gen = 0;      // 0.1.60: bumped on each change of g_model_want
std::string g_model_loaded[2];      // 0.1.61: the model folder each worker has loaded (rear, side)
std::string g_engine_want = "ncnn"; // 0.1.77: the inference engine the UI asked for (ncnn or openvino)
std::atomic<int> g_dec_used[2];     // 0.1.61: decoder in use per worker: 0 none yet, 1 GPU, 2 software
std::atomic<bool> g_hw_ok{false};   // 0.1.61: the Intel Media SDK decoder opened on both pairs
std::atomic<bool> g_sw_ok{false};   // 0.1.61: the FFmpeg decoder opened on both pairs
}  // namespace

void set_decoder_available(bool hw_ok, bool sw_ok) {
    g_hw_ok = hw_ok;
    g_sw_ok = sw_ok;
    std::fprintf(stderr, "decoders at start: GPU (Intel Media SDK) %s, software (FFmpeg) %s\n",
                 hw_ok ? "ok" : "NOT OPEN", sw_ok ? "ok" : "NOT OPEN");
}

namespace {
std::string folder_of(const std::string &dir) {
    if (dir.empty()) return "(none yet)";
    const size_t slash = dir.find_last_of('/');
    return slash == std::string::npos ? dir : dir.substr(slash + 1);
}
}  // namespace

// 0.1.61: the settings as the UI asked for them and as the sidecar has them now. Logged after every change from the UI
// and after every model load, so the log shows what is in effect.
void log_state(const char *why) {
    std::string want, loaded_rear, loaded_side;
    {
        std::lock_guard<std::mutex> g(g_model_m);
        want = g_model_want;
        loaded_rear = g_model_loaded[0];
        loaded_side = g_model_loaded[1];
    }
    auto dec = [](int v) -> const char * { return v == 1 ? "GPU" : v == 2 ? "software" : "none yet"; };
    std::fprintf(stderr, "state (%s): decoder asked %s (GPU %s, software %s); in use rear %s, side %s\n", why,
                 g_want_hw.load() ? "GPU" : "software", g_hw_ok.load() ? "open" : "NOT open",
                 g_sw_ok.load() ? "open" : "NOT open", dec(g_dec_used[0].load()), dec(g_dec_used[1].load()));
    std::fprintf(stderr, "state (%s): model asked %s; loaded rear %s, side %s\n", why, folder_of(want).c_str(),
                 folder_of(loaded_rear).c_str(), folder_of(loaded_side).c_str());
}

namespace {
const char *short_model(const std::string &dir) {
    if (dir.empty()) return "none yet";
    if (dir.find("int8") != std::string::npos) return "int8";
    if (dir.find("fp16") != std::string::npos) return "fp16";
    return "fp32";
}
}  // namespace

std::string decoder_status_text() {
    auto dec = [](int v) -> const char * { return v == 1 ? "GPU" : v == 2 ? "software" : "none yet"; };
    return std::string("asked ") + (g_want_hw.load() ? "GPU" : "software") + ", in use " + dec(g_dec_used[0].load()) +
           "/" + dec(g_dec_used[1].load()) + ", GPU " + (g_hw_ok.load() ? "ok" : "NOT open") + ", FFmpeg " +
           (g_sw_ok.load() ? "ok" : "NOT open");
}

std::string model_status_text() {
    std::string want, rear, side;
    {
        std::lock_guard<std::mutex> g(g_model_m);
        want = g_model_want;
        rear = g_model_loaded[0];
        side = g_model_loaded[1];
    }
    return std::string("asked ") + short_model(want) + ", loaded " + short_model(rear) + "/" + short_model(side) + ", engine " + engine_choice();
}

// Logged on every change from the UI, at once (not only when a sample is worked).
void set_decoder_hw(bool hw) {
    const bool was = g_want_hw.exchange(hw);
    if (was == hw) return;
    std::fprintf(stderr, "UI: decoder set to %s\n", hw ? "GPU (Intel Media SDK)" : "software (FFmpeg)");
    log_state("UI: decoder");
}


void set_model_root(const std::string &root) {
    std::lock_guard<std::mutex> g(g_model_m);
    g_model_root = root;
}

// 0.1.80: the UI's runtime choice is the engine (ncnn or OpenVINO) and the model (int8, fp16 or fp32). Each pair maps to
// one model folder: ncnn int8 is the INT8 model calibrated on the current ROI (rows 160-480); OpenVINO has fp32 and int8
// IRs of the same ROI. OpenVINO exists only in a build with LCS_OPENVINO (kOpenVinoBuilt).
#ifdef LCS_OPENVINO
constexpr bool kOpenVinoBuilt = true;
#else
constexpr bool kOpenVinoBuilt = false;
#endif
namespace {
std::string g_model_name = "int8";   // guarded by g_model_m: the model the UI asked for (int8, fp16 or fp32)

// The model folder of an engine and a model name; empty when that pair does not exist.
std::string folder_for(const std::string &engine, const std::string &model) {
    if (engine == "ncnn") {
        if (model == "int8") return "yolo11n_320x160_int8roi160_ncnn";
        if (model == "fp16") return "yolo11n_320x160_fp16_ncnn";
        if (model == "fp32") return "yolo11n_320x160_ncnn";
    } else if (engine == "openvino") {
        if (model == "int8") return "yolo11n_320x160_int8roi160_ov";
        if (model == "fp32") return "yolo11n_320x160_fp32_ov";
    }
    return std::string();
}

// Sets engine and model as the wanted ones when the folder exists in this build. The caller holds g_model_m.
bool apply_locked(const std::string &engine, const std::string &model, std::string *err) {
    if (engine == "openvino" && !kOpenVinoBuilt) {
        if (err) *err = "OpenVINO is not built into this sidecar";
        return false;
    }
    const std::string folder = folder_for(engine, model);
    if (folder.empty()) {
        if (err) *err = engine + " has no " + model + " model";
        return false;
    }
    // an empty root (--model given as a bare folder name) means the folders are found relative to the working directory
    const std::string dir = g_model_root + folder;
    const std::string probe = dir + (engine == "ncnn" ? "/model.ncnn.bin" : "/yolo11n_320x160.xml");
    FILE *f = std::fopen(probe.c_str(), "rb");   // checked now, so a missing folder is in the log at once
    if (!f) {
        if (err) *err = "model files not found: " + dir;
        return false;
    }
    std::fclose(f);
    g_engine_want = engine;
    g_model_name = model;
    if (dir != g_model_want) {   // the UI repeats its choice now and then; a repeat changes nothing
        g_model_want = dir;
        ++g_model_gen;
    }
    return true;
}
}  // namespace

bool set_model_choice(const std::string &name, std::string *err) {
    if (name != "int8" && name != "fp16" && name != "fp32") {
        if (err) *err = "model must be int8, fp16 or fp32";
        std::fprintf(stderr, "model: %s refused (unknown model)\n", name.c_str());
        return false;
    }
    bool ok;
    std::string engine;
    {
        std::lock_guard<std::mutex> g(g_model_m);
        engine = g_engine_want;
        ok = apply_locked(engine, name, err);
    }
    if (!ok) {
        std::fprintf(stderr, "model: %s NOT changed (%s): %s\n", name.c_str(), engine.c_str(), err ? err->c_str() : "");
        log_state("UI: model refused");
        return false;
    }
    std::fprintf(stderr, "UI: model set to %s (%s), the workers switch now\n", name.c_str(), engine.c_str());
    log_state("UI: model");
    return true;
}

bool set_engine_choice(const std::string &name, std::string *err) {
    if (name != "ncnn" && name != "openvino") {
        if (err) *err = "engine must be ncnn or openvino";
        std::fprintf(stderr, "engine: %s refused (unknown engine)\n", name.c_str());
        return false;
    }
    bool ok;
    std::string model;
    {
        std::lock_guard<std::mutex> g(g_model_m);
        model = g_model_name;
        ok = apply_locked(name, model, err);
    }
    if (!ok) {
        std::fprintf(stderr, "engine: %s NOT changed: %s\n", name.c_str(), err ? err->c_str() : "");
        log_state("UI: engine refused");
        return false;
    }
    std::fprintf(stderr, "UI: engine set to %s (%s model)\n", name.c_str(), model.c_str());
    log_state("UI: engine");
    return true;
}

// 0.1.81: the runtime choice is kept in a file (next to the saved sampling rate), so a restart uses it again.
// The UI sends it only when the user changes it.
std::string g_runtime_file;
void persist_runtime(const std::string &key) {
    if (g_runtime_file.empty()) return;
    const std::string tmp = g_runtime_file + ".tmp";
    FILE *f = std::fopen(tmp.c_str(), "w");
    const bool ok = f && std::fprintf(f, "runtime=%s\n", key.c_str()) > 0 && std::fflush(f) == 0 && fsync(fileno(f)) == 0;
    if (f) std::fclose(f);
    if (!ok || std::rename(tmp.c_str(), g_runtime_file.c_str()) != 0)
        std::fprintf(stderr, "runtime: could not save the choice to %s\n", g_runtime_file.c_str());
}

// 0.1.80: one choice for the UI's runtime setting: ncnn-int8, ncnn-fp16, ncnn-fp32, ov-int8 or ov-fp32.
bool set_runtime_choice(const std::string &name, std::string *err) {
    struct Pick {
        const char *key;
        const char *engine;
        const char *model;
    };
    static const Pick picks[] = {{"ncnn-int8", "ncnn", "int8"},       {"ncnn-fp16", "ncnn", "fp16"},
                                 {"ncnn-fp32", "ncnn", "fp32"},       {"ov-int8", "openvino", "int8"},
                                 {"ov-fp32", "openvino", "fp32"}};
    for (const Pick &pk : picks) {
        if (name != pk.key) continue;
        bool ok;
        {
            std::lock_guard<std::mutex> g(g_model_m);
            ok = apply_locked(pk.engine, pk.model, err);
        }
        if (!ok) {
            std::fprintf(stderr, "runtime: %s NOT changed: %s\n", name.c_str(), err ? err->c_str() : "");
            log_state("UI: runtime refused");
            return false;
        }
        std::fprintf(stderr, "UI: runtime set to %s (%s, %s model), the workers switch now\n", name.c_str(), pk.engine,
                     pk.model);
        persist_runtime(pk.key);
        log_state("UI: runtime");
        return true;
    }
    if (err) *err = "runtime must be ncnn-int8, ncnn-fp16, ncnn-fp32, ov-int8 or ov-fp32";
    std::fprintf(stderr, "runtime: %s refused (unknown runtime)\n", name.c_str());
    return false;
}

void set_runtime_file(const std::string &path) { g_runtime_file = path; }

// 0.1.81: at start, the saved choice (runtime=KEY) is applied; no file or an unreadable one keeps the default.
bool restore_runtime(std::string *err) {
    FILE *f = std::fopen(g_runtime_file.c_str(), "r");
    if (!f) return false;
    char line[96] = {0};
    char key[64] = {0};
    const bool got = std::fgets(line, sizeof line, f) && std::sscanf(line, "runtime=%63s", key) == 1;
    std::fclose(f);
    if (!got) return false;
    std::fprintf(stderr, "runtime: restoring the saved choice %s\n", key);
    return set_runtime_choice(key, err);
}

// 0.1.84: the UI's "clear model" setting: the choice goes back to the default (ncnn INT8) and the saved file is removed,
// so the next start uses the default too.
bool clear_runtime(std::string *err) {
    if (!set_runtime_choice("ov-int8", err)) return false;
    if (!g_runtime_file.empty()) std::remove(g_runtime_file.c_str());
    std::fprintf(stderr, "UI: saved runtime cleared, back to ov-int8\n");
    return true;
}

std::string engine_choice() {
    std::lock_guard<std::mutex> g(g_model_m);
    return g_engine_want;
}

void YoloPairWorker::sync_model() {
    std::string dir, engine;
    unsigned long gen;
    {
        std::lock_guard<std::mutex> g(g_model_m);
        dir = g_model_want;
        engine = g_engine_want;
        gen = g_model_gen;
    }
    if (dir.empty() || gen == model_gen_seen_) return;
    model_gen_seen_ = gen;   // a failed load is not retried until the UI asks again
    std::string err;
    bool ok;
    RuntimeDetector *rt = dynamic_cast<RuntimeDetector *>(&engine_.detector());
    if (rt) ok = rt->use(engine == "openvino" ? RuntimeDetector::Engine::OpenVino : RuntimeDetector::Engine::Ncnn, dir, &err);
    else ok = engine_.detector().reload(dir, &err);
    if (ok) {
        if (engine == "openvino")   // 0.1.84: the OpenVINO settings, on every load (the thread line is in the sidecar log too)
            std::fprintf(stderr, "worker %s: openvino model loaded: %s (inference threads %d, hint %s)\n",
                         pair_ == 0 ? "rear" : "side", dir.c_str(), kOvInferenceThreads, kOvHint);
        else
            std::fprintf(stderr, "worker %s: %s model loaded: %s\n", pair_ == 0 ? "rear" : "side", engine.c_str(), dir.c_str());
        std::lock_guard<std::mutex> g(g_model_m);
        g_model_loaded[pair_ == 0 ? 0 : 1] = dir;
    } else {
        std::fprintf(stderr, "worker %s: model NOT loaded (keeps the previous one): %s\n", pair_ == 0 ? "rear" : "side",
                     err.c_str());
    }
    log_state(pair_ == 0 ? "rear worker: model" : "side worker: model");
}

YoloPairWorker::YoloPairWorker(int pair, FrameDecoder *hw, FrameDecoder *sw, DetectInferencer &engine,
                               InputState &input, ResultQueue &out)
    : pair_(pair), hw_(hw), sw_(sw), engine_(engine), input_(input), out_(out) {}

FrameDecoder *YoloPairWorker::pick_decoder() {
    // the setting's decoder when it works; the other one when it does not (not built, or failed for good)
    FrameDecoder *first = g_want_hw.load() ? hw_ : sw_;
    FrameDecoder *second = g_want_hw.load() ? sw_ : hw_;
    if (first && first->usable()) return first;
    if (second && second->usable()) return second;
    return nullptr;
}

void YoloPairWorker::push(SampleJob &&job) {
    std::lock_guard<std::mutex> g(m_);
    incoming_.push_back(std::make_shared<const SampleJob>(std::move(job)));
    cv_.notify_one();
}

// Called every loop: the request from the UI app. A new request (receive on with a side, or a change of side)
// starts with the backlog: the samples of the last kBacklogS seconds, oldest first.
void YoloPairWorker::apply_request(bool active, Blinker side, double now) {
    if (!active) {
        if (active_) {
            // 0.1.92: the signal went off. The decoders keep frames they have not given yet (the MSDK decoder holds some
            // between calls); with no input for a while those frames would come out at the next request, a stale picture
            // analysed as new. Reset both: the held frames are dropped, and the next request starts the decoder again.
            if (hw_) hw_->reset();
            if (sw_) sw_->reset();
        }
        active_ = false;
        pending_.clear();
        side_ = Blinker::None;
        return;
    }
    if (active_ && side == side_) return;
    active_ = true;
    side_ = side;
    pending_.clear();
    for (const auto &s : ring_) {
        if (now - s->t_s <= kBacklogS) pending_.push_back(s);
    }
    std::fprintf(stderr, "worker %s: request on %s, backlog %zu sample(s)\n", pair_ == 0 ? "rear" : "side",
                 side == Blinker::Left ? "left" : "right", pending_.size());
}

void YoloPairWorker::process(const SampleJob &job, Blinker side) {
    sync_model();   // 0.1.60: between two samples, so the detector is never changed while it runs
    SampleResult r;
    r.pair = pair_;
    r.t_s = job.t_s;
    r.side = side;
    Frame &f = frame_;
    double t0 = now_s();
    // the decoder sees only the samples it is given, so their frame_num is made consecutive here
    FrameDecoder *d = pick_decoder();
    if (d != last_dec_) {   // a switch: the old decoder releases its state (the GPU surfaces), the new one starts clean
        if (last_dec_) last_dec_->reset();
        last_dec_ = d;
        if (d) {
            d->reset();
            const bool want_hw = g_want_hw.load();
            const bool used_hw = d == hw_;
            g_dec_used[pair_ == 0 ? 0 : 1] = used_hw ? 1 : 2;
            std::fprintf(stderr, "worker %s: decoder %s%s\n", pair_ == 0 ? "rear" : "side",
                         used_hw ? "GPU (Intel Media SDK)" : "software (FFmpeg)",
                         used_hw == want_hw ? "" : " (not the one requested)");
        }
    }
    const std::vector<uint8_t> picture = renumber_.apply(job.annexb);
    if (d) r.decoder = d == hw_ ? "MSDK" : "FFmpeg";
    r.decoded = d && d->decode(picture, f);
    r.gpu_tried = d && d == hw_;
    r.gpu_ok = r.gpu_tried && r.decoded;
    if (!r.decoded && d) r.why = d->no_frame_reason();
    // 0.1.69: the GPU's reason is kept even when FFmpeg then gives the picture (it was lost before)
    if (r.gpu_tried && !r.decoded) r.gpu_why = r.why.empty() ? std::string("no reason given") : r.why;
    // 0.1.62: the GPU gave no picture (it waits for more input, or it failed): this picture goes to the software decoder
    // too. The software decoder can start only at an intra picture (with its recovery point SEI); a P picture needs the
    // pictures before it, which this decoder does not have when it is not the one in use.
    if (!r.decoded && d == hw_ && d && sw_ && sw_->usable()) {
        r.decoded = sw_->decode(prepare_picture(picture), f);
        r.decoder = "FFmpeg";
        if (r.decoded) r.why.clear();
        else r.why += "; FFmpeg: no frame out";
    }
    if (!r.decoded && r.why.empty()) r.why = "decoder gave no frame";
    r.decode_ms = ms_since(t0);
    if (!r.decoded) {
        // 0.1.52: no picture is normal for the MSDK decoder (it waits for a key frame); keep its state.
        // A real failure is still reset inside the decoder's own error path.
    } else {
        t0 = now_s();
        r.hit = pair_ == 0 ? engine_.rear_hit(f, side, &r.score) : engine_.side_hit(f, side, &r.score);
        r.infer_ms = ms_since(t0);
    }
    out_.push(r);
    account(r);
}

void YoloPairWorker::account(const SampleResult &r) {
    ++stat_n_;
    if (g_bench_live) {
        bench_dec_.push_back(r.decode_ms);
        if (r.decoded) bench_inf_.push_back(r.infer_ms);
        if (bench_dec_.size() == g_bench_live) bench_report();
    }
    stat_dec_sum_ += r.decode_ms;
    if (r.gpu_tried) {
        ++stat_gpu_n_;
        if (r.gpu_ok) ++stat_gpu_ok_;
        else ++stat_gpu_why_[r.gpu_why];
    }
    if (!r.decoded) ++stat_why_[r.why];
    if (r.decode_ms > stat_dec_max_) stat_dec_max_ = r.decode_ms;
    if (r.decoded) {
        ++stat_ok_;
        stat_inf_sum_ += r.infer_ms;
        if (r.infer_ms > stat_inf_max_) stat_inf_max_ = r.infer_ms;
    }
    if (stat_n_ < kStatEvery) return;
    std::fprintf(stderr, "timing %s: %lu samples, decode avg %.1f max %.1f ms, infer avg %.1f max %.1f ms (%lu decoded)\n",
                 pair_ == 0 ? "rear" : "side", stat_n_, stat_dec_sum_ / stat_n_, stat_dec_max_,
                 stat_ok_ ? stat_inf_sum_ / stat_ok_ : 0.0, stat_inf_max_, stat_ok_);
    if (stat_gpu_n_) {   // 0.1.67: how often the GPU itself gave the picture (the rest went to FFmpeg)
        std::fprintf(stderr, "timing %s: GPU (MSDK) gave the picture for %lu of %lu samples, FFmpeg for the rest\n",
                     pair_ == 0 ? "rear" : "side", stat_gpu_ok_, stat_gpu_n_);
    }
    if (!stat_gpu_why_.empty()) {   // 0.1.69: why the GPU gave no picture, in this window
        std::string s;
        for (const auto &kv : stat_gpu_why_) {
            if (!s.empty()) s += "; ";
            s += std::to_string(kv.second) + " x " + kv.first;
        }
        std::fprintf(stderr, "timing %s: GPU (MSDK) no picture: %s\n", pair_ == 0 ? "rear" : "side", s.c_str());
        stat_gpu_why_.clear();
    }
    stat_gpu_n_ = stat_gpu_ok_ = 0;
    if (!stat_why_.empty()) {   // 0.1.63: the reasons for the samples without a picture, in this window
        std::string s;
        for (const auto &kv : stat_why_) {
            if (!s.empty()) s += "; ";
            s += std::to_string(kv.second) + " x " + kv.first;
        }
        std::fprintf(stderr, "timing %s: no picture: %s\n", pair_ == 0 ? "rear" : "side", s.c_str());
        stat_why_.clear();
    }
    stat_n_ = stat_ok_ = 0;
    stat_dec_sum_ = stat_dec_max_ = stat_inf_sum_ = stat_inf_max_ = 0.0;
}

void YoloPairWorker::run() {
    if (g_bench_live) std::fprintf(stderr, "bench-live %s: %lu samples from the live stream, then exit\n", pair_ == 0 ? "rear" : "side", g_bench_live);
    for (;;) {
        bool receive = false;
        Blinker analyse = Blinker::None;
        input_.control(receive, analyse);
        if (g_bench_live) {   // 0.1.44: the benchmark works the live stream as if a request were on
            receive = true;
            analyse = Blinker::Left;
        }
        const double now = now_s();
        apply_request(receive && analyse != Blinker::None, analyse, now);
        sync_model();   // 0.1.61: a model request is applied at once, also with no turn signal (between samples)

        // the new samples: kept in the ring (for a later backlog), and queued while a request is on
        {
            std::unique_lock<std::mutex> l(m_);
            if (incoming_.empty() && pending_.empty()) cv_.wait_for(l, std::chrono::milliseconds(20));
            while (!incoming_.empty()) {
                ring_.push_back(incoming_.front());
                if (active_) pending_.push_back(incoming_.front());
                incoming_.pop_front();
            }
        }
        while (!ring_.empty() && now - ring_.front()->t_s > kRingS) ring_.pop_front();
        while (pending_.size() > kMaxPending) {   // the detector is behind: the oldest samples are dropped
            pending_.pop_front();
            if (++dropped_ % 50 == 1) std::fprintf(stderr, "worker %d: detector behind, %lu sample(s) dropped\n", pair_, dropped_);
        }

        if (active_ && !pending_.empty()) {
            std::shared_ptr<const SampleJob> job = pending_.front();
            pending_.pop_front();
            process(*job, side_);
        }
    }
}

void YoloPairWorker::bench_report() {
    const char *name = pair_ == 0 ? "rear" : "side";
    std::string dec_label = std::string(name) + " decode";
    std::string inf_label = std::string(name) + " infer (decoded samples)";
    print_stats(dec_label.c_str(), bench_dec_);
    print_stats(inf_label.c_str(), bench_inf_);
    std::fflush(stderr);
    if (++g_bench_done == 2) std::_Exit(0);   // both pairs done
}
