// lane-camera-control native addon (N-API, C API only). Exports: init, setCheck, setSpeed, setModel, onWarn, stop.
// The core runs on its own thread; warnings come back through a thread-safe function, so Node's main thread never waits on it.
#include <node_api.h>
#include <mutex>
#include <string>
#include "core.h"
#include "log_tap.h"
#include "src/shutdown_stop.h"   // 0.1.51: the bounded stop

namespace {

Core *g_core = nullptr;
napi_threadsafe_function g_warn_fn = nullptr;
napi_threadsafe_function g_status_fn = nullptr;
napi_threadsafe_function g_log_fn = nullptr;   // 0.1.48: the core's log lines (stderr) to JS
std::mutex g_m;

void throw_error(napi_env env, const char *msg) {
    napi_throw_error(env, nullptr, msg);
}

bool get_string(napi_env env, napi_value v, std::string *out) {
    size_t len = 0;
    if (napi_get_value_string_utf8(env, v, nullptr, 0, &len) != napi_ok) return false;
    std::string s(len, '\0');
    size_t got = 0;
    if (napi_get_value_string_utf8(env, v, &s[0], len + 1, &got) != napi_ok) return false;
    s.resize(got);
    *out = s;
    return true;
}

bool get_prop(napi_env env, napi_value obj, const char *name, napi_value *out) {
    bool has = false;
    if (napi_has_named_property(env, obj, name, &has) != napi_ok || !has) return false;
    return napi_get_named_property(env, obj, name, out) == napi_ok;
}

// 0.1.48: a line the core writes to stderr (the same lines the old sidecar wrote), on the tap's reader thread
void on_core_log(const std::string &line) {
    napi_threadsafe_function f = nullptr;
    {
        std::lock_guard<std::mutex> g(g_m);
        f = g_log_fn;
    }
    if (!f) return;
    std::string *box = new std::string(line);
    if (napi_call_threadsafe_function(f, box, napi_tsfn_nonblocking) != napi_ok) delete box;   // queue full: the line is dropped
}

void log_call(napi_env env, napi_value js_cb, void *, void *data) {
    std::string *box = static_cast<std::string *>(data);
    if (env && js_cb) {
        napi_value v, undef;
        napi_create_string_utf8(env, box->c_str(), box->size(), &v);
        napi_get_undefined(env, &undef);
        napi_call_function(env, undef, js_cb, 1, &v, nullptr);
    }
    delete box;
}

// called on the core's thread with a JSON text: parsed on Node's thread by the JS callback
void on_core_status(const std::string &json) {
    napi_threadsafe_function f = nullptr;
    {
        std::lock_guard<std::mutex> g(g_m);
        f = g_status_fn;
    }
    if (!f) return;
    std::string *box = new std::string(json);
    if (napi_call_threadsafe_function(f, box, napi_tsfn_nonblocking) != napi_ok) delete box;
}

void status_call(napi_env env, napi_value js_cb, void *, void *data) {
    std::string *box = static_cast<std::string *>(data);
    if (env && js_cb) {
        napi_value v, undef;
        napi_create_string_utf8(env, box->c_str(), box->size(), &v);
        napi_get_undefined(env, &undef);
        napi_call_function(env, undef, js_cb, 1, &v, nullptr);
    }
    delete box;
}

// called on the core's thread: hands the value to Node's thread
void on_core_warn(bool warn) {
    napi_threadsafe_function f = nullptr;
    {
        std::lock_guard<std::mutex> g(g_m);
        f = g_warn_fn;
    }
    if (!f) return;
    bool *box = new bool(warn);
    if (napi_call_threadsafe_function(f, box, napi_tsfn_nonblocking) != napi_ok) delete box;
}

void warn_call(napi_env env, napi_value js_cb, void *, void *data) {
    bool *box = static_cast<bool *>(data);
    if (env && js_cb) {
        napi_value v, undef;
        napi_get_boolean(env, *box, &v);
        napi_get_undefined(env, &undef);
        napi_call_function(env, undef, js_cb, 1, &v, nullptr);
    }
    delete box;
}

// init({ modelDir, engine }): starts the core once; the model is loaded here
napi_value Init(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 1) { throw_error(env, "init needs { modelDir, engine }"); return nullptr; }
    napi_value dir_v, eng_v;
    std::string dir, eng = "ncnn";
    if (!get_prop(env, argv[0], "modelDir", &dir_v) || !get_string(env, dir_v, &dir)) {
        throw_error(env, "init: modelDir is missing");
        return nullptr;
    }
    if (get_prop(env, argv[0], "engine", &eng_v)) get_string(env, eng_v, &eng);
    napi_value cam_v, retry_v, lost_v;
    double retry = 0, lost = 0;
    if (!get_prop(env, argv[0], "camera", &cam_v) ||
        !get_prop(env, cam_v, "retryMs", &retry_v) || napi_get_value_double(env, retry_v, &retry) != napi_ok ||
        !get_prop(env, cam_v, "lostMs", &lost_v) || napi_get_value_double(env, lost_v, &lost) != napi_ok ||
        retry <= 0 || lost <= 0) {
        throw_error(env, "init: camera.retryMs and camera.lostMs are missing");
        return nullptr;
    }
    {
        std::lock_guard<std::mutex> g(g_m);
        if (g_core) { throw_error(env, "init: already started"); return nullptr; }
        g_core = make_core();
    }
    g_core->on_warn = on_core_warn;
    g_core->on_status = on_core_status;
    std::string err;
    CoreConfig cfg{dir, eng, static_cast<int64_t>(retry), static_cast<int64_t>(lost)};
    if (!g_core->start(cfg, &err)) {
        std::lock_guard<std::mutex> g(g_m);
        delete g_core;
        g_core = nullptr;
        throw_error(env, ("init: " + err).c_str());
        return nullptr;
    }
    napi_value ok;
    napi_get_boolean(env, true, &ok);
    return ok;
}

