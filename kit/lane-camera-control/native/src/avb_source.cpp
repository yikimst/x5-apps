// SPDX-License-Identifier: GPL-3.0-or-later
#include "avb_source.h"

#include <atomic>
#include <cstdio>
#include <dlfcn.h>
#include <mutex>
#include <unistd.h>

namespace {
const char *kBridge = "libias-media_transport-avb_ufipc_bridge.so.1";

// Layout as read from mgu-driverec-rx: the size is loaded as a 64-bit value at offset 0 and the
// data pointer sits at offset 8 (disassembly of the callback at 262b0).
struct Packet {
    uint64_t size;
    void *data;
};
typedef void (*PacketCb)(void *handle, const Packet *pkt, void *user);
typedef void *(*CreateFn)(const char *receiver, const char *stream);
typedef int (*RegisterFn)(void *handle, PacketCb cb, void *user);
typedef void (*DestroyFn)(void *handle);
}  // namespace

struct AvbCtx {
    AvbSource::PacketFn fn = nullptr;
    void *user = nullptr;
    std::atomic<bool> running{false};
    std::mutex m;   // held while fn runs, so stop() can wait out a call in flight
};

namespace {
void on_packet(void *, const Packet *pkt, void *user) {
    AvbCtx *c = static_cast<AvbCtx *>(user);
    if (!pkt || !pkt->data || !pkt->size) return;
    std::lock_guard<std::mutex> g(c->m);
    if (!c->running.load()) return;
    c->fn(c->user, static_cast<const uint8_t *>(pkt->data), static_cast<uint32_t>(pkt->size));
}
}  // namespace

AvbSource::~AvbSource() { stop(); }

bool AvbSource::start(const std::string &stream, PacketFn fn, void *user, std::string *err) {
    if (handle_) { *err = "already started"; return false; }
    lib_ = dlopen(kBridge, RTLD_NOW | RTLD_LOCAL);
    if (!lib_) {
        const char *e = dlerror();
        *err = std::string("bridge library: ") + (e ? e : "not found");
        lib_ = nullptr;
        return false;
    }
    CreateFn create = reinterpret_cast<CreateFn>(dlsym(lib_, "ias_avbbridge_create_receiver"));
    RegisterFn reg = reinterpret_cast<RegisterFn>(dlsym(lib_, "ias_avbbridge_register_H264_cb"));
    destroy_ = reinterpret_cast<DestroyFn>(dlsym(lib_, "ias_avbbridge_destroy_receiver"));
    if (!create || !reg || !destroy_) { *err = "bridge library lacks the receiver functions"; return false; }

    ctx_ = new AvbCtx();
    ctx_->fn = fn;
    ctx_->user = user;
    ctx_->running = true;

    char name[64];
    std::snprintf(name, sizeof name, "lane-camera-sidecar.%d", (int)getpid());
    handle_ = create(name, stream.c_str());
    if (!handle_) { *err = "create_receiver(" + stream + ") failed"; ctx_->running = false; return false; }
    if (reg(handle_, on_packet, ctx_) != 0) {
        *err = "register_H264_cb failed";
        stop();
        return false;
    }
    return true;
}

void AvbSource::stop() {
    if (ctx_) {
        ctx_->running = false;
        { std::lock_guard<std::mutex> g(ctx_->m); }   // wait out a callback in flight
    }
    if (handle_ && destroy_) destroy_(handle_);
    handle_ = nullptr;
    // ctx_ and lib_ are kept: the bridge may still hold the callback context
}
