// SPDX-License-Identifier: GPL-3.0-or-later
#include "yolo_worker.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <pthread.h>
#include <sched.h>
#include <string>
#include <vector>

unsigned long g_bench_live = 0;

namespace {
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

// pins the calling thread to one CPU (-1 = not pinned)
bool pin_to_cpu(int cpu) {
    if (cpu < 0) return false;
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(cpu, &set);
    return pthread_setaffinity_np(pthread_self(), sizeof set, &set) == 0;
}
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

YoloPairWorker::YoloPairWorker(int pair, int cpu, FrameDecoder &decoder, DetectInferencer &engine, InputState &input,
                               ResultQueue &out)
    : pair_(pair), cpu_(cpu), decoder_(decoder), engine_(engine), input_(input), out_(out) {}

void YoloPairWorker::push(SampleJob &&job) {
    std::lock_guard<std::mutex> g(m_);
    incoming_.push_back(std::make_shared<const SampleJob>(std::move(job)));
    cv_.notify_one();
}

// Called every loop: the request from the UI app. A new request (receive on with a side, or a change of side)
// starts with the backlog: the samples of the last kBacklogS seconds, oldest first.
void YoloPairWorker::apply_request(bool active, Blinker side, double now) {
    if (!active) {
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
    SampleResult r;
    r.pair = pair_;
    r.t_s = job.t_s;
    r.side = side;
    Frame &f = frame_;
    double t0 = now_s();
    r.decoded = decoder_.decode(job.annexb, f);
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
    stat_n_ = stat_ok_ = 0;
    stat_dec_sum_ = stat_dec_max_ = stat_inf_sum_ = stat_inf_max_ = 0.0;
}

void YoloPairWorker::run() {
    if (g_bench_live) std::fprintf(stderr, "bench-live %s: %lu samples from the live stream, then exit\n", pair_ == 0 ? "rear" : "side", g_bench_live);
    if (cpu_ >= 0) {
        const char *name = pair_ == 0 ? "rear" : "side";
        if (pin_to_cpu(cpu_)) std::fprintf(stderr, "worker %s: pinned to cpu %d\n", name, cpu_);
        else std::fprintf(stderr, "worker %s: not pinned to cpu %d (no such cpu?)\n", name, cpu_);
    }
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
