// SPDX-License-Identifier: GPL-3.0-or-later
// status_test: checks the v1 status line for a few states (host only).
#include <cstdio>
#include <string>
#include "../src/input_state.h"
#include "../src/status.h"

static int failures = 0;
static void check(bool ok, const char *what) {
    std::printf("%s: %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) failures++;
}

int main() {
    SidecarStatus s;
    check(format_status(s) == "status\t1\tstub\tna\tna\tna\t0\tna\t0\n", "stub line");

    s.state = "ok";
    s.receive = "1";
    s.analyse = "left";
    s.has_phase = true;
    s.phase = Phase::Ready;
    s.mapped = true;
    s.has_score = true;
    s.score = 3.456;
    s.warn = true;
    check(format_status(s) == "status\t1\tok\t1\tleft\tready\t1\t3.46\t1\n", "running, analysing left, ready, warn");

    s.analyse = "none";
    s.receive = "0";
    s.phase = Phase::NotReceiving;
    s.has_score = false;
    s.warn = false;
    s.mapped = false;
    check(format_status(s) == "status\t1\tok\t0\tnone\tnot_receiving\t0\tna\t0\n", "not receiving, no analysis");

    // command parsing
    bool rcv = false;
    Blinker an = Blinker::None;
    check(parse_set("set\t1\tleft\n", rcv, an) && rcv && an == Blinker::Left, "parse: receive, analyse left");
    check(parse_set("set\t0\tnone", rcv, an) && !rcv && an == Blinker::None, "parse: stop (no newline)");
    check(parse_set("set\t1\tright", rcv, an) && rcv && an == Blinker::Right, "parse: receive, analyse right");
    check(!parse_set("set\t2\tleft", rcv, an), "parse: receive value other than 0/1 refused");
    check(!parse_set("set\t1\tup", rcv, an), "parse: unknown side refused");
    check(!parse_set("get\t1\tleft", rcv, an), "parse: unknown verb refused");

    // input state: stub, ok, nodata (nodata = stop)
    InputState in;
    check(in.status(10.0).state == "stub", "state: stub before any update");
    in.update(true, Blinker::Right, 10.0);
    SidecarStatus ok = in.status(10.5);
    check(ok.state == "ok" && ok.receive == "1" && ok.analyse == "right", "state: ok within 1 s");
    SidecarStatus late = in.status(11.5);
    check(late.state == "nodata" && late.receive == "na" && late.analyse == "na", "state: nodata after 1 s");

    std::printf(failures == 0 ? "status_test: all checks passed\n" : "status_test: %d check(s) failed\n", failures);
    return failures == 0 ? 0 : 1;
}
