// SPDX-License-Identifier: GPL-3.0-or-later
// Detector backed by OpenVINO 2022.3 (CPU plugin, IR model). Built only with -DLCS_OPENVINO; the headers and
// libraries come from build/openvino/openvino_2022.3.0 (tools/build_openvino_2022.3_wsl.sh). The model folder holds
// one IR (.xml + .bin), e.g. from tools/calib_roi160_ov.sh. Output (1, 84, N) is decoded by yolo_decode, as in ncnn.
#pragma once

#include <memory>
#include <string>
#include <vector>
#include "detector.h"
#include "yolo_decode.h"

class OvDetector : public Detector {
public:
    OvDetector();
    ~OvDetector() override;
    OvDetector(const OvDetector &) = delete;
    OvDetector &operator=(const OvDetector &) = delete;

    // dir: folder with the IR. w x h: model input (the IR must have exactly this input shape, 1x3xHxW).
    // threads: inference threads for the CPU plugin (1 keeps the head-unit CPU free, as with ncnn).
    bool open(const std::string &dir, int w, int h, float conf, float iou, int threads, std::string *err);
    bool usable() const;

    std::vector<Detection> detect(const std::vector<float> &chw, int w, int h) override;
    // Loads the IR in dir; keeps the current model when the new one fails.
    bool reload(const std::string &dir, std::string *err) override;

private:
    struct Impl;
    static bool compile_dir(Impl &im, const std::string &dir, int w, int h, int threads, size_t anchors,
                            std::string *err);
    std::unique_ptr<Impl> impl_;
    int w_ = 0, h_ = 0;
    float conf_ = 0.25f, iou_ = 0.45f;
    int threads_ = 1;
};
