// SPDX-License-Identifier: GPL-3.0-or-later
// The control the sidecar gets from the UI app over the command socket (receive on/off and the
// side to analyse), the car speed (sidecar 0.1.22), and the pipeline's result (phase, warning, score).
// The control is held while the UI app's command connection is up (0.1.126: no timer; the connection ending is nodata). A warning is shown for
// kWarnHoldS after its analysis. The speed is held while the app is up (sent on change); none while it is down.
#pragma once

#include <mutex>
#include <string>
#include "lane_logic.h"
#include "status.h"

constexpr double kCamStaleS = 1.0;   // receive on but no picture for this long: nocam
constexpr double kWarnHoldS = 1.0;   // a warning from the last analysis stays on for this long

class InputState {
public:
    enum class CamLink { Unset, Off, Failed, Joined };   // Joined: the bridge accepted the receiver
    void update(bool receive, Blinker analyse, double now_s);
    // the car speed from the UI app (km/h, < 0 = unknown); time-stamped
    void set_speed(double kmh, double now_s);
    // 0.1.126: the UI app's command connection is up (true) or ended (false). The control and the speed are held while it is up.
    void set_app_connected(bool up);
    void set_ui_shown(bool on);   // 0.1.106: the UI app's MAIN screen shows (the "ui" line)
    bool ui_shown() const;
    // the speed for the check now: km/h, or -1 when unknown or the app is down
    double speed() const;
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
    // state: stub (never updated), ok, nocam (receive on, no picture for kCamStaleS), nodata (app command connection down)
    SidecarStatus status(double now_s) const;
private:
    SidecarStatus status_locked(double now_s) const;   // caller holds m_
    std::string input_text_locked() const;             // caller holds m_ (0.1.31)
    mutable std::mutex m_;
    bool has_ = false;
    bool receive_ = false;
    bool app_up_ = false;   // 0.1.126: the UI app's command connection is open
    bool ui_shown_ = false; // 0.1.106: status is worked only while the MAIN screen shows
    double speed_kmh_ = -1.0;
    double speed_s_ = -1.0;   // time of the last speed line, -1 = none yet
    double ctl_wall_ = 0.0;   // 0.1.31: wall clock (s since the epoch) of the last control line
    double speed_wall_ = 0.0; // 0.1.31: wall clock of the last speed line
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
// Speed line from the UI app: "speed \t <km/h | na>". Returns true for a speed line (kmh = -1 when na or invalid).
bool parse_speed(const std::string &line, double &kmh);
