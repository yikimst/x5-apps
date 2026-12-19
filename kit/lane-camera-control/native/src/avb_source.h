// SPDX-License-Identifier: GPL-3.0-or-later
// The camera's H.264 packets from the IAS AVB bridge. The bridge is the unit's own library
// (SONAME libias-media_transport-avb_ufipc_bridge.so.1), loaded at run time with dlopen, through
// the same C API the unit's receivers use. This process joins the stream itself, so it gets the
// packets without going through the recorder's RAM ring.
#pragma once

#include <cstdint>
#include <string>

struct AvbCtx;

class AvbSource {
public:
    typedef void (*PacketFn)(void *user, const uint8_t *data, uint32_t size);
    AvbSource() = default;
    ~AvbSource();
    AvbSource(const AvbSource &) = delete;
    AvbSource &operator=(const AvbSource &) = delete;

    // Joins the stream; fn is called on the bridge's thread for every packet. false + err on failure.
    bool start(const std::string &stream, PacketFn fn, void *user, std::string *err);
    void stop();

private:
    void *lib_ = nullptr;
    void *handle_ = nullptr;
    void (*destroy_)(void *) = nullptr;
    AvbCtx *ctx_ = nullptr;
};
