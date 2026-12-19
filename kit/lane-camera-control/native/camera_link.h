// The camera link's retry policy: join the AVB stream, retry when the join fails, and rejoin when the packets stop.
// No I/O here: the receiver is given (CameraReceiver), and the time is given by the caller (ms, monotonic).
#pragma once
#include <cstdint>
#include <string>

struct CameraReceiver {
    virtual ~CameraReceiver() {}
    virtual bool start(std::string *err) = 0;   // joins the stream; false + err when it cannot
    virtual void stop() = 0;                    // leaves the stream
};

class CameraLink {
public:
    enum class State { Idle, Joined, Failed, Lost };

    // retry_ms: the wait before a new join after a failed join or a loss; lost_ms: no packets this long = lost
    CameraLink(CameraReceiver &rx, int64_t retry_ms, int64_t lost_ms);

    // drives the joins, the retries and the loss; call it every 100 ms or so
    void tick(int64_t now_ms);
    // a packet came from the stream
    void on_packet(int64_t now_ms);

    // the status as the UI shows it: na (not started), err (join failed), wait (joined, no packets yet), ok, lost (rejoin pending)
    std::string status() const;
    State state() const { return st_; }
    const std::string &last_error() const { return err_; }

private:
    void try_join(int64_t now_ms);

    CameraReceiver &rx_;
    int64_t retry_ms_;
    int64_t lost_ms_;
    State st_ = State::Idle;
    int64_t next_try_ = 0;
    int64_t joined_at_ = 0;
    int64_t last_pkt_ = -1;
    std::string err_;
};
