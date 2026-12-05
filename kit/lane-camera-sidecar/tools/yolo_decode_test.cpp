// SPDX-License-Identifier: GPL-3.0-or-later
// yolo_decode_test: checks yolo_decode against detections from the Ultralytics NMS
// (expected file: one line per box "cls score x1 y1 x2 y2"). Host only.
//
//   yolo_decode_test OUT.bin N EXPECT.txt
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include "../src/yolo_decode.h"

int main(int argc, char **argv) {
    if (argc != 4) { std::fprintf(stderr, "usage: yolo_decode_test OUT.bin N EXPECT.txt\n"); return 2; }
    size_t n = (size_t)std::atoi(argv[2]);
    const size_t channels = 84, classes = 80;
    std::vector<float> out(channels * n);
    FILE *f = std::fopen(argv[1], "rb");
    if (!f || std::fread(out.data(), sizeof(float), out.size(), f) != out.size()) {
        std::fprintf(stderr, "cannot read %s\n", argv[1]);
        return 1;
    }
    std::fclose(f);

    std::vector<Detection> got = yolo_decode(out.data(), channels, n, classes, 0.25f, 0.45f);

    FILE *e = std::fopen(argv[3], "r");
    if (!e) { std::fprintf(stderr, "cannot read %s\n", argv[3]); return 1; }
    std::vector<Detection> want;
    Detection d;
    while (std::fscanf(e, "%d %f %f %f %f %f", &d.cls, &d.score, &d.x1, &d.y1, &d.x2, &d.y2) == 6) want.push_back(d);
    std::fclose(e);

    bool ok = got.size() == want.size();
    for (size_t i = 0; ok && i < want.size(); ++i) {
        const Detection &a = got[i], &b = want[i];
        float tol = 0.5f;   // Ultralytics works in float too; a pixel of rounding is fine
        ok = a.cls == b.cls && std::fabs(a.score - b.score) < 0.01f && std::fabs(a.x1 - b.x1) < tol &&
             std::fabs(a.y1 - b.y1) < tol && std::fabs(a.x2 - b.x2) < tol && std::fabs(a.y2 - b.y2) < tol;
    }
    std::printf("%s: got %zu boxes, expected %zu\n", ok ? "ok  " : "FAIL", got.size(), want.size());
    for (const Detection &g : got)
        std::printf("  cls %d score %.2f box %.1f %.1f %.1f %.1f\n", g.cls, g.score, g.x1, g.y1, g.x2, g.y2);
    return ok ? 0 : 1;
}