// setCheck(receive: boolean, side: "left" | "right" | "none")
napi_value SetCheck(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    bool recv = false;
    std::string side = "none";
    if (argc >= 1) napi_get_value_bool(env, argv[0], &recv);
    if (argc >= 2) get_string(env, argv[1], &side);
    if (g_core) g_core->set_check(recv, side);
    return nullptr;
}

// setSpeed(kmh: number | null)
napi_value SetSpeed(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    napi_valuetype t = napi_undefined;
    bool known = false;
    double kmh = 0.0;
    if (argc >= 1) napi_typeof(env, argv[0], &t);
    if (t == napi_number) {
        napi_get_value_double(env, argv[0], &kmh);
        known = true;
    }
    if (g_core) g_core->set_speed(known, kmh);
    return nullptr;
}

// setModel(dir, engine): loads another model; returns false and keeps the old one when it fails
napi_value SetModel(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    std::string dir, eng = "ncnn", err;
    if (argc >= 1) get_string(env, argv[0], &dir);
    if (argc >= 2) get_string(env, argv[1], &eng);
    bool ok = g_core && g_core->set_model(dir, eng, &err);
    napi_value out;
    napi_get_boolean(env, ok, &out);
    return out;
}

// onWarn(fn(warn: boolean)): the callback for every change of the warning
napi_value OnWarn(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 1) { throw_error(env, "onWarn needs a function"); return nullptr; }
    napi_valuetype t;
    napi_typeof(env, argv[0], &t);
    if (t != napi_function) { throw_error(env, "onWarn needs a function"); return nullptr; }
    napi_value name;
    napi_create_string_utf8(env, "lane_native_warn", NAPI_AUTO_LENGTH, &name);
    napi_threadsafe_function f = nullptr;
    if (napi_create_threadsafe_function(env, argv[0], nullptr, name, 0, 1, nullptr, nullptr, nullptr, warn_call, &f) != napi_ok) {
        throw_error(env, "onWarn: cannot make the thread-safe function");
        return nullptr;
    }
    napi_threadsafe_function old = nullptr;
    {
        std::lock_guard<std::mutex> g(g_m);
        old = g_warn_fn;
        g_warn_fn = f;
    }
    if (old) napi_release_threadsafe_function(old, napi_tsfn_release);
    return nullptr;
}

// setOptions({ sampleFps }): the UI app's options. The decoder is always the GPU (Intel Media SDK): no setting for it (0.1.23).
napi_value SetOptions(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    if (argc < 1) { throw_error(env, "setOptions needs { sampleFps }"); return nullptr; }
    napi_value fps_v;
    double fps = 0;
    const bool hw = true;   // the GPU decoder (0.1.23)
    if (!get_prop(env, argv[0], "sampleFps", &fps_v) || napi_get_value_double(env, fps_v, &fps) != napi_ok) {
        throw_error(env, "setOptions: sampleFps is missing");
        return nullptr;
    }
    if (g_core) g_core->set_options(static_cast<int>(fps), hw);
    return nullptr;
}

