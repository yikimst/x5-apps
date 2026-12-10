// SPDX-License-Identifier: GPL-3.0-or-later
#include "status_server.h"

#include <cerrno>
#include <mutex>
#include <vector>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/un.h>
#include <thread>
#include <unistd.h>

namespace {

// Client sockets never block the server for long: a client that stalls is dropped after this.
const struct timeval kClientTimeout = {0, 200000};   // 200 ms
const size_t kCmdMax = 255;

// A socket systemd created and passed in (socket activation, LISTEN_FDS): found by its path.
// Returns -1 when this process was not passed one for path (e.g. run by hand).
int inherited_socket(const std::string &path) {
    const char *pid = std::getenv("LISTEN_PID");
    const char *fds = std::getenv("LISTEN_FDS");
    if (!pid || !fds || std::strtol(pid, nullptr, 10) != (long)getpid()) return -1;
    long n = std::strtol(fds, nullptr, 10);
    for (long i = 0; i < n; ++i) {
        int fd = 3 + (int)i;
        struct sockaddr_un addr;
        socklen_t len = sizeof addr;
        std::memset(&addr, 0, sizeof addr);
        if (getsockname(fd, reinterpret_cast<struct sockaddr *>(&addr), &len) != 0) continue;
        if (addr.sun_family == AF_UNIX && path == addr.sun_path) return fd;
    }
    return -1;
}

int listen_on(const std::string &path) {
    int inherited = inherited_socket(path);
    if (inherited >= 0) return inherited;   // systemd owns the file, its mode and group: do not touch it
    std::string dir = path.substr(0, path.find_last_of('/'));
    if (!dir.empty()) mkdir(dir.c_str(), 0755);
    unlink(path.c_str());
    if (path.size() >= sizeof(sockaddr_un::sun_path)) { std::fprintf(stderr, "socket path too long\n"); return -1; }
    int srv = socket(AF_UNIX, SOCK_STREAM, 0);
    if (srv < 0) { std::perror("socket"); return -1; }
    struct sockaddr_un addr;
    std::memset(&addr, 0, sizeof addr);
    addr.sun_family = AF_UNIX;
    std::strncpy(addr.sun_path, path.c_str(), sizeof addr.sun_path - 1);
    if (bind(srv, reinterpret_cast<struct sockaddr *>(&addr), sizeof addr) != 0) {
        std::perror("bind");
        close(srv);
        return -1;
    }
    chmod(path.c_str(), 0660);
    if (listen(srv, 4) != 0) {
        std::perror("listen");
        close(srv);
        return -1;
    }
    return srv;
}

// accept() that survives transient failures. Returns -1 only for errors that will not clear.
int accept_client(int srv) {
    for (;;) {
        int c = accept(srv, nullptr, nullptr);
        if (c >= 0) {
            setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, &kClientTimeout, sizeof kClientTimeout);
            setsockopt(c, SOL_SOCKET, SO_SNDTIMEO, &kClientTimeout, sizeof kClientTimeout);
            return c;
        }
        switch (errno) {
            case EINTR: case ECONNABORTED: case EPROTO: case EAGAIN:
                continue;
            case EMFILE: case ENFILE: case ENOBUFS: case ENOMEM:
                std::this_thread::sleep_for(std::chrono::milliseconds(100));   // out of resources for now
                continue;
            default:
                std::perror("accept");
                return -1;
        }
    }
}

// send() without SIGPIPE (a client that already closed must not kill the sidecar).
// Returns false when not everything was sent (closed or timed out).
bool send_all(int c, const char *data, size_t len) {
    while (len > 0) {
        ssize_t n = send(c, data, len, MSG_NOSIGNAL);
        if (n <= 0) return false;   // closed or timed out: drop the reply
        data += n;
        len -= (size_t)n;
    }
    return true;
}

}  // namespace

int serve_status(const std::string &path, const std::function<std::string(const std::string &)> &provider) {
    int srv = listen_on(path);
    if (srv < 0) return 1;
    for (;;) {
        int c = accept_client(srv);
        if (c < 0) {
            close(srv);
            return 1;
        }
        // a client may send one request line at once ("log"); a client that sends nothing gets its answer after 50 ms
        std::string request;
        struct pollfd pfd = {c, POLLIN, 0};
        if (poll(&pfd, 1, 50) > 0 && (pfd.revents & POLLIN)) {
            char rbuf[64];
            ssize_t n = read(c, rbuf, sizeof rbuf);
            if (n > 0) request.assign(rbuf, (size_t)n);
        }
        std::string line = provider(request);
        send_all(c, line.data(), line.size());
        close(c);
    }
}

