// SPDX-License-Identifier: GPL-3.0-or-later
// Unix socket servers. Both serve forever on one socket path (created with mode 0660).
#pragma once

#include <functional>
#include <string>

// Status socket: each connection gets provider()'s text (sent at once) and is closed. provider(request) gets the
// line the client sent right after connecting ("" if it sent none within 50 ms): "log" asks for the sidecar log (0.1.21).
int serve_status(const std::string &path, const std::function<std::string(const std::string &)> &provider);

// Command socket: each connection sends one line; the reply is handler(line), then close.
int serve_commands(const std::string &path, const std::function<std::string(const std::string &)> &handler);
