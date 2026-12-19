// Tests of the camera link's retry policy, with a fake receiver and fake time.
#include "../camera_link.h"
#include <cstdio>
#include <string>
#include <vector>

namespace {

struct FakeRx : CameraReceiver {
    std::vector<bool> script;   // the results of the next start() calls; `fallback` after the script ends
    bool fallback = true;
    int starts = 0, stops = 0;
    bool start(std::string *err) override {
        ++starts;
        const bool ok = script.empty() ? fallback : script.front();
        if (!script.empty()) script.erase(script.begin());
        if (!ok && err) *err = "bridge refused";
        return ok;
    }
    void stop() override { ++stops; }
};

int failed = 0;
void check(const char *name, bool ok, const std::string &detail = "") {
    if (!ok) ++failed;
    std::printf("%s %s%s%s\n", ok ? "PASS" : "FAIL", name, ok ? "" : "  ", ok ? "" : detail.c_str());
}

}  // namespace

int main() {
    const int64_t RETRY = 5000, LOST = 3000;

    {   // 1. the join fails: err, no join before the retry time, then a join at the retry time
        FakeRx rx;
        rx.script = {false, true};
        CameraLink cl(rx, RETRY, LOST);
        cl.tick(0);
        check("failed join shows err", cl.status() == "err", cl.status());
        cl.tick(4999);
        check("no join before the retry time", rx.starts == 1, std::to_string(rx.starts));
        cl.tick(5000);
        check("retry at the retry time joins", rx.starts == 2 && cl.status() == "wait", cl.status() + " starts " + std::to_string(rx.starts));
    }
    {   // 2. the join fails again and again: one try per retry time
        FakeRx rx;
        rx.fallback = false;   // every join fails
        CameraLink cl(rx, RETRY, LOST);
        for (int64_t t = 0; t <= 20000; t += 100) cl.tick(t);
        check("failing join is retried every 5 s (about 4 tries in 20 s)", rx.starts == 5, std::to_string(rx.starts));
        check("still err while the joins fail", cl.status() == "err", cl.status());
    }
    {   // 3. packets arrive: ok, and no rejoin while they keep coming
        FakeRx rx;
        CameraLink cl(rx, RETRY, LOST);
        cl.tick(0);
        cl.on_packet(100);
        for (int64_t t = 100; t <= 60000; t += 100) { cl.on_packet(t); cl.tick(t); }
        check("packets keep the status ok", cl.status() == "ok", cl.status());
        check("no leave, no rejoin while packets come", rx.stops == 0 && rx.starts == 1, std::to_string(rx.stops) + "/" + std::to_string(rx.starts));
    }
    {   // 4. joined, no packets at all: wait, then lost after lost_ms, then a rejoin after retry_ms
        FakeRx rx;
        CameraLink cl(rx, RETRY, LOST);
        cl.tick(0);
        cl.tick(2900);
        check("joined without packets is wait", cl.status() == "wait", cl.status());
        cl.tick(3100);
        check("no packets for lost_ms: lost, and the receiver is left", cl.status() == "lost" && rx.stops == 1, cl.status() + " stops " + std::to_string(rx.stops));
        cl.tick(3100 + 4999);
        check("rejoin waits for the retry time", rx.starts == 1, std::to_string(rx.starts));
        cl.tick(3100 + 5000);
        check("rejoin at the retry time: wait again", rx.starts == 2 && cl.status() == "wait", cl.status());
    }
    {   // 5. packets stop after a while: lost after lost_ms without packets, then rejoin
        FakeRx rx;
        CameraLink cl(rx, RETRY, LOST);
        cl.tick(0);
        cl.on_packet(1000);
        cl.tick(3900);
        check("packets stopped 2.9 s ago: still ok", cl.status() == "ok", cl.status());
        cl.tick(4100);
        check("packets stopped 3.1 s ago: lost and left", cl.status() == "lost" && rx.stops == 1, cl.status());
        cl.tick(9100);
        check("rejoin 5 s after the loss", rx.starts == 2, std::to_string(rx.starts));
    }
    {   // 6. a packet while not joined is ignored
        FakeRx rx;
        rx.fallback = false;
        CameraLink cl(rx, RETRY, LOST);
        cl.tick(0);
        cl.on_packet(10);
        check("a packet while the join failed does not make it ok", cl.status() == "err", cl.status());
    }

    std::printf("%s\n", failed == 0 ? "ALL PASS" : "FAILED");
    return failed == 0 ? 0 : 1;
}
