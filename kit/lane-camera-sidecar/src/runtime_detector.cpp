// SPDX-License-Identifier: GPL-3.0-or-later
#include "runtime_detector.h"

#ifdef LCS_OPENVINO
#include "ov_detector.h"
#endif

RuntimeDetector::RuntimeDetector(Detector *ncnn, int w, int h, float conf, float iou)
    : ncnn_(ncnn), w_(w), h_(h), conf_(conf), iou_(iou) {}

RuntimeDetector::~RuntimeDetector() {}

std::vector<Detection> RuntimeDetector::detect(const std::vector<float> &chw, int w, int h) {
    if (active_ == Engine::OpenVino) return ov_ ? ov_->detect(chw, w, h) : std::vector<Detection>();
    return ncnn_ ? ncnn_->detect(chw, w, h) : std::vector<Detection>();
}

bool RuntimeDetector::use(Engine engine, const std::string &dir, std::string *err) {
    if (engine == Engine::Ncnn) {
        if (!ncnn_) {
            if (err) *err = "ncnn is not loaded";
            return false;
        }
        if (!ncnn_->reload(dir, err)) return false;
        active_ = Engine::Ncnn;
        return true;
    }
#ifdef LCS_OPENVINO
    if (!ov_) {
        std::unique_ptr<OvDetector> ov(new OvDetector());
        if (!ov->open(dir, w_, h_, conf_, iou_, kOvInferenceThreads, err)) return false;
        ov_ = std::move(ov);
    } else if (!ov_->reload(dir, err)) {
        return false;
    }
    active_ = Engine::OpenVino;
    return true;
#else
    (void)dir;
    if (err) *err = "OpenVINO is not built into this sidecar";
    return false;
#endif
}

bool RuntimeDetector::reload(const std::string &dir, std::string *err) { return use(active_, dir, err); }
