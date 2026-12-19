// SPDX-License-Identifier: GPL-3.0-or-later
// 0.1.107: a bounded stop. A component's stop (the AVB receiver's stop waits for a packet callback in flight) runs on its
// own thread, and the caller waits at most wait_ms for it. The process then ends without waiting for the stop, so a
// stuck receiver cannot hold up the systemd stop (TimeoutStopSec=3, lane-camera-sidecar.service) or a suspend.
#pragma once

#include <atomic>
#include <chrono>
#include <functional>
#include <memory>
#include <thread>

namespace shutdown_stop {

// Runs stop() on a detached thread. True when stop() returned within wait_ms. stop() must not own the caller's
// objects past the end of the process: the caller ends the process after this returns.
inline bool stop_bounded(const std::function<void()> &stop, int wait_ms) {
    auto done = std::make_shared<std::atomic<bool>>(false);
    std::thread([stop, done]() { stop(); done->store(true); }).detach();
    const auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds(wait_ms);
    while (!done->load() && std::chrono::steady_clock::now() < until)
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    return done->load();
}

}  // namespace shutdown_stop
