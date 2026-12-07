// SPDX-License-Identifier: GPL-3.0-or-later
// Keeps the newest lines the sidecar writes to stderr, for the status socket's "log" request (0.1.21).
// start() points stderr at a pipe; a thread copies every byte to the original stderr (the journal) and
// keeps the last lines.
#pragma once

#include <cstddef>
#include <functional>
#include <string>

class LogTap {
public:
    // Redirects stderr. Call once, first thing in main. Returns false if the redirect failed (stderr stays as it was).
    bool start();
    // The newest lines (at most max_lines), each ending with '\n'. A text line when there is none yet.
    std::string dump(size_t max_lines) const;
    // 0.1.31: called with each new line (no newline), on the reader thread, after the lock is released
    void set_listener(std::function<void(const std::string &)> fn);
};

LogTap &log_tap();
