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

// Event socket (0.1.31): a client that connects is sent snapshot() at once and then every event_send() text, as it
// happens; the connection stays open. Nothing is polled.
// 0.1.71: two channels, each with its own socket and clients: 0 = the status (event.sock), 1 = the log (log.sock). A slow
// log client can no longer be dropped together with the status, and a log burst does not delay the status.
int serve_events(const std::string &path, const std::function<std::string()> &snapshot, int channel = 0);
void event_send(const std::string &text, int channel = 0);   // text ends with '\n'; a client that cannot take it is dropped