// onStatus(fn(jsonText)): the status of the core, as a JSON text, each time it changes
napi_value OnStatus(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    napi_valuetype t;
    if (argc < 1 || napi_typeof(env, argv[0], &t) != napi_ok || t != napi_function) { throw_error(env, "onStatus needs a function"); return nullptr; }
    napi_value name;
    napi_create_string_utf8(env, "lane_native_status", NAPI_AUTO_LENGTH, &name);
    napi_threadsafe_function f = nullptr;
    if (napi_create_threadsafe_function(env, argv[0], nullptr, name, 0, 1, nullptr, nullptr, nullptr, status_call, &f) != napi_ok) {
        throw_error(env, "onStatus: cannot make the thread-safe function");
        return nullptr;
    }
    napi_threadsafe_function old = nullptr;
    {
        std::lock_guard<std::mutex> g(g_m);
        old = g_status_fn;
        g_status_fn = f;
    }
    if (old) napi_release_threadsafe_function(old, napi_tsfn_release);
    return nullptr;
}

// onLog(fn(text)): the core's log lines, from the first call on (the stderr is kept, copied to the journal too)
napi_value OnLog(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
    napi_valuetype t;
    if (argc < 1 || napi_typeof(env, argv[0], &t) != napi_ok || t != napi_function) { throw_error(env, "onLog needs a function"); return nullptr; }
    napi_value name;
    napi_create_string_utf8(env, "lane_native_log", NAPI_AUTO_LENGTH, &name);
    napi_threadsafe_function f = nullptr;
    // queue of 256: a burst of lines is dropped rather than growing without limit
    if (napi_create_threadsafe_function(env, argv[0], nullptr, name, 256, 1, nullptr, nullptr, nullptr, log_call, &f) != napi_ok) {
        throw_error(env, "onLog: cannot make the thread-safe function");
        return nullptr;
    }
    napi_threadsafe_function old = nullptr;
    {
        std::lock_guard<std::mutex> g(g_m);
        old = g_log_fn;
        g_log_fn = f;
    }
    if (old) napi_release_threadsafe_function(old, napi_tsfn_release);
    static bool tapping = false;   // the stderr copy starts once, with the first listener
    if (!tapping) {
        tapping = true;
        log_tap().set_listener([](const std::string &l) { on_core_log(l); });
        log_tap().start();
    }
    return nullptr;
}

// stop(): stops the core and releases the callback
// 0.1.51: the core's stop runs with a bound (the core waits for its threads and the camera receiver's packet callback,
// which can take long). The Node thread (the sleep, the service stop) waits at most kStopWaitMs. When the stop does not
// finish in time, the core is kept (not deleted) and the callbacks are not released: the core's threads may still use
// them. The callbacks are detached first, so no new call reaches JS.
napi_value Stop(napi_env env, napi_callback_info) {
    const int kStopWaitMs = 800;
    Core *c = nullptr;
    {
        std::lock_guard<std::mutex> g(g_m);
        c = g_core;
        g_core = nullptr;
    }
    if (c) {
        const bool done = shutdown_stop::stop_bounded([c]() { c->stop(); }, kStopWaitMs);
        if (!done) {
            std::lock_guard<std::mutex> g(g_m);
            g_warn_fn = nullptr;     // not released: a thread may still call it
            g_status_fn = nullptr;
            (void)env;
            return nullptr;          // the core is not deleted: its stop is still running
        }
        delete c;
    }
    napi_threadsafe_function f = nullptr;
    {
        std::lock_guard<std::mutex> g(g_m);
        f = g_warn_fn;
        g_warn_fn = nullptr;
    }
    if (f) napi_release_threadsafe_function(f, napi_tsfn_release);
    napi_threadsafe_function sf = nullptr;
    {
        std::lock_guard<std::mutex> g(g_m);
        sf = g_status_fn;
        g_status_fn = nullptr;
    }
    if (sf) napi_release_threadsafe_function(sf, napi_tsfn_release);
    (void)env;
    return nullptr;
}

napi_value Init_Module(napi_env env, napi_value exports) {
    napi_property_descriptor props[] = {
        {"init", nullptr, Init, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"setCheck", nullptr, SetCheck, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"setSpeed", nullptr, SetSpeed, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"setModel", nullptr, SetModel, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"onWarn", nullptr, OnWarn, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"onStatus", nullptr, OnStatus, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"onLog", nullptr, OnLog, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"setOptions", nullptr, SetOptions, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stop", nullptr, Stop, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
    return exports;
}

}  // namespace

NAPI_MODULE_INIT() { return Init_Module(env, exports); }
