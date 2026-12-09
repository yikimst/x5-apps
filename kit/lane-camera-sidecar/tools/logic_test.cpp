// SPDX-License-Identifier: GPL-3.0-or-later
// logic_test: scripted drives through LaneLogic (host only). Pictures arrive at 30/s,
// pair tags alternate 10, 9 like the recorder's all-cameras view.
#include <cstdio>
#include <cstdlib>
#include "../src/lane_logic.h"

static int failures = 0;
#define CHECK(cond, msg) do { if (!(cond)) { std::printf("FAIL: %s\n", msg); failures++; } } while (0)

struct Step { double until_s; int speed; Blinker b; };

// Run the timeline; returns the last decision and the max ring size seen.
static Decision run(LaneLogic &lg, const Step *steps, size_t n_steps, double *t_end, size_t *max_ring,
                    std::vector<Decision> *all) {
    Decision last;
    size_t idx = 0;
    double t = 0.0;
    size_t s = 0;
    *max_ring = 0;
    while (s < n_steps) {
        lg.set_state(steps[s].speed, steps[s].b);
        while (t < steps[s].until_s) {
            int tag = (idx % 2 == 0) ? 10 : 9;
            last = lg.on_picture(tag, t, idx);
            if (all) all->push_back(last);
            if (lg.ring_size() > *max_ring) *max_ring = lg.ring_size();
            idx++;
            t = idx / 30.0;
        }
        s++;
    }
    *t_end = t;
    return last;
}

