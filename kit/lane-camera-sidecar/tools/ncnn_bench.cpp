// SPDX-License-Identifier: GPL-3.0-or-later
// Loads the YOLO11n ncnn model and runs N inferences on a synthetic 640x640 picture; prints the
// time per inference. Usage:
//   ncnn_bench MODEL_DIR [iterations] [threads]
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#include "ncnn_detector.h"

int main(int argc, char **argv) {
    if (argc < 2) {
        std::fprintf(stderr, "usage: %s MODEL_DIR [iterations] [threads]\n", argv[0]);
        return 2;
    }
    int iters = argc > 2 ? std::atoi(argv[2]) : 10;
    int threads = argc > 3 ? std::atoi(argv[3]) : 1;
    const int size = 640;

    NcnnDetector det;
    std::string err;
    if (!det.open(argv[1], size, size, 0.25f, 0.45f, threads, &err)) {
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
