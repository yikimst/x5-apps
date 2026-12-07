// SPDX-License-Identifier: GPL-3.0-or-later
// Loads the ONNX Runtime library and a YOLO model, runs N inferences on a synthetic
// 640x640 picture, and prints the time per inference. Usage:
//   ort_bench LIBONNXRUNTIME MODEL.onnx [iterations] [threads]
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#include "ort_detector.h"

int main(int argc, char **argv) {
    if (argc < 3) {
        std::fprintf(stderr, "usage: %s LIBONNXRUNTIME MODEL.onnx [iterations] [threads]\n", argv[0]);
        return 2;
    }
    int iters = argc > 3 ? std::atoi(argv[3]) : 10;
    int threads = argc > 4 ? std::atoi(argv[4]) : 1;
    const int size = 640;

    OrtDetector det;
    std::string err;
    if (!det.open(argv[1], argv[2], size, 0.25f, 0.45f, threads, &err)) {
        std::fprintf(stderr, "open failed: %s\n", err.c_str());
        return 1;
    }

    std::vector<float> chw(3u * size * size);
    for (size_t i = 0; i < chw.size(); ++i) chw[i] = static_cast<float>((i * 37) % 255) / 255.0f;

    double total = 0, worst = 0;
    size_t dets = 0;
    for (int i = 0; i < iters; ++i) {
        auto t0 = std::chrono::steady_clock::now();
        dets = det.detect(chw, size, size).size();
        double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        total += ms;
        if (ms > worst) worst = ms;
    }
    std::printf("runs=%d threads=%d avg=%.1f ms max=%.1f ms detections(last)=%zu\n",
                iters, threads, total / iters, worst, dets);
    return 0;
}
