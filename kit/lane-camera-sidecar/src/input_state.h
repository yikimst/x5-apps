// SPDX-License-Identifier: GPL-3.0-or-later
// The control the sidecar gets from the UI app over the command socket (receive on/off and the
// side to analyse), and the pipeline's result (phase, warning, score). Each update is time-stamped;
// a control older than kStaleS is "nodata" (stop). A warning is shown for kWarnHoldS after its analysis.
#pragma once

#include <mutex>
#include <string>
#include "lane_logic.h"
#include "status.h"

constexpr double kStaleS = 1.0;      // no control for this long: nodata (stop)
constexpr double kCamStaleS = 1.0;   // receive on but no picture for this long: nocam
constexpr double kWarnHoldS = 1.0;   // a warning from the last analysis stays on for this long

class InputState {
public:
    enum class CamLink { Unset, Off, Failed, Joined };   // Joined: the bridge accepted the receiver
    void update(bool receive, Blinker analyse, double now_s);
    // the last control from the UI app (false / none before the first one)
    void control(bool &receive, Blinker &analyse) const;
    void set_camera_link(CamLink link);
    // a packet arrived from the bridge (any H.264 data, before any picture is cut from it)
    void note_packet(double now_s);
    // a picture of a recorder pair arrived from the camera
    void note_picture(double now_s);
    // the pipeline's result: its phase; when analysed, the warning and the score of that analysis
    void set_result(Phase phase, bool analysed, bool warn, bool has_score, double score, double now_s);
    // the text of the last analysis (shown on the UI's Status page)
    void set_analysis(const std::string &text);
    // state: stub (never updated), ok, nocam (receive on, no picture for kCamStaleS), nodata (no control for kStaleS)
    SidecarStatus status(double now_s) const;
private:
    SidecarStatus status_locked(double now_s) const;   // caller holds m_
    mutable std::mutex m_;
    bool has_ = false;
    bool receive_ = false;
    Blinker analyse_ = Blinker::None;
    double t_s_ = 0.0;
    double pic_s_ = -1.0;   // last picture, -1 = none yet
    CamLink link_ = CamLink::Unset;
    double pkt_s_ = -1.0;   // last bridge packet, -1 = none yet
    bool has_phase_ = false;
    Phase phase_ = Phase::Idle;
    bool warn_ = false;
    double warn_s_ = -1.0;  // time of the last analysis, -1 = none yet
    bool has_score_ = false;
    double score_ = 0.0;
    std::string analysis_ = "na";
};

// Command line from the UI app: "set \t <0|1> \t <left|right|none>" (receive, analyse side).
bool parse_set(const std::string &line, bool &receive, Blinker &analyse);
