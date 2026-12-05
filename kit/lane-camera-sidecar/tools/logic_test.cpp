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
        CHECK(max_ring <= 31, "B: rolling window stays about 1 s");
        for (const Decision &x : all) if (x.phase != Phase::Idle) { CHECK(false, "B: no analysis when blinker off"); break; }
    }

    // C: blinker on, pair not mapped yet: unmapped, nothing picked
    {
        LaneLogic lg(LogicConfig{});
        Step st[] = {{2.0, 30, Blinker::Left}};
        std::vector<Decision> all;
        run(lg, st, 1, &t_end, &max_ring, &all);
        bool any_ready = false;
        for (const Decision &x : all) if (x.phase == Phase::Ready) any_ready = true;
        CHECK(!any_ready, "C: no analysis while the pairs are unmapped");
        CHECK(all.back().phase == Phase::Unmapped, "C: unmapped phase");
    }

    // D: left mapped to pair 10, left on for 2 s: picks only pair 10, at most 5, within 1 s
    {
        LogicConfig cfg;
        cfg.left_pair_tag = 10;
        cfg.right_pair_tag = 9;
        LaneLogic lg(cfg);
        Step st[] = {{2.0, 30, Blinker::Left}};
        std::vector<Decision> all;
        run(lg, st, 1, &t_end, &max_ring, &all);
        Decision last;
        for (const Decision &x : all) if (x.phase == Phase::Ready) last = x;   // last Ready (period may idle the final picture)
        CHECK(last.phase == Phase::Ready, "D: ready once mapped");
        CHECK(last.picks.size() == 5, "D: five pictures picked");
        bool all10 = true, fresh = true;
        for (const PictureRef &p : last.picks) {
            if (p.tag != 10) all10 = false;
            if (t_end - p.t_s > 1.05) fresh = false;
        }
        CHECK(all10, "D: picks come from the left pair only");
        CHECK(fresh, "D: picks are within the last 1 s");
        // picks are every 3rd picture of pair 10 (6 pictures apart in the stream)
        for (size_t i = 1; i < last.picks.size(); ++i)
            CHECK(last.picks[i - 1].index - last.picks[i].index == 6, "D: picks 6 stream pictures apart");
    }

    // E: right side uses the right pair
    {
        LogicConfig cfg;
        cfg.left_pair_tag = 10;
        cfg.right_pair_tag = 9;
        LaneLogic lg(cfg);
        Step st[] = {{1.0, 30, Blinker::Right}};
        std::vector<Decision> all;
        run(lg, st, 1, &t_end, &max_ring, &all);
        Decision last;
        for (const Decision &x : all) if (x.phase == Phase::Ready) last = x;
        CHECK(last.phase == Phase::Ready, "E: right ready");
        bool all9 = !last.picks.empty();
        for (const PictureRef &p : last.picks) if (p.tag != 9) all9 = false;
        CHECK(all9, "E: right picks from pair 9");
    }

    // F: speed drops below the threshold while the blinker is on: not receiving, ring cleared
    {
        LogicConfig cfg;
        cfg.left_pair_tag = 10;
        LaneLogic lg(cfg);
        Step st[] = {{1.0, 30, Blinker::Left}, {1.5, 20, Blinker::Left}};
        Decision d = run(lg, st, 2, &t_end, &max_ring, nullptr);
        CHECK(d.phase == Phase::NotReceiving, "F: below threshold again");
        CHECK(lg.ring_size() == 0, "F: ring cleared when receiving stops");
    }

    // G: inference period 0.3 s: 2 s of pictures at 30/s gives about 6-7 Ready decisions, not 60
    {
        LogicConfig cfg;
        cfg.left_pair_tag = 10;
        cfg.right_pair_tag = 9;
        LaneLogic lg(cfg);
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
