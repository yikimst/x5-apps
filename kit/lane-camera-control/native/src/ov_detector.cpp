// SPDX-License-Identifier: GPL-3.0-or-later
#include "ov_detector.h"

#include <dirent.h>
#include <sys/stat.h>
#include <cerrno>

#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "openvino/openvino.hpp"
#include "runtime_detector.h"

namespace {

const size_t kChannels = 84;   // 4 box values + 80 COCO classes (YOLO11n)

// 0.1.103: the OpenVINO model cache lives in RAM (under /run, a tmpfs), never on the SSD (its IO is the problem). Made when missing;
// "" when /run cannot take it (the models compile without a cache then).
const char *kOvCacheDir = "/run/lane-camera-sidecar/ov_cache";

std::string ov_cache_dir() {
    static std::string made;   // made once per process
    if (!made.empty()) return made;
    const char *parts[] = {"/run/lane-camera-sidecar", kOvCacheDir};
    for (const char *p : parts) {
        if (mkdir(p, 0755) != 0 && errno != EEXIST) {
            std::fprintf(stderr, "ov: no model cache (%s: %s)\n", p, std::strerror(errno));
            return "";
        }
    }
    made = kOvCacheDir;
    return made;
}

// The first *.xml in dir, or "" when there is none.
std::string find_xml(const std::string &dir) {
    DIR *d = opendir(dir.c_str());
    if (!d) return "";
    std::string found;
    while (struct dirent *e = readdir(d)) {
        std::string n = e->d_name;
        if (n.size() > 4 && n.compare(n.size() - 4, 4, ".xml") == 0) {
            found = dir + "/" + n;
            break;
        }
    }
    closedir(d);
    return found;
}

}  // namespace

struct OvDetector::Impl {
    ov::Core core;
    ov::CompiledModel compiled;
    ov::InferRequest req;
    std::string dir;
    bool loaded = false;
    size_t anchors = 0;
};

// Compiles the IR in dir for the CPU plugin and checks its input (1,3,h,w) and output (1,84,N).
bool OvDetector::compile_dir(Impl &im, const std::string &dir, int w, int h, int threads, size_t anchors,
                             std::string *err) {
    try {
        const std::string xml = find_xml(dir);
        if (xml.empty()) {
            if (err) *err = "no .xml model in " + dir;
            return false;
        }
        std::shared_ptr<ov::Model> model = im.core.read_model(xml);
        // 0.1.84: the thread count comes from the caller (RuntimeDetector passes kOvInferenceThreads); the hint is kOvHint.
        const int th = threads;
        const std::string hint = kOvHint;
        std::fprintf(stderr, "ov: inference threads %d, hint %s\n", th, hint.c_str());
        ov::AnyMap cfg{{"INFERENCE_NUM_THREADS", th}, {"PERFORMANCE_HINT", hint}};
        const std::string cache = ov_cache_dir();   // 0.1.103: the compiled blob is kept in RAM for the next load or reload
        if (!cache.empty()) cfg["CACHE_DIR"] = cache;
        ov::CompiledModel cm = im.core.compile_model(model, "CPU", cfg);

        const ov::Shape in_shape = cm.input().get_shape();
        const ov::Shape want_in{1, 3, static_cast<size_t>(h), static_cast<size_t>(w)};
        if (in_shape != want_in) {
            if (err) *err = "input shape differs from " + std::to_string(h) + "x" + std::to_string(w);
            return false;
        }
        const ov::Shape out_shape = cm.output().get_shape();
        if (out_shape.size() != 3 || out_shape[0] != 1 || out_shape[1] != kChannels || out_shape[2] != anchors) {
            if (err) *err = "output shape differs from (1, 84, " + std::to_string(anchors) + ")";
            return false;
        }
        im.req = cm.create_infer_request();
        im.compiled = cm;
        im.dir = dir;
        im.loaded = true;
        return true;
    } catch (const std::exception &ex) {
        if (err) *err = std::string("openvino: ") + ex.what();
        return false;
    }
}

static size_t anchors_of(int w, int h) {
    size_t a = 0;
    for (int s : {8, 16, 32}) a += static_cast<size_t>((h / s) * (w / s));
    return a;
}

OvDetector::OvDetector() : impl_(new Impl) {}

OvDetector::~OvDetector() = default;

bool OvDetector::usable() const { return impl_ && impl_->loaded; }

bool OvDetector::open(const std::string &dir, int w, int h, float conf, float iou, int threads, std::string *err) {
    w_ = w;
    h_ = h;
    conf_ = conf;
    iou_ = iou;
    threads_ = threads;
    impl_.reset(new Impl);
    return compile_dir(*impl_, dir, w, h, threads, anchors_of(w, h), err);
}

bool OvDetector::reload(const std::string &dir, std::string *err) {
    if (usable() && impl_->dir == dir) return true;
    std::unique_ptr<Impl> next(new Impl);
    if (!compile_dir(*next, dir, w_, h_, threads_, anchors_of(w_, h_), err)) return false;   // the current model stays
    impl_ = std::move(next);
    return true;
}

std::vector<Detection> OvDetector::detect(const std::vector<float> &chw, int w, int h) {
    std::vector<Detection> out;
    if (!usable() || w != w_ || h != h_ || chw.size() != 3u * static_cast<size_t>(w) * h) return out;

    const size_t n = anchors_of(w, h);
    const float *p = nullptr;
    try {
        ov::Tensor in = impl_->req.get_input_tensor();
        if (in.get_size() != chw.size()) return out;
        std::memcpy(in.data<float>(), chw.data(), chw.size() * sizeof(float));   // planar RGB in [0, 1], as ncnn
        impl_->req.infer();

        const ov::Tensor res = impl_->req.get_output_tensor();
        if (res.get_size() != kChannels * n) {
            std::fprintf(stderr, "openvino: unexpected output size %zu\n", res.get_size());
            return out;
        }
        // (1, 84, N): channel-major rows, as yolo_decode reads them.
        p = res.data<const float>();
    } catch (const std::exception &ex) {   // 0.1.84: an inference error is logged; this frame gives no detections
        std::fprintf(stderr, "openvino: inference failed: %s\n", ex.what());
        return out;
    }
    std::vector<Detection> dets = yolo_decode(p, kChannels, n, kChannels - 4, conf_, iou_);
    // LCS_OV_DEBUG=1: the first few analyses print the output range and the first detections (diagnosis only).
    static int dbg_left = -1;
    if (dbg_left < 0) dbg_left = std::getenv("LCS_OV_DEBUG") != nullptr ? 3 : 0;
    if (dbg_left > 0) {
        --dbg_left;
        float mx = -1e30f, mn = 1e30f, best = 0.0f;
        for (size_t c = 4; c < kChannels; ++c)
            for (size_t i = 0; i < n; ++i) {
                const float v = p[c * n + i];
                if (v > mx) mx = v;
                if (v < mn) mn = v;
                if (v > best) best = v;
            }
        std::fprintf(stderr, "ov debug: out range [%g, %g], best class score %.3f, detections %zu\n",
                     static_cast<double>(mn), static_cast<double>(mx), static_cast<double>(best), dets.size());
        for (size_t k = 0; k < dets.size() && k < 3; ++k)
            std::fprintf(stderr, "  det cls %d score %.3f box %.1f %.1f %.1f %.1f\n", dets[k].cls,
                         static_cast<double>(dets[k].score), static_cast<double>(dets[k].x1),
                         static_cast<double>(dets[k].y1), static_cast<double>(dets[k].x2),
                         static_cast<double>(dets[k].y2));
    }
    return dets;
}