namespace {
std::function<void(bool)> g_client_hook;   // 0.1.126: set by main
}  // namespace

void set_command_client_hook(std::function<void(bool)> hook) { g_client_hook = std::move(hook); }

int serve_commands(const std::string &path, const std::function<std::string(const std::string &)> &handler) {
    int srv = listen_on(path);
    if (srv < 0) return 1;
    for (;;) {
        int c = accept_client(srv);
        if (c < 0) {
            close(srv);
            return 1;
        }
        // 0.1.126: the app keeps one connection and sends a line on each change. The connection ending (EOF or error)
        // is the app going away. A receive timeout (kClientTimeout) while the app is idle is not the end.
        std::fprintf(stderr, "cmd: app connected\n");   // 0.1.89 diagnosis: why the app's connection ends at once
        if (g_client_hook) g_client_hook(true);
        std::string pending;
        char buf[kCmdMax];
        for (;;) {
            ssize_t n = read(c, buf, sizeof buf);
            if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) continue;
            if (n <= 0) {   // EOF or error: the app is gone
                std::fprintf(stderr, "cmd: app ended: read returned %zd, errno %d (%s)\n", n, errno, std::strerror(errno));
                break;
            }
            pending.append(buf, (size_t)n);
            size_t nl;
            while ((nl = pending.find('\n')) != std::string::npos) {
                std::string line = pending.substr(0, nl);
                pending.erase(0, nl + 1);
                while (!line.empty() && line.back() == '\r') line.pop_back();
                if (line.empty()) continue;
                std::fprintf(stderr, "cmd: line %.60s\n", line.c_str());
                const std::string reply = handler(line);
                if (!reply.empty()) send_all(c, reply.data(), reply.size());
            }
            if (pending.size() > kCmdMax) pending.clear();   // a line that never ends
        }
        if (g_client_hook) g_client_hook(false);
        close(c);
    }
}

namespace {
// 0.1.71: per channel (0 status, 1 log): the connected clients and their lock
std::mutex g_ev_mu[2];
std::vector<int> g_ev_clients[2];
}  // namespace

int serve_events(const std::string &path, const std::function<std::string()> &snapshot, int channel) {
    if (channel < 0 || channel > 1) return 1;
    int srv = listen_on(path);
    if (srv < 0) return 1;
    for (;;) {
        int c = accept_client(srv);
        if (c < 0) {
            close(srv);
            return 1;
        }
        // the snapshot and the registration are one step, so no event falls between them
        std::lock_guard<std::mutex> g(g_ev_mu[channel]);
        // 0.1.74: a snapshot that was not sent whole would leave a cut line in front of the pushed ones: refuse the client
        const std::string first = snapshot();
        if (!send_all(c, first.data(), first.size())) {
            std::fprintf(stderr, "event channel %d: snapshot not sent, client refused\n", channel);
            close(c);
            continue;
        }
        g_ev_clients[channel].push_back(c);
    }
}

void event_send(const std::string &text, int channel) {
    if (channel < 0 || channel > 1) return;
    std::lock_guard<std::mutex> g(g_ev_mu[channel]);
    std::vector<int> &clients = g_ev_clients[channel];
    for (size_t i = 0; i < clients.size();) {
        ssize_t n = send(clients[i], text.data(), text.size(), MSG_NOSIGNAL | MSG_DONTWAIT);
        if (n == static_cast<ssize_t>(text.size())) {
            ++i;
            continue;
        }
        // 0.1.71: say why a client is dropped (the status channel is the one the car's warning depends on)
        std::fprintf(stderr, "event channel %d: client dropped (%s)\n", channel,
                     n < 0 ? "send failed (buffer full or closed)" : "partial send");
        close(clients[i]);   // gone, or too slow to keep up: it reconnects and gets a snapshot
        clients.erase(clients.begin() + static_cast<std::ptrdiff_t>(i));
    }
}
