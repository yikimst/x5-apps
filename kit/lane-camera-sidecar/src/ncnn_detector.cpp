// SPDX-License-Identifier: GPL-3.0-or-later
#include "ncnn_detector.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>

#include "net.h"

namespace {

const size_t kChannels = 84;   // 4 box values + 80 COCO classes (YOLO11n)

}  // namespace

// 0.1.60: the loaded models by folder. Both pair detectors use the same copy of a model; a model is freed when no
// detector holds it any more (a switch to another model releases the previous one).
namespace {

std::mutex g_cache_m;
std::map<std::string, std::weak_ptr<ncnn::Net>> g_cache;

std::shared_ptr<ncnn::Net> load_net(const std::string &dir, int threads, std::string *err) {
    std::lock_guard<std::mutex> g(g_cache_m);
    auto it = g_cache.find(dir);
    if (it != g_cache.end()) {
        if (auto alive = it->second.lock()) return alive;
    }
    std::shared_ptr<ncnn::Net> net = std::make_shared<ncnn::Net>();
    net->opt.use_vulkan_compute = false;   // CPU only: the head unit has no Vulkan
    net->opt.num_threads = threads;
    net->opt.use_packing_layout = true;
    net->opt.flush_denormals = 3;   // 0.1.37: DAZ and FTZ on (no denormal stalls); no change measured on host

    const std::string param = dir + "/model.ncnn.param";
    const std::string bin = dir + "/model.ncnn.bin";
    if (net->load_param(param.c_str()) != 0) {
        if (err) *err = "load_param failed: " + param;
        return nullptr;
    }
    if (net->load_model(bin.c_str()) != 0) {
        if (err) *err = "load_model failed: " + bin;
        return nullptr;
    }
    g_cache[dir] = net;
    return net;
}

// 0.1.60: a new model must take the same input and give the (1, 84, N) output that detect() reads. Another shape
// would fail every sample, so it is refused here and the current model stays.
bool probe_net(ncnn::Net &net, int w, int h, std::string *err) {
    ncnn::Mat in(w, h, 3);
    in.fill(0.5f);
    ncnn::Extractor ex = net.create_extractor();
    if (ex.input("in0", in) != 0) {
        if (err) *err = "input in0 not accepted at " + std::to_string(w) + "x" + std::to_string(h);
        return false;
    }
    ncnn::Mat res;
    if (ex.extract("out0", res) != 0) {
        if (err) *err = "output out0 could not be computed";
        return false;
    }
    // release the output and the extractor's blobs before the net can be freed (ncnn aborts otherwise)
    const int rc = res.c, rh = res.h, rw = res.w;
    res.release();
    ex.clear();
    size_t anchors = 0;
    for (int s : {8, 16, 32}) anchors += static_cast<size_t>((h / s) * (w / s));
    const bool rows_are_h = rc == 1 && static_cast<size_t>(rh) == kChannels;
    const bool rows_are_c = static_cast<size_t>(rc) == kChannels && rh == 1;
    if (!(rows_are_h || rows_are_c) || static_cast<size_t>(rw) != anchors) {
        if (err) *err = "output shape differs from the detector's (expected 84 rows of " + std::to_string(anchors) + ")";
        return false;
    }
    return true;
}

}  // namespace

struct NcnnDetector::Impl {
    std::shared_ptr<ncnn::Net> net;   // 0.1.38: shared between detectors opened with open_shared
    std::string dir;                  // 0.1.60: the model folder of net
    int threads = 1;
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

    std::shared_ptr<ncnn::Net> net = load_net(dir, threads, err);
    if (!net) return false;
    impl_->net = net;
    impl_->dir = dir;
    impl_->threads = threads;
    impl_->loaded = true;
    return true;
}

bool NcnnDetector::reload(const std::string &dir, std::string *err) {
    if (usable() && impl_->dir == dir) return true;
    std::shared_ptr<ncnn::Net> net = load_net(dir, impl_->threads, err);
    if (!net) return false;   // the current model stays
    if (!probe_net(*net, w_, h_, err)) return false;   // the current model stays
    impl_->net = net;
    impl_->dir = dir;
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
    impl_->dir = src.impl_->dir;
    impl_->threads = src.impl_->threads;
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
    std::vector<Detection> dets = yolo_decode(flat.data(), kChannels, anchors, kChannels - 4, conf_, iou_);
    // LCS_NCNN_DEBUG=1: first few analyses print the output range and first detections (diagnosis only).
    static int dbg_left = -1;
    if (dbg_left < 0) dbg_left = std::getenv("LCS_NCNN_DEBUG") != nullptr ? 3 : 0;
    if (dbg_left > 0) {
        --dbg_left;
        float mx = -1e30f, mn = 1e30f, best = 0.0f;
        for (size_t c = 4; c < kChannels; ++c)
            for (size_t i = 0; i < anchors; ++i) {
                const float v = flat[c * anchors + i];
                if (v > mx) mx = v;
                if (v < mn) mn = v;
                if (v > best) best = v;
            }
        std::fprintf(stderr, "ncnn debug: out range [%g, %g], best class score %.3f, detections %zu\n",
                     static_cast<double>(mn), static_cast<double>(mx), static_cast<double>(best), dets.size());
        for (size_t k = 0; k < dets.size() && k < 3; ++k)
            std::fprintf(stderr, "  det cls %d score %.3f box %.1f %.1f %.1f %.1f\n", dets[k].cls,
                         static_cast<double>(dets[k].score), static_cast<double>(dets[k].x1),
                         static_cast<double>(dets[k].y1), static_cast<double>(dets[k].x2),
                         static_cast<double>(dets[k].y2));
    }
    return dets;
}
