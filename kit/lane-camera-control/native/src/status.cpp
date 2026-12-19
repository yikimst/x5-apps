// SPDX-License-Identifier: GPL-3.0-or-later
#include "status.h"

#include <cstdio>

namespace {

const char *phase_name(Phase p) {
    switch (p) {
        case Phase::NotReceiving: return "not_receiving";
        case Phase::Idle: return "idle";
        case Phase::Unmapped: return "unmapped";
        case Phase::Ready: return "ready";
    }
    return "na";
}

}  // namespace

std::string format_status(const SidecarStatus &s) {
    char score[16];
    if (s.has_score) std::snprintf(score, sizeof score, "%.2f", s.score);
    else std::snprintf(score, sizeof score, "na");
    std::string out = "status\t1\t" + s.state + "\t" + s.receive + "\t" + s.analyse + "\t";
    out += s.has_phase ? phase_name(s.phase) : "na";
    out += "\t" + std::string(s.mapped ? "1" : "0") + "\t" + score + "\t" + (s.warn ? "1" : "0") + "\t" + s.camera +
           "\t" + s.analysis + "\t" + s.input + "\t" + s.decoder + "\t" + s.model + "\n";
    return out;
}
