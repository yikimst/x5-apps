// SPDX-License-Identifier: GPL-3.0-or-later
#include "input_state.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <ctime>

namespace {
double wall_s() {
    return std::chrono::duration<double>(std::chrono::system_clock::now().time_since_epoch()).count();
}
// HH:MM:SS.mmm of a wall-clock time (0.1.31)
std::string clock_text(double w) {
    if (w <= 0.0) return "-";
    time_t sec = static_cast<time_t>(w);
    struct tm tm;
    localtime_r(&sec, &tm);
    char b[24];
    std::snprintf(b, sizeof b, "%02d:%02d:%02d.%03d", tm.tm_hour, tm.tm_min, tm.tm_sec,
                  static_cast<int>((w - static_cast<double>(sec)) * 1000.0));
    return b;
}
const char *analyse_name(Blinker b) {
    switch (b) {
        case Blinker::Left: return "left";
        case Blinker::Right: return "right";
        default: return "none";
    }
}
}  // namespace

void InputState::update(bool receive, Blinker analyse, double now_s) {
    std::lock_guard<std::mutex> g(m_);
    has_ = true;
    receive_ = receive;
    // 0.1.94: a change of side starts a new analysis: the warn of the old side is not held over to the new one
    if (analyse != analyse_) {
        warn_ = false;
        warn_s_ = -1.0;
    }
    analyse_ = analyse;
    t_s_ = now_s;
    ctl_wall_ = wall_s();
}

void InputState::set_app_connected(bool up) {
    std::lock_guard<std::mutex> g(m_);
    app_up_ = up;
    if (!up) receive_ = false;
}

void InputState::set_speed(double kmh, double now_s) {
    std::lock_guard<std::mutex> g(m_);
    speed_kmh_ = kmh;
    speed_s_ = now_s;
    speed_wall_ = wall_s();
}

double InputState::speed() const {
    std::lock_guard<std::mutex> g(m_);
    if (!app_up_ || speed_s_ < 0.0 || speed_kmh_ < 0.0) return -1.0;   // 0.1.126: held while the app is connected (sent on change)
    return speed_kmh_;
}

void InputState::control(bool &receive, Blinker &analyse) const {
    std::lock_guard<std::mutex> g(m_);
    receive = has_ && app_up_ && receive_;   // 0.1.126: receive stops when the app is gone
    analyse = has_ ? analyse_ : Blinker::None;
}

void InputState::set_ui_shown(bool on) {
    std::lock_guard<std::mutex> g(m_);
    ui_shown_ = on;
}

bool InputState::ui_shown() const {
    std::lock_guard<std::mutex> g(m_);
    return ui_shown_;
}

void InputState::note_picture(double now_s) {
    std::lock_guard<std::mutex> g(m_);
    pic_s_ = now_s;
}

void InputState::set_result(Phase phase, bool analysed, bool warn, bool has_score, double score, double now_s) {
    std::lock_guard<std::mutex> g(m_);
    has_phase_ = true;
    phase_ = phase;
    if (analysed) {
        warn_ = warn;
        warn_s_ = now_s;
        has_score_ = has_score;
        score_ = score;
    }
}

void InputState::set_analysis(const std::string &text) {
    std::lock_guard<std::mutex> g(m_);
    analysis_ = text;
}

void InputState::set_camera_link(CamLink link) {
    std::lock_guard<std::mutex> g(m_);
    link_ = link;
}

void InputState::note_packet(double now_s) {
    std::lock_guard<std::mutex> g(m_);
    pkt_s_ = now_s;
}

SidecarStatus InputState::status(double now_s) const {
    std::lock_guard<std::mutex> g(m_);
    SidecarStatus s = status_locked(now_s);
    switch (link_) {
        case CamLink::Unset: s.camera = "na"; break;
        case CamLink::Off: s.camera = "off"; break;
        case CamLink::Failed: s.camera = "err"; break;
        case CamLink::Joined:
            if (pkt_s_ < 0.0) s.camera = "wait";
            else s.camera = (now_s - pkt_s_ > kCamStaleS) ? "lost" : "ok";
            break;
    }
    return s;
}

SidecarStatus InputState::status_locked(double now_s) const {
    SidecarStatus s;
    if (!has_) return s;   // stub, nothing known
    s.analysis = analysis_;
    s.input = input_text_locked();
    if (!app_up_) {   // 0.1.126: the app's command connection is gone (not a timer)
        s.state = "nodata";
        return s;          // no control for over 1 s: the UI app is gone, so receive and analysis stop
    }
    s.state = "ok";
    s.receive = receive_ ? "1" : "0";
    s.analyse = analyse_name(analyse_);
    // the fixed pair tags are always mapped (see lane_logic.h)
    s.mapped = true;
    if (has_phase_) {
        s.has_phase = true;
        s.phase = phase_;
    }
    s.has_score = has_score_;
    s.score = score_;
    s.warn = warn_ && warn_s_ >= 0.0 && now_s - warn_s_ <= kWarnHoldS;
    // receiving with no picture for over kCamStaleS (or none yet): the camera is not available
    if (receive_ && (pic_s_ < 0.0 || now_s - pic_s_ > kCamStaleS)) s.state = "nocam";
    return s;
}

bool parse_set(const std::string &line, bool &receive, Blinker &analyse) {
    std::string l = line;
    while (!l.empty() && (l.back() == '\n' || l.back() == '\r')) l.pop_back();
    size_t t1 = l.find('\t');
    if (t1 == std::string::npos || l.compare(0, t1, "set") != 0) return false;
    size_t t2 = l.find('\t', t1 + 1);
    if (t2 == std::string::npos) return false;
    std::string rv = l.substr(t1 + 1, t2 - t1 - 1), an = l.substr(t2 + 1);
    if (rv == "1") receive = true;
    else if (rv == "0") receive = false;
    else return false;
    if (an == "left") analyse = Blinker::Left;
    else if (an == "right") analyse = Blinker::Right;
    else if (an == "none") analyse = Blinker::None;
    else return false;
    return true;
}

bool parse_speed(const std::string &line, double &kmh) {
    kmh = -1.0;
    std::string l = line;
    while (!l.empty() && (l.back() == '\n' || l.back() == '\r')) l.pop_back();
    size_t t1 = l.find('\t');
    if (t1 == std::string::npos || l.compare(0, t1, "speed") != 0) return false;
    const std::string v = l.substr(t1 + 1);
    if (v == "na") return true;
    char *end = nullptr;
    const double x = std::strtod(v.c_str(), &end);
    if (end == v.c_str() || *end != '\0' || !(x >= 0.0) || x > 300.0) return true;   // invalid: unknown
    kmh = x;
    return true;
}

std::string InputState::input_text_locked() const {
    const std::string ctl = has_ ? std::string(receive_ ? "receive on" : "receive off") + ", " + analyse_name(analyse_) +
                                       " at " + clock_text(ctl_wall_)
                                 : std::string("no control yet");
    std::string spd;
    if (speed_s_ < 0.0) {
        spd = "no speed yet";
    } else if (speed_kmh_ < 0.0) {
        spd = "speed na at " + clock_text(speed_wall_);
    } else {
        char b[48];
        std::snprintf(b, sizeof b, "speed %.1f km/h at ", speed_kmh_);
        spd = std::string(b) + clock_text(speed_wall_);
    }
    return ctl + "; " + spd;
}
