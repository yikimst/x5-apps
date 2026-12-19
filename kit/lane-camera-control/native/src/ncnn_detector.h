// SPDX-License-Identifier: GPL-3.0-or-later
// Detector backed by Tencent ncnn (CPU, SSE4.2 kernels; no AVX2 needed). The model is the
// YOLO11n ncnn export in models/yolo11n_640_ncnn (input "in0", output "out0", (1, 84, 8400)).
// The ncnn library is linked statically at build time (see tools/build_ncnn.sh).
#pragma once

#include <memory>
#include <string>
#include <vector>
#include "detector.h"
#include "yolo_decode.h"

class NcnnDetector : public Detector {
public:
    NcnnDetector();
    ~NcnnDetector() override;
    NcnnDetector(const NcnnDetector &) = delete;
    NcnnDetector &operator=(const NcnnDetector &) = delete;

    // dir: the folder with model.ncnn.param and model.ncnn.bin. w x h: the model input (0.1.35: a 320x128 ROI
    // input is allowed; the anchor count follows from w and h).
    // threads: ncnn worker threads (1 keeps the head-unit CPU free).
    bool open(const std::string &dir, int w, int h, float conf, float iou, int threads, std::string *err);
    // 0.1.38: the same loaded model as src (its weights are shared, not loaded again). Each detector still makes its
    // own extractor per picture, so two worker threads can use the two detectors at the same time.
    bool open_shared(const NcnnDetector &src, int w, int h, float conf, float iou, std::string *err);
    void close();
    bool usable() const;

    std::vector<Detection> detect(const std::vector<float> &chw, int w, int h) override;
    // 0.1.60: load the model in folder dir (or reuse it when another detector already has it loaded). Keeps the
    // current model when the new one fails to load.
    bool reload(const std::string &dir, std::string *err) override;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
    int w_ = 0, h_ = 0;
    float conf_ = 0.25f, iou_ = 0.45f;
};
