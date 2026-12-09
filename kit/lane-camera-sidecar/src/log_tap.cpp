// SPDX-License-Identifier: GPL-3.0-or-later
#include "log_tap.h"

#include <ctime>
#include <cerrno>
#include <cstring>
#include <deque>
#include <functional>
#include <vector>
#include <mutex>
#include <thread>
#include <unistd.h>

namespace {
const size_t kKeep = 400;        // lines kept
const size_t kLineMax = 240;     // a longer line is cut
std::mutex g_mu;
// 0.1.53: each line keeps its time as epoch seconds; the clock stamp is made when the line is shown, so it
// follows the time zone the app sends (tz line), also for lines written before that.
struct Line {
    time_t t;
    std::string text;
};
std::deque<Line> g_lines;
std::string g_partial;
std::function<void(const std::string &)> g_listener;   // 0.1.31
int g_out = -1;                  // the original stderr

void write_all(int fd, const char *p, size_t n) {
    while (n > 0) {
        ssize_t w = write(fd, p, n);
        if (w < 0) {
            if (errno == EINTR) continue;
            return;
        }
        p += w;
        n -= (size_t)w;
    }
}

std::string shown(const Line &l) {
    char stamp[16];
    struct tm tm;
    localtime_r(&l.t, &tm);
    std::strftime(stamp, sizeof stamp, "%H:%M:%S ", &tm);
    return std::string(stamp) + l.text;
}

void push_line(std::vector<std::string> *fresh) {
    if (g_partial.empty()) return;
    Line l{time(nullptr), g_partial.substr(0, kLineMax)};
    g_partial.clear();
    if (fresh) fresh->push_back(shown(l));
    g_lines.push_back(l);
    if (g_lines.size() > kKeep) g_lines.pop_front();
}

void add_bytes(const char *p, size_t n) {
    std::vector<std::string> fresh;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (size_t i = 0; i < n; ++i) {
            if (p[i] == '\n') push_line(g_listener ? &fresh : nullptr);
            else if (p[i] != '\r' && g_partial.size() < kLineMax) g_partial.push_back(p[i]);   // 0.1.74: bounded
        }
    }
    if (g_listener)
        for (const std::string &l : fresh) g_listener(l);
}

void copy_loop(int in) {
    char buf[4096];
    for (;;) {
        ssize_t n = read(in, buf, sizeof buf);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        write_all(g_out, buf, (size_t)n);
        add_bytes(buf, (size_t)n);
    }
}
}  // namespace

bool LogTap::start() {
    int fds[2];
    if (pipe(fds) != 0) return false;
    int saved = dup(2);
    if (saved < 0 || dup2(fds[1], 2) < 0) {
        close(fds[0]);
        close(fds[1]);
        if (saved >= 0) close(saved);
        return false;
    }
    close(fds[1]);
    g_out = saved;
    std::thread(copy_loop, fds[0]).detach();
    return true;
}

std::string LogTap::dump(size_t max_lines) const {
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_lines.empty()) return "(no sidecar log lines yet)\n";
    size_t n = g_lines.size() < max_lines ? g_lines.size() : max_lines;
    std::string out;
    for (size_t i = g_lines.size() - n; i < g_lines.size(); ++i) out += shown(g_lines[i]) + "\n";
    return out;
}

void LogTap::set_listener(std::function<void(const std::string &)> fn) { g_listener = fn; }

LogTap &log_tap() {
    static LogTap tap;
    return tap;
}
