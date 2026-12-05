// SPDX-License-Identifier: GPL-3.0-or-later
// The control the sidecar gets from the UI app over the command socket: receive on/off and the
// side to analyse. Each update is time-stamped; a control older than kStaleS is "nodata" (stop).
#pragma once

#include <mutex>
#include <string>
#include "lane_logic.h"
#include "status.h"

constexpr double kStaleS = 1.0;      // no control for this long: nodata (stop)
constexpr double kCamStaleS = 1.0;  // receive on but no picture for this long: nocam

class InputState {
public:
    enum class CamLink { Unset, Off, Failed, Joined };   // Joined: the bridge accepted the receiver
    void update(bool receive, Blinker analyse, double now_s);
    void set_camera_link(CamLink link);
    // a packet arrived from the bridge (any H.264 data, before any picture is cut from it)
    void note_packet(double now_s);
    // a picture arrived from the camera (called by the pipeline, once there is one)
    void note_picture(double now_s);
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
};

// Command line from the UI app: "set \t <0|1> \t <left|right|none>" (receive, analyse side).
bool parse_set(const std::string &line, bool &receive, Blinker &analyse);
