// SPDX-License-Identifier: GPL-3.0-or-later
#include "lane_logic.h"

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

void LaneLogic::set_receive(bool receive, Blinker b) {
    blinker_ = b;
    receiving_ = receive;
    if (!receiving_) {
        ring_.clear();
        has_last_ready_ = false;
    }
}

Decision LaneLogic::on_picture(int tag, double t_s, size_t index) {
    Decision d;
    if (!receiving_) {
        d.phase = Phase::NotReceiving;
        return d;
    }
    ring_.push_back({tag, t_s, index});
    while (!ring_.empty() && t_s - ring_.front().t_s > cfg_.window_s) ring_.pop_front();

    if (blinker_ == Blinker::None) {
        d.phase = Phase::Idle;
        return d;
    }
    int pair = blinker_ == Blinker::Left ? cfg_.left_pair_tag : cfg_.right_pair_tag;
    if (pair < 0) {
        d.phase = Phase::Unmapped;
        return d;
    }
    if (has_last_ready_ && t_s - last_ready_t_ < cfg_.infer_period_s) {
        d.phase = Phase::Idle;   // inference period not over yet
        return d;
    }
    has_last_ready_ = true;
    last_ready_t_ = t_s;
    size_t seen = 0;
    for (auto it = ring_.rbegin(); it != ring_.rend() && d.picks.size() < cfg_.max_pick; ++it) {
        if (it->tag != pair) continue;
        if (seen++ % cfg_.pick_every == 0) d.picks.push_back(*it);
    }
    d.phase = Phase::Ready;
    return d;
}
