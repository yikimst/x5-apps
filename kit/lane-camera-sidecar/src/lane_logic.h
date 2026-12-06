// SPDX-License-Identifier: GPL-3.0-or-later
// Trigger logic for the lane camera sidecar (pure logic, no I/O).
//   - receive only while the car speed is at or above the threshold (10..40, step 5, default 25)
//   - keep a rolling window of the last window_s seconds of pictures, per arrival
//   - analyse only when a turn signal is on; the picks are the newest pictures of both recorder pairs
//     (rear pair 9: right half = rear camera; side pair 10: left half = left, right half = right side camera)
//   - the pair tags are fixed (verified on the clips, 2026-12-05); Unmapped is not produced any more
#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <vector>

enum class Blinker { None, Left, Right };
enum class Phase { NotReceiving, Idle, Unmapped, Ready };

struct PictureRef {
    int tag;        // pair tag from the SEI (9 or 10)
    double t_s;     // arrival time, seconds
    size_t index;   // picture index in the stream
};

struct LogicConfig {
    int speed_threshold_kmh = 25;   // valid: 10..40 in steps of 5; anything else becomes 25
    double window_s = 2.0;          // rolling window per arrival (0.1.22: 2 s; the motion check backfills it)
    size_t pick_every = 3;          // every Nth picture of one pair (about 0.2 s apart at 15 pictures/s per pair)
    size_t max_pick = 1;            // pictures per pair to decode per trigger (0.1.16: the newest one, 2 inferences)
    double infer_period_s = 0.3;    // minimum time between two Ready decisions
    int rear_tag = 9;               // pair 9: front (left half), rear (right half)
    int side_tag = 10;              // pair 10: left side (left half), right side (right half)
};

struct Decision {
    Phase phase = Phase::Idle;
    std::vector<PictureRef> picks;  // newest first, only when phase == Ready
};

int clamp_threshold(int kmh);
// Stalk byte from operationColumnStalks / IndicatorSteeringColumn: left 0x04|0x08, right 0x01|0x02.
Blinker blinker_from_stalk(uint8_t b);

class LaneLogic {
public:
    explicit LaneLogic(const LogicConfig &cfg);

    // Latest speed (km/h) and blinker state; called when those signals change.
    void set_state(int speed_kmh, Blinker b);

    // Control from the UI app: receive on/off, and the side to analyse (None = no analysis).
    void set_receive(bool receive, Blinker b);

    // One picture arrived; returns what to do with it now.
    Decision on_picture(int tag, double t_s, size_t index);

    size_t ring_size() const { return ring_.size(); }

private:
    LogicConfig cfg_;
    int speed_ = 0;
    Blinker blinker_ = Blinker::None;
    bool receiving_ = false;
    std::deque<PictureRef> ring_;
    bool has_last_ready_ = false;
    double last_ready_t_ = 0.0;
};
