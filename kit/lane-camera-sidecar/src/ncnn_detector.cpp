// SPDX-License-Identifier: GPL-3.0-or-later
#include "ncnn_detector.h"

#include <cstdio>
#include <cstring>

#include "net.h"

namespace {

const size_t kChannels = 84;   // 4 box values + 80 COCO classes (YOLO11n)

}  // namespace

struct NcnnDetector::Impl {
    std::shared_ptr<ncnn::Net> net;   // 0.1.38: shared between detectors opened with open_shared
    bool loaded = false;
    ncnn::Mat in;                     // 0.1.40: the input picture, reused (create() keeps the memory when the size is the same)
    std::vector<float> flat;          // 0.1.40: the output rows, reused
};

NcnnDetector::NcnnDetector() : impl_(new Impl) {}

NcnnDetector::~NcnnDetector() { close(); }

void NcnnDetector::close() {
    if (impl_) impl_->loaded = false;
    w_ = h_ = 0;
}

bool NcnnDetector::usable() const { return impl_ && impl_->loaded; }

bool NcnnDetector::open(const std::string &dir, int w, int h, float conf, float iou, int threads,
                        std::string *err) {
    close();
    w_ = w;
    h_ = h;
    conf_ = conf;
    iou_ = iou;

    impl_->net = std::make_shared<ncnn::Net>();
    impl_->net->opt.use_vulkan_compute = false;   // CPU only: the head unit has no Vulkan
    impl_->net->opt.num_threads = threads;
    impl_->net->opt.use_packing_layout = true;
    impl_->net->opt.flush_denormals = 3;   // 0.1.37: DAZ and FTZ on (no denormal stalls); no change measured on host

    const std::string param = dir + "/model.ncnn.param";
    const std::string bin = dir + "/model.ncnn.bin";
    if (impl_->net->load_param(param.c_str()) != 0) {
        if (err) *err = "load_param failed: " + param;
        return false;
    }
    if (impl_->net->load_model(bin.c_str()) != 0) {
        if (err) *err = "load_model failed: " + bin;
        return false;
    }
    impl_->loaded = true;
    return true;
}

bool NcnnDetector::open_shared(const NcnnDetector &src, int w, int h, float conf, float iou, std::string *err) {
    close();
    if (!src.usable()) {
        if (err) *err = "open_shared: the source model is not loaded";
        return false;
    }
    w_ = w;
    h_ = h;
    conf_ = conf;
    iou_ = iou;
    impl_->net = src.impl_->net;   // same weights and options; the reference count keeps them alive
    impl_->loaded = true;
    return true;
}

std::vector<Detection> NcnnDetector::detect(const std::vector<float> &chw, int w, int h) {
    std::vector<Detection> out;
    if (!usable() || w != w_ || h != h_ || chw.size() != 3u * w * h) return out;

    // The input is planar RGB in [0, 1]. Copy channel by channel: ncnn pads each channel.
    ncnn::Mat &in = impl_->in;
    in.create(w, h, 3);
    const size_t plane = static_cast<size_t>(w) * h;
    for (int c = 0; c < 3; ++c) {
        std::memcpy(in.channel(c), chw.data() + c * plane, plane * sizeof(float));
    }

    ncnn::Extractor ex = impl_->net->create_extractor();
    if (ex.input("in0", in) != 0) {
        std::fprintf(stderr, "ncnn: input in0 rejected\n");
        return out;
    }
    ncnn::Mat res;
    if (ex.extract("out0", res) != 0) {
        std::fprintf(stderr, "ncnn: extract out0 failed\n");
        return out;
    }

    // Expect 84 rows of N anchors (the (1, 84, N) tensor, batch dropped). Pack the rows contiguously.
    size_t anchors = 0;
    for (int s : {8, 16, 32}) anchors += static_cast<size_t>((h / s) * (w / s));
    // The export may store the 84 rows as height (c=1, h=84) or as channels (c=84, h=1); both are read.
    const bool rows_are_h = res.c == 1 && static_cast<size_t>(res.h) == kChannels;
    const bool rows_are_c = static_cast<size_t>(res.c) == kChannels && res.h == 1;
    if (!(rows_are_h || rows_are_c) || static_cast<size_t>(res.w) != anchors) {
        std::fprintf(stderr, "ncnn: unexpected out0 shape c=%d h=%d w=%d\n", res.c, res.h, res.w);
        return out;
    }
    std::vector<float> &flat = impl_->flat;
    flat.resize(kChannels * anchors);
    for (size_t r = 0; r < kChannels; ++r) {
        const float *src = rows_are_h ? res.row(static_cast<int>(r)) : res.channel(static_cast<int>(r));
        std::memcpy(&flat[r * anchors], src, anchors * sizeof(float));
    }
    return yolo_decode(flat.data(), kChannels, anchors, kChannels - 4, conf_, iou_);
}
