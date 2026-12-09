// SPDX-License-Identifier: GPL-3.0-or-later
// Status line of the sidecar, protocol v1 (see README). Pure formatting, no I/O.
#pragma once

#include <string>
#include "lane_logic.h"

struct SidecarStatus {
    std::string state = "stub";   // stub (no source yet), ok (pipeline running)
    std::string receive = "na";   // 0, 1 or na
    std::string analyse = "na";   // left, right, none or na
    bool has_phase = false;
    Phase phase = Phase::NotReceiving;
    bool mapped = false;          // both pair tags are set
    bool has_score = false;
    double score = 0.0;
    bool warn = false;
    // camera (bridge) link: na (not known), off (--no-avb), err (bridge refused), wait (joined, no packet yet),
    // ok (packet within 1 s), lost (no packet for over 1 s)
    std::string camera = "na";
    // the last analysis of this run, as one text line without tabs (e.g. "analysis 12: WARN, score ...");
    // na before the first analysis. Field 11 of the line (after camera), added in 0.1.14.
    std::string analysis = "na";
    // 0.1.31: what the UI sent and when (wall clock): the control and the car speed. Field 12 of the line.
    std::string input = "none";
    // 0.1.61: the decoder and the model, as asked and in use (text, no tabs). Fields 13 and 14 of the line.
    std::string decoder = "na";
    std::string model = "na";
};

// One line, tab-separated, ended by '\n':
//   status \t 1 \t state \t receive 0|1|na \t analyse left|right|none|na \t phase|na \t mapped 0|1 \t score|na \t warn 0|1 \t camera off|err|wait|ok|lost|na \t analysis text|na
std::string format_status(const SidecarStatus &s);
