// SPDX-License-Identifier: GPL-3.0-or-later
#include "status_server.h"

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

namespace {

int listen_on(const std::string &path) {
    std::string dir = path.substr(0, path.find_last_of('/'));
    if (!dir.empty()) mkdir(dir.c_str(), 0755);
    unlink(path.c_str());
    int srv = socket(AF_UNIX, SOCK_STREAM, 0);
    if (srv < 0) { std::perror("socket"); return -1; }
    struct sockaddr_un addr;
    std::memset(&addr, 0, sizeof addr);
    addr.sun_family = AF_UNIX;
    if (path.size() >= sizeof addr.sun_path) { std::fprintf(stderr, "socket path too long\n"); return -1; }
    std::strncpy(addr.sun_path, path.c_str(), sizeof addr.sun_path - 1);
    if (bind(srv, reinterpret_cast<struct sockaddr *>(&addr), sizeof addr) != 0) { std::perror("bind"); return -1; }
    chmod(path.c_str(), 0660);
    if (listen(srv, 4) != 0) { std::perror("listen"); return -1; }
    return srv;
}

}  // namespace

int serve_status(const std::string &path, const std::function<std::string()> &provider) {
    int srv = listen_on(path);
    if (srv < 0) return 1;
    for (;;) {
        int c = accept(srv, nullptr, nullptr);
        if (c < 0) {
            if (errno == EINTR) continue;
            std::perror("accept");
            return 1;
        }
        std::string line = provider();
        ssize_t n = write(c, line.data(), line.size());
        (void)n;
        close(c);
    }
}

int serve_commands(const std::string &path, const std::function<std::string(const std::string &)> &handler) {
    int srv = listen_on(path);
    if (srv < 0) return 1;
    for (;;) {
        int c = accept(srv, nullptr, nullptr);
        if (c < 0) {
            if (errno == EINTR) continue;
            std::perror("accept");
            return 1;
        }
        char buf[256];
        ssize_t n = read(c, buf, sizeof buf - 1);
        if (n > 0) {
            buf[n] = '\0';
            std::string reply = handler(std::string(buf, (size_t)n));
            ssize_t w = write(c, reply.data(), reply.size());
            (void)w;
        }
        close(c);
    }
}
