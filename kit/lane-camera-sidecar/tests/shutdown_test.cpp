// Tests of the bounded stop (src/shutdown_stop.h). Build: g++ -std=c++17 -Wall -Wextra -Isrc -o /tmp/shutdown_test tests/shutdown_test.cpp -lpthread
#include "shutdown_stop.h"
#include <atomic>
#include <chrono>
#include <cstdio>
#include <string>
#include <thread>

namespace {
int failed = 0;
void check(const char *name, bool ok, const std::string &detail = "") {
    if (!ok) ++failed;
    std::printf("%s %s%s%s\n", ok ? "PASS" : "FAIL", name, ok ? "" : "  ", ok ? "" : detail.c_str());
}
}  // namespace

int main() {
    using clock = std::chrono::steady_clock;
    {   // 1. a quick stop: true, and the stop has run when it returns
        std::atomic<bool> ran{false};
        bool ok = shutdown_stop::stop_bounded([&ran]() { ran = true; }, 1000);
        check("quick stop returns true", ok);
        check("quick stop has run", ran.load());
    }
    {   // 2. a stuck stop: false, and the wait is about wait_ms (not the stop's 3 s)
        const auto t0 = clock::now();
        bool ok = shutdown_stop::stop_bounded([]() { std::this_thread::sleep_for(std::chrono::seconds(3)); }, 500);
        const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(clock::now() - t0).count();
        check("stuck stop returns false", !ok);
        check("stuck stop waits about 500 ms", ms >= 450 && ms < 900, std::to_string(ms) + " ms");
    }
    {   // 3. a stop that takes 200 ms within a 1000 ms wait: true
        bool ok = shutdown_stop::stop_bounded([]() { std::this_thread::sleep_for(std::chrono::milliseconds(200)); }, 1000);
        check("slow but within the wait returns true", ok);
    }
    std::printf("%s\n", failed == 0 ? "ALL PASS" : "FAILED");
    return failed == 0 ? 0 : 1;
}
