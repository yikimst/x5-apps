// SPDX-License-Identifier: GPL-3.0-or-later
// The control the sidecar gets from the UI app over the command socket: receive on/off and the
// side to analyse. Each update is time-stamped; a control older than kStaleS is "nodata" (stop).
#pragma once

#include <mutex>
#include <string>
#include "lane_logic.h"
#include "status.h"

constexpr double kStaleS = 1.0;

class InputState {
public:
    void update(bool receive, Blinker analyse, double now_s);
    SidecarStatus status(double now_s) const;   // state: stub (never updated), ok, nodata
private:
    mutable std::mutex m_;
    bool has_ = false;
    bool receive_ = false;
    Blinker analyse_ = Blinker::None;
    double t_s_ = 0.0;
};

// Command line from the UI app: "set \t <0|1> \t <left|right|none>" (receive, analyse side).
bool parse_set(const std::string &line, bool &receive, Blinker &analyse);
