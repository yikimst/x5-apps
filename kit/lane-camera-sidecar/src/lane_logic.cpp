// SPDX-License-Identifier: GPL-3.0-or-later
#include "lane_logic.h"

#include <algorithm>

int clamp_threshold(int kmh) {
    if (kmh < 10 || kmh > 40 || kmh % 5 != 0) return 25;
    return kmh;
}

Blinker blinker_from_stalk(uint8_t b) {
    if (b & 0x0C) return Blinker::Left;
    if (b & 0x03) return Blinker::Right;
    return Blinker::None;
}

LaneLogic::LaneLogic(const LogicConfig &cfg) : cfg_(cfg) {
    cfg_.speed_threshold_kmh = clamp_threshold(cfg.speed_threshold_kmh);
}

void LaneLogic::set_state(int speed_kmh, Blinker b) {
    speed_ = speed_kmh;
    set_receive(speed_kmh >= cfg_.speed_threshold_kmh, b);
}

void LaneLogic::forget_pictures() {
    has_[0] = has_[1] = false;
}

void LaneLogic::set_receive(bool receive, Blinker b) {
    // the history starts when the signal comes on (or changes side): nothing from before it is kept
    if (!receive || !receiving_ || b != blinker_) forget_pictures();
    blinker_ = b;
    receiving_ = receive;
    if (!receiving_) has_last_ready_ = false;
}

Decision LaneLogic::on_picture(int tag, double t_s, size_t index) {
    Decision d;
    if (!receiving_) {
        d.phase = Phase::NotReceiving;
        return d;
    }
    const int k = tag == cfg_.rear_tag ? 0 : (tag == cfg_.side_tag ? 1 : -1);
    if (k >= 0) {   // only the newest picture of each pair is kept
        latest_[k] = {tag, t_s, index};
        has_[k] = true;
    }

    if (blinker_ == Blinker::None) {
        d.phase = Phase::Idle;
        return d;
    }
    if (has_last_ready_ && t_s - last_ready_t_ < cfg_.infer_period_s) {
        d.phase = Phase::Idle;   // inference period not over yet
        return d;
    }

    for (int i = 0; i < 2; ++i)
        if (has_[i]) d.picks.push_back(latest_[i]);
    if (d.picks.empty()) {
        d.phase = Phase::Idle;
        return d;
    }
    std::sort(d.picks.begin(), d.picks.end(), [](const PictureRef &a, const PictureRef &b) { return a.t_s > b.t_s; });
    has_last_ready_ = true;
    last_ready_t_ = t_s;
    d.phase = Phase::Ready;
    return d;
}
