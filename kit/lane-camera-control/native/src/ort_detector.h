// SPDX-License-Identifier: GPL-3.0-or-later
// Detector backed by ONNX Runtime's C API. The runtime library is loaded with dlopen so the
// sidecar binary has no link-time dependency on it: the unit ships libonnxruntime.so.1.20.1
// next to the binary. The C API is append-only, so the 1.31 header works with the 1.20 runtime
// as long as the API version requested is 20 (see kApiVersion in ort_detector.cpp).
#pragma once

#include <string>
#include <vector>
#include "detector.h"
#include "yolo_decode.h"

class OrtDetector : public Detector {
public:
    OrtDetector() {}
    ~OrtDetector() override;
    OrtDetector(const OrtDetector &) = delete;
    OrtDetector &operator=(const OrtDetector &) = delete;

    // lib: path to libonnxruntime.so.1.20.1; model: YOLO ONNX (input "images", output "output0").
    // size: square model input (640). threads: intra-op threads (1 keeps the head-unit CPU free).
    bool open(const std::string &lib, const std::string &model, int size, float conf, float iou,
              int threads, std::string *err);
    void close();
    bool usable() const { return sess_ != nullptr; }

    std::vector<Detection> detect(const std::vector<float> &chw, int w, int h) override;

private:
    void *dl_ = nullptr;
    const void *api_ = nullptr;     // const OrtApi *
    void *env_ = nullptr;          // OrtEnv *
    void *sess_ = nullptr;         // OrtSession *
    void *mem_ = nullptr;          // OrtMemoryInfo *
    int size_ = 0;
    float conf_ = 0.25f, iou_ = 0.45f;
};
