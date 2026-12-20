// STUB core for simulation builds only (not the car). One warning of 2 s for each new check (receive on, a side).
// The speed threshold is a setting and is applied in Node (gong_rule.js): the core only does what it is asked.
// The real core (AVB input, decode, inference from lane-camera-sidecar) replaces this file for the car build.
#include "core.h"
#include "camera_link.h"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdlib>   // 0.1.51: LCS_STUB_STOP_MS (test only)
#include <memory>
#include <mutex>
#include <thread>

namespace {

std::string json_escape(const std::string &s) {
    std::string o;
    for (char c : s) {
        if (c == '"' || c == '\\') { o += '\\'; o += c; }
        else if (c == '\n') o += "\\n";
        else o += c;
    }
    return o;
}

// the stub's receiver: the join always works and packets come on every tick (no AVB here)
class StubRx : public CameraReceiver {
public:
    bool start(std::string *) override { return true; }
    void stop() override {}
};

int64_t now_ms() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();
}

class StubCore : public Core {
public:
    ~StubCore() override { stop(); }

    bool start(const CoreConfig &cfg, std::string *err) override {
        if (cfg.model_dir.empty()) { if (err) *err = "no model directory"; return false; }
        std::lock_guard<std::mutex> g(m_);
        if (running_) return true;
        model_ = cfg.model_dir;
        engine_ = cfg.engine;
        link_.reset(new CameraLink(rx_, cfg.camera_retry_ms, cfg.camera_lost_ms));
        running_ = true;
        th_ = std::thread([this] { loop(); });
        return true;
    }

    void set_check(bool receive, const std::string &side) override {
        std::lock_guard<std::mutex> g(m_);
        if (receive && side != "none" && (receive != receive_ || side != side_)) armed_ = true;   // a new check arms one warning
        receive_ = receive;
        side_ = side;
    }

    void set_speed(bool known, double kmh) override {
        std::lock_guard<std::mutex> g(m_);
        speed_known_ = known;   // kept for the real core; the stub does not use it
        speed_ = kmh;
    }

    bool set_model(const std::string &dir, const std::string &engine, std::string *err) override {
        if (dir.empty()) { if (err) *err = "no model directory"; return false; }
        std::lock_guard<std::mutex> g(m_);
        model_ = dir;
        engine_ = engine;
        return true;
    }

    void set_options(int sample_fps, bool hw_decoder) override {
        std::lock_guard<std::mutex> g(m_);
        sample_fps_ = sample_fps;   // kept for the real core; the stub does not sample
        hw_decoder_ = hw_decoder;
    }

    void stop() override {
        {
            std::lock_guard<std::mutex> g(m_);
            if (!running_) return;
            running_ = false;
        }
        if (const char *ms = std::getenv("LCS_STUB_STOP_MS")) std::this_thread::sleep_for(std::chrono::milliseconds(std::atoi(ms)));   // 0.1.51: a slow stop, for the test
        cv_.notify_all();
        if (th_.joinable()) th_.join();
    }

private:
    void loop() {
        using namespace std::chrono;
        bool warn = false;
        std::string cam_seen;   // the last camera status sent (status is sent when it changes)
        steady_clock::time_point until{};
        std::unique_lock<std::mutex> l(m_);
        while (running_) {
            bool want = receive_ && side_ != "none";
            if (!want) armed_ = false;   // a check that is not wanted (speed low, no side) does not keep a warning armed
            auto now = steady_clock::now();
            link_->tick(now_ms());
            if (link_->state() == CameraLink::State::Joined) link_->on_packet(now_ms());
            if (link_->status() != cam_seen) { cam_seen = link_->status(); l.unlock(); notify_status(warn); l.lock(); }
            bool fire = false, value = false;
            if (want && armed_ && !warn) { armed_ = false; warn = true; until = now + seconds(2); fire = true; value = true; }
            if (warn && now >= until) { warn = false; fire = true; value = false; }
            if (fire) { l.unlock(); notify(value); l.lock(); }   // the callback runs without the core's lock
            cv_.wait_for(l, milliseconds(100), [this] { return !running_; });
        }
        if (warn) { l.unlock(); notify(false); l.lock(); }
    }

    void notify(bool w) {
        auto cb = on_warn;
        if (cb) cb(w);
        notify_status(w);
    }

    // the stub's own status: the same keys as the real core; the camera is the AVI link (stub receiver)
    void notify_status(bool w) {
        auto st = on_status;
        if (!st) return;
        std::string j = std::string("{\"state\":\"stub\",\"warn\":") + (w ? "1" : "0") +
                        ",\"recv\":" + (receive_ ? "1" : "0") + ",\"side\":\"" + side_ + "\",\"camera\":\"" + link_->status() +
                        "\",\"camera_error\":\"" + json_escape(link_->last_error()) + "\",\"analysis\":\"stub\",\"decoder\":\"stub\",\"model\":\"stub\"}";
        st(j);
    }

    StubRx rx_;
    std::unique_ptr<CameraLink> link_;   // used by the loop thread only (created in start, before it runs)
    std::mutex m_;
    std::condition_variable cv_;
    std::thread th_;
    bool running_ = false;
    bool receive_ = false;
    bool armed_ = false;   // one warning per new check
    std::string side_ = "none";
    bool speed_known_ = false;
    double speed_ = 0.0;
    std::string model_, engine_;
    int sample_fps_ = 0;
    bool hw_decoder_ = true;
};

}  // namespace

Core *make_core() { return new StubCore(); }
