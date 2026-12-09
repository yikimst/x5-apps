// SPDX-License-Identifier: GPL-3.0-or-later
// status_test: checks the v1 status line for a few states (host only).
#include <cstdio>
#include <string>
#include "../src/input_state.h"
#include "../src/status.h"

static int failures = 0;

// 0.1.61/0.1.31: the line also ends with input, decoder and model (defaults: none, na, na)
static std::string with_tail(const std::string &e) {
    return e.substr(0, e.size() - 1) + "\tnone\tna\tna\n";
}
static void check(bool ok, const char *what) {
    std::printf("%s: %s\n", ok ? "ok  " : "FAIL", what);
    if (!ok) failures++;
}

int main() {
    SidecarStatus s;
    check(format_status(s) == with_tail("status\t1\tstub\tna\tna\tna\t0\tna\t0\tna\tna\n"), "stub line");

    s.state = "ok";
    s.receive = "1";
    s.analyse = "left";
    s.has_phase = true;
    s.phase = Phase::Ready;
    s.mapped = true;
    s.has_score = true;
    s.score = 3.456;
    s.warn = true;
    s.camera = "ok";
    check(format_status(s) == with_tail("status\t1\tok\t1\tleft\tready\t1\t3.46\t1\tok\tna\n"), "running, analysing left, ready, warn, camera ok");
    s.analysis = "analysis 12: WARN, score 3.46 (left 0.00 right 3.46), picks 4, decoded 4";
    check(format_status(s) == with_tail("status\t1\tok\t1\tleft\tready\t1\t3.46\t1\tok\tanalysis 12: WARN, score 3.46 (left 0.00 right 3.46), picks 4, decoded 4\n"),
          "the analysis text is the last field");
    s.analysis = "na";

    s.analyse = "none";
    s.receive = "0";
    s.phase = Phase::NotReceiving;
    s.has_score = false;
    s.warn = false;
    s.mapped = false;
    s.camera = "off";
    check(format_status(s) == with_tail("status\t1\tok\t0\tnone\tnot_receiving\t0\tna\t0\toff\tna\n"), "not receiving, no analysis, camera off");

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
    in.note_picture(10.4);   // receiving needs a picture too
    SidecarStatus ok = in.status(10.5);
    check(ok.state == "ok" && ok.receive == "1" && ok.analyse == "right", "state: ok within 1 s");
    SidecarStatus late = in.status(11.5);
    check(late.state == "nodata" && late.receive == "na" && late.analyse == "na", "state: nodata after 1 s");

    // camera: receiving with no picture is nocam; not receiving does not need a camera
    InputState cam;
    cam.update(true, Blinker::Left, 20.0);
    check(cam.status(20.1).state == "nocam", "camera: receiving, no picture yet -> nocam");
    cam.note_picture(20.2);
    check(cam.status(20.5).state == "ok", "camera: picture 0.3 s ago -> ok");
    cam.update(true, Blinker::Left, 21.4);   // keep the control fresh
    check(cam.status(21.5).state == "nocam", "camera: picture 1.3 s ago -> nocam");
    cam.update(false, Blinker::None, 21.6);
    check(cam.status(21.7).state == "ok", "camera: not receiving -> ok without a picture");
    cam.update(true, Blinker::None, 22.0);
    check(cam.status(22.1).state == "nocam", "camera: receiving again, picture still old -> nocam");
    cam.note_picture(22.05);
    check(cam.status(22.5).state == "ok", "camera: fresh picture clears nocam");
    check(cam.status(23.5).state == "nodata", "camera: nodata wins once control is stale");

    // camera link: the status line carries it even before any control (stub) and after nodata
    InputState link;
    check(link.status(1.0).camera == "na", "camera: na before the link is known");
    link.set_camera_link(InputState::CamLink::Off);
    check(link.status(1.0).camera == "off", "camera: off with --no-avb");
    link.set_camera_link(InputState::CamLink::Failed);
    check(link.status(1.0).camera == "err", "camera: err when the bridge refuses");
    link.set_camera_link(InputState::CamLink::Joined);
    check(link.status(1.0).camera == "wait", "camera: joined, no packet yet -> wait");
    link.note_packet(2.0);
    check(link.status(2.5).camera == "ok", "camera: packet 0.5 s ago -> ok");
    check(link.status(3.5).camera == "lost", "camera: packet 1.5 s ago -> lost");
    link.update(true, Blinker::Left, 3.4);
    check(link.status(3.5).camera == "lost" && link.status(3.5).state == "nocam", "camera: lost also shows in state (nocam)");
    check(link.status(9.0).camera == "lost" && link.status(9.0).state == "nodata", "camera: nodata does not hide the camera link");

    std::printf(failures == 0 ? "status_test: all checks passed\n" : "status_test: %d check(s) failed\n", failures);
    return failures == 0 ? 0 : 1;
}
