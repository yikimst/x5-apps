// SPDX-License-Identifier: GPL-3.0-or-later
// lane-camera-sidecar: status (protocol v1) on a read socket; the UI app sends the control
// (receive on/off, side to analyse) on a command socket. No camera input yet.
//   lane-camera-sidecar [--socket PATH] [--cmd PATH]
//     status  default /dev/shm/lane-camera-sidecar/ctl.sock
//     command default /dev/shm/lane-camera-sidecar/cmd.sock
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include "input_state.h"
#include "status.h"
#include "status_server.h"

static double now_s() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

int main(int argc, char **argv) {
    std::string status_path = "/dev/shm/lane-camera-sidecar/ctl.sock";
    std::string cmd_path = "/dev/shm/lane-camera-sidecar/cmd.sock";
    for (int i = 1; i < argc; ++i) {
        if (!std::strcmp(argv[i], "--socket") && i + 1 < argc) status_path = argv[++i];
        else if (!std::strcmp(argv[i], "--cmd") && i + 1 < argc) cmd_path = argv[++i];
        else return 2;
    }

    // a write to a closed client must return EPIPE, not kill the process
    std::signal(SIGPIPE, SIG_IGN);

    InputState input;
    // Both servers run for the life of the process. If either stops, exit at once so systemd restarts it
    // (the command thread cannot be joined: it never returns).
    std::thread cmd([&input, cmd_path]() {
        int rc = serve_commands(cmd_path, [&input](const std::string &line) {
            bool receive = false;
            Blinker analyse = Blinker::None;
            if (!parse_set(line, receive, analyse)) return std::string("err\tbad command\n");
            input.update(receive, analyse, now_s());
            return std::string("ok\n");
        });
        std::_Exit(rc ? rc : 1);
    });
    cmd.detach();
    int rc = serve_status(status_path, [&input]() { return format_status(input.status(now_s())); });
    std::_Exit(rc ? rc : 1);
}
