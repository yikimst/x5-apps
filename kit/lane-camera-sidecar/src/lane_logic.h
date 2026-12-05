// SPDX-License-Identifier: GPL-3.0-or-later
// Trigger logic for the lane camera sidecar (pure logic, no I/O).
//   - receive only while the car speed is at or above the threshold (10..40, step 5, default 25)
//   - keep a rolling window of the last window_s seconds of pictures, per arrival
//   - analyse only when a turn signal is on, and only the pair mapped to that side
//   - the left/right pair tags are not known yet (-1): no analysis until they are set
#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <vector>

enum class Blinker { None, Left, Right };
enum class Phase { NotReceiving, Idle, Unmapped, Ready };

struct PictureRef {
    int tag;        // pair tag from the SEI (9 or 10 in the all-cameras view)
    double t_s;     // arrival time, seconds
    size_t index;   // picture index in the stream
};

struct LogicConfig {
    int speed_threshold_kmh = 25;   // valid: 10..40 in steps of 5; anything else becomes 25
    double window_s = 1.0;          // rolling window per arrival
    size_t pick_every = 3;          // every Nth picture of the side's pair
    size_t max_pick = 5;            // pictures to decode per trigger
    double infer_period_s = 0.3;    // minimum time between two Ready decisions
    int left_pair_tag = -1;         // -1: not mapped yet
    int right_pair_tag = -1;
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