int main() {
    // thresholds
    CHECK(clamp_threshold(12) == 25, "12 km/h becomes 25");
    CHECK(clamp_threshold(30) == 30, "30 km/h stays");
    CHECK(clamp_threshold(40) == 40, "40 km/h stays");
    CHECK(clamp_threshold(45) == 25, "45 km/h becomes 25");
    CHECK(clamp_threshold(0) == 25, "0 becomes 25");

    // stalk bits
    CHECK(blinker_from_stalk(0x04) == Blinker::Left, "0x04 is left");
    CHECK(blinker_from_stalk(0x08) == Blinker::Left, "0x08 is left");
    CHECK(blinker_from_stalk(0x01) == Blinker::Right, "0x01 is right");
    CHECK(blinker_from_stalk(0x02) == Blinker::Right, "0x02 is right");
    CHECK(blinker_from_stalk(0x00) == Blinker::None, "0x00 is none");

    double t_end = 0.0;
    size_t max_ring = 0;

    // A: below the threshold, blinker on: nothing received, ring empty
    {
        LaneLogic lg(LogicConfig{});
        Step st[] = {{3.0, 20, Blinker::Left}};
        Decision d = run(lg, st, 1, &t_end, &max_ring, nullptr);
        CHECK(d.phase == Phase::NotReceiving, "A: below threshold is not receiving");
        CHECK(lg.ring_size() == 0, "A: ring empty below threshold");
    }

    // B: above the threshold, blinker off for 5 s: idle, ring keeps at most 1 s (30 pictures + 1)
    {
        LaneLogic lg(LogicConfig{});
        Step st[] = {{5.0, 30, Blinker::None}};
        std::vector<Decision> all;
        Decision d = run(lg, st, 1, &t_end, &max_ring, &all);
        CHECK(d.phase == Phase::Idle, "B: blinker off is idle");
        CHECK(max_ring <= 46, "B: rolling window stays about 1.5 s (30 pictures a second)");
        for (const Decision &x : all) if (x.phase != Phase::Idle) { CHECK(false, "B: no analysis when blinker off"); break; }
    }

    // C: pairs are fixed (rear 9, side 10): blinker on is Ready, with picks from both pairs
    {
        LaneLogic lg(LogicConfig{});
        Step st[] = {{2.0, 30, Blinker::Left}};
        std::vector<Decision> all;
        run(lg, st, 1, &t_end, &max_ring, &all);
        bool any_ready = false, both = false;
        for (const Decision &x : all) {
            if (x.phase != Phase::Ready) continue;
            any_ready = true;
            bool has9 = false, has10 = false;
            for (const PictureRef &p : x.picks) { if (p.tag == 9) has9 = true; if (p.tag == 10) has10 = true; }
            if (has9 && has10) both = true;
        }
        CHECK(any_ready, "C: ready with the blinker on");
        CHECK(both, "C: picks come from both pairs");
        for (const Decision &x : all) if (x.phase == Phase::Unmapped) { CHECK(false, "C: no unmapped phase"); break; }
    }

    // D: blinker on for 2 s: max_pick (1) picture per pair, the newest, within 1 s
    {
        LaneLogic lg(LogicConfig{});
        Step st[] = {{2.0, 30, Blinker::Left}};
        std::vector<Decision> all;
        run(lg, st, 1, &t_end, &max_ring, &all);
        Decision last;
        for (const Decision &x : all) if (x.phase == Phase::Ready) last = x;   // last Ready (period may idle the final picture)
        CHECK(last.phase == Phase::Ready, "D: ready");
        size_t n9 = 0, n10 = 0;
        for (const PictureRef &p : last.picks) { if (p.tag == 9) n9++; if (p.tag == 10) n10++; }
        CHECK(n9 == 1 && n10 == 1, "D: one picture per pair (0.1.16)");
        bool fresh = true;
        for (const PictureRef &p : last.picks) if (t_end - p.t_s > 1.05) fresh = false;
        CHECK(fresh, "D: picks are within the last 1 s");
        // same pair: every 3rd picture of that pair, i.e. 6 stream pictures apart (pairs alternate)
        for (size_t i = 0; i < last.picks.size(); ++i)
            for (size_t j = i + 1; j < last.picks.size(); ++j)
                if (last.picks[i].tag == last.picks[j].tag)
                    CHECK(last.picks[i].index - last.picks[j].index == 6, "D: same-pair picks 6 stream pictures apart");
    }

    // E: right blinker uses the same pairs (the side half is chosen by the inferencer, not here)
    {
        LaneLogic lg(LogicConfig{});
        Step st[] = {{1.0, 30, Blinker::Right}};
        std::vector<Decision> all;
        run(lg, st, 1, &t_end, &max_ring, &all);
        Decision last;
        for (const Decision &x : all) if (x.phase == Phase::Ready) last = x;
        CHECK(last.phase == Phase::Ready, "E: right ready");
        size_t n9 = 0, n10 = 0;
        for (const PictureRef &p : last.picks) { if (p.tag == 9) n9++; if (p.tag == 10) n10++; }
        CHECK(n9 > 0 && n10 > 0, "E: right picks from both pairs");
    }

    // F: speed drops below the threshold while the blinker is on: not receiving, ring cleared
    {
        LaneLogic lg(LogicConfig{});
        Step st[] = {{1.0, 30, Blinker::Left}, {1.5, 20, Blinker::Left}};
        Decision d = run(lg, st, 2, &t_end, &max_ring, nullptr);
        CHECK(d.phase == Phase::NotReceiving, "F: below threshold again");
        CHECK(lg.ring_size() == 0, "F: ring cleared when receiving stops");
    }

    // G: inference period 0.3 s: 2 s of pictures at 30/s gives about 6-7 Ready decisions, not 60
    {
        LaneLogic lg(LogicConfig{});
        Step st[] = {{2.0, 30, Blinker::Left}};
        std::vector<Decision> all;
        run(lg, st, 1, &t_end, &max_ring, &all);
        size_t ready = 0;
        for (const Decision &x : all) if (x.phase == Phase::Ready) ready++;
        CHECK(ready >= 5 && ready <= 8, "G: Ready limited to the inference period");
    }

    if (failures == 0) std::printf("logic_test: all checks passed\n");
    else std::printf("logic_test: %d check(s) failed\n", failures);
    return failures == 0 ? 0 : 1;
}
