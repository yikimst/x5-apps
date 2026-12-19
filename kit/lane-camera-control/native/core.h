// lane-camera-control native core: the camera, decode and inference part. The addon (lane_native.cc) talks to it only through this.
#pragma once
#include <cstdint>
#include <functional>
#include <string>

struct CoreConfig {
    std::string model_dir;     // the model directory (ncnn or OpenVINO), loaded once here
    std::string engine;        // "ncnn" or "openvino"
    int64_t camera_retry_ms;   // the wait before a new join after a failed join or a loss (config.json camera.retryMs)
    int64_t camera_lost_ms;    // no packets this long = the link is lost (config.json camera.lostMs)
};

class Core {
public:
    virtual ~Core() {}
    // loads the model once; false + err when it cannot start
    virtual bool start(const CoreConfig &cfg, std::string *err) = 0;
    // the check the car asks for: receive on/off, and the side ("left", "right" or "none")
    virtual void set_check(bool receive, const std::string &side) = 0;
    // the car speed in km/h; known = false when the speed is not known
    virtual void set_speed(bool known, double kmh) = 0;
    // loads another model (only on request, never per frame); false + err keeps the previous one
    virtual bool set_model(const std::string &dir, const std::string &engine, std::string *err) = 0;
    // the UI app's options: the sampling rate per pair (5, 4, 3, 2) and the hardware decoder on/off
    virtual void set_options(int sample_fps, bool hw_decoder) = 0;
    virtual void stop() = 0;
    // called from the core's own thread when the warning changes
    std::function<void(bool warn)> on_warn;
    // called from the core's own thread with the status as a JSON object text, when it changes
    std::function<void(const std::string &json)> on_status;
};

Core *make_core();
