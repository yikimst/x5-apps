// SPDX-License-Identifier: GPL-3.0-or-later
#include "ort_detector.h"

#include <dlfcn.h>
#include <cstdio>
#include <cstring>

#include "onnxruntime/onnxruntime_c_api.h"

namespace {

const int kApiVersion = 20;   // the ONNX Runtime 1.20.x C API; the header is newer (31), append-only
const size_t kClasses = 80;   // COCO, the stock Ultralytics model

// Takes ownership of st: copies its message into err (if given) and releases it.
bool take_status(const OrtApi *api, OrtStatus *st, std::string *err) {
    if (!st) return true;
    if (err) *err = api->GetErrorMessage(st);
    api->ReleaseStatus(st);
    return false;
}

}  // namespace

OrtDetector::~OrtDetector() { close(); }

void OrtDetector::close() {
    const OrtApi *api = static_cast<const OrtApi *>(api_);
    if (api) {
        if (sess_) api->ReleaseSession(static_cast<OrtSession *>(sess_));
        if (mem_) api->ReleaseMemoryInfo(static_cast<OrtMemoryInfo *>(mem_));
        if (env_) api->ReleaseEnv(static_cast<OrtEnv *>(env_));
    }
    sess_ = nullptr;
    mem_ = nullptr;
    env_ = nullptr;
    api_ = nullptr;
    if (dl_) dlclose(dl_);
    dl_ = nullptr;
}

bool OrtDetector::open(const std::string &lib, const std::string &model, int size, float conf,
                       float iou, int threads, std::string *err) {
    close();
    size_ = size;
    conf_ = conf;
    iou_ = iou;

    dl_ = dlopen(lib.c_str(), RTLD_NOW | RTLD_LOCAL);
    if (!dl_) {
        if (err) *err = dlerror();
        return false;
    }
    typedef const OrtApiBase *(*GetBaseFn)(void);
    GetBaseFn get_base = reinterpret_cast<GetBaseFn>(dlsym(dl_, "OrtGetApiBase"));
    if (!get_base) {
        if (err) *err = "OrtGetApiBase not found";
        close();
        return false;
    }
    const OrtApi *api = get_base()->GetApi(kApiVersion);
    if (!api) {
        if (err) *err = "runtime does not provide the requested API version";
        close();
        return false;
    }
    api_ = api;

    OrtEnv *env = nullptr;
    if (!take_status(api, api->CreateEnv(ORT_LOGGING_LEVEL_WARNING, "lane-camera-sidecar", &env), err)) {
        close();
        return false;
    }
    env_ = env;

    OrtSessionOptions *so = nullptr;
    OrtSession *sess = nullptr;
    bool ok = take_status(api, api->CreateSessionOptions(&so), err) &&
              take_status(api, api->SetIntraOpNumThreads(so, threads), err) &&
              take_status(api, api->SetSessionGraphOptimizationLevel(so, ORT_ENABLE_ALL), err) &&
              take_status(api, api->CreateSession(env, model.c_str(), so, &sess), err);
    if (so) api->ReleaseSessionOptions(so);
    if (!ok) {
        close();
        return false;
    }
    sess_ = sess;

    OrtMemoryInfo *mem = nullptr;
    if (!take_status(api, api->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &mem), err)) {
        close();
        return false;
    }
    mem_ = mem;
    return true;
}

std::vector<Detection> OrtDetector::detect(const std::vector<float> &chw, int w, int h) {
    std::vector<Detection> out;
    if (w != h) return out;   // square input only (0.1.35)
    const int size = w;
    const OrtApi *api = static_cast<const OrtApi *>(api_);
    if (!api || !sess_ || size != size_ || chw.size() != 3u * size * size) return out;

    int64_t shape[4] = {1, 3, size, size};
    OrtValue *in = nullptr;
    // The runtime only reads the input buffer; the cast is for the C API's non-const void *.
    OrtStatus *st = api->CreateTensorWithDataAsOrtValue(
        static_cast<OrtMemoryInfo *>(mem_), const_cast<float *>(chw.data()),
        chw.size() * sizeof(float), shape, 4, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &in);
    if (st) {
        std::fprintf(stderr, "ort: input tensor: %s\n", api->GetErrorMessage(st));
        api->ReleaseStatus(st);
        return out;
    }

    const char *in_names[] = {"images"};
    const char *out_names[] = {"output0"};
    OrtValue *res = nullptr;
    st = api->Run(static_cast<OrtSession *>(sess_), nullptr, in_names,
                  static_cast<const OrtValue *const *>(&in), 1, out_names, 1, &res);
    if (st) {
        std::fprintf(stderr, "ort: run: %s\n", api->GetErrorMessage(st));
        api->ReleaseStatus(st);
        api->ReleaseValue(in);
        return out;
    }

    float *data = nullptr;
    OrtStatus *sd = api->GetTensorMutableData(res, reinterpret_cast<void **>(&data));
    if (sd) {
        api->ReleaseStatus(sd);
    } else {
        // YOLO11: (1, 4 + classes, anchors) channels-major. anchors = sum over strides 8, 16, 32.
        size_t anchors = 0;
        for (int s : {8, 16, 32}) anchors += static_cast<size_t>((size / s) * (size / s));
        out = yolo_decode(data, 4 + kClasses, anchors, kClasses, conf_, iou_);
    }
    api->ReleaseValue(res);
    api->ReleaseValue(in);
    return out;
}
