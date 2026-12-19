#include "camera_link.h"

CameraLink::CameraLink(CameraReceiver &rx, int64_t retry_ms, int64_t lost_ms)
    : rx_(rx), retry_ms_(retry_ms), lost_ms_(lost_ms) {}

void CameraLink::try_join(int64_t now_ms) {
    std::string err;
    if (rx_.start(&err)) {
        st_ = State::Joined;
        joined_at_ = now_ms;
        last_pkt_ = -1;
        err_.clear();
    } else {
        st_ = State::Failed;
        err_ = err;
        next_try_ = now_ms + retry_ms_;
    }
}

void CameraLink::tick(int64_t now_ms) {
    switch (st_) {
    case State::Idle:
        try_join(now_ms);
        break;
    case State::Failed:
    case State::Lost:
        if (now_ms >= next_try_) try_join(now_ms);
        break;
    case State::Joined: {
        const int64_t since = last_pkt_ >= 0 ? last_pkt_ : joined_at_;
        if (now_ms - since > lost_ms_) {   // no packets for lost_ms: leave, and join again after retry_ms
            rx_.stop();
            st_ = State::Lost;
            next_try_ = now_ms + retry_ms_;
        }
        break;
    }
    }
}

void CameraLink::on_packet(int64_t now_ms) {
    if (st_ == State::Joined) last_pkt_ = now_ms;
}

std::string CameraLink::status() const {
    switch (st_) {
    case State::Idle: return "na";
    case State::Failed: return "err";
    case State::Lost: return "lost";
    case State::Joined: return last_pkt_ < 0 ? "wait" : "ok";
    }
    return "na";
}
