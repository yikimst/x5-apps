// SPDX-License-Identifier: GPL-3.0-or-later
// 0.1.80: one pair worker's detector for both inference engines (ncnn and OpenVINO). The UI's runtime choice
// (see yolo_worker.h) picks the engine and the model; the worker thread switches between two samples with use().
// detect() runs on the owning worker's thread only. OpenVINO exists only in a build with LCS_OPENVINO; otherwise
// use(OpenVino, ...) refuses and the ncnn model stays in use.
#pragma once

#include <memory>
#include <string>
#include <vector>
#include "detector.h"

// 0.1.84: the OpenVINO settings, the same on every model load (the log line shows them).
constexpr int kOvInferenceThreads = 4;
constexpr const char *kOvHint = "LATENCY";

class RuntimeDetector : public Detector {
public:
    enum class Engine { Ncnn, OpenVino };

    // ncnn: this pair's ncnn detector, not owned (null when ncnn did not open). w x h, conf, iou: the model input and
    // thresholds for the OpenVINO detector (created on the first switch to it).
    RuntimeDetector(Detector *ncnn, int w, int h, float conf, float iou);
    ~RuntimeDetector() override;

    std::vector<Detection> detect(const std::vector<float> &chw, int w, int h) override;
    // Makes engine the active one with the model in folder dir. false: the previous engine and model stay in use.
    bool use(Engine engine, const std::string &dir, std::string *err);
    // Detector::reload: the same engine, another model folder.
    bool reload(const std::string &dir, std::string *err) override;
    Engine active() const { return active_; }

private:
    Detector *ncnn_;
    std::unique_ptr<Detector> ov_;
    int w_, h_;
    float conf_, iou_;
    Engine active_ = Engine::Ncnn;
};
