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

    // dir: the folder with model.ncnn.param and model.ncnn.bin. size: square model input (640).
    // threads: ncnn worker threads (1 keeps the head-unit CPU free).
    bool open(const std::string &dir, int size, float conf, float iou, int threads, std::string *err);
    void close();
    bool usable() const;

    std::vector<Detection> detect(const std::vector<float> &chw, int size) override;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
    int size_ = 0;
    float conf_ = 0.25f, iou_ = 0.45f;
};
