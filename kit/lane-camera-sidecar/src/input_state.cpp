// SPDX-License-Identifier: GPL-3.0-or-later
#include "input_state.h"

namespace {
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
    analyse_ = analyse;
    t_s_ = now_s;
}

SidecarStatus InputState::status(double now_s) const {
    std::lock_guard<std::mutex> g(m_);
    SidecarStatus s;
    if (!has_) return s;   // stub, nothing known
    if (now_s - t_s_ > kStaleS) {
        s.state = "nodata";
        return s;          // no control for over 1 s: the UI app is gone, so receive and analysis stop
    }
    s.state = "ok";
    s.receive = receive_ ? "1" : "0";
    s.analyse = analyse_name(analyse_);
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
