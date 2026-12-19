// SPDX-License-Identifier: GPL-3.0-or-later
// Inference interface for the sidecar. Gets the decoded pictures of one trigger (oldest
// first, NV12) and the side that is signalling, and returns a warning decision.
#pragma once

#include <vector>
#include "frame_decoder.h"
#include "lane_logic.h"
#include "yolo_decode.h"

struct Verdict {
    bool warn = false;
    double score = 0.0;         // score of the chosen region; engine-specific
    double score_left = 0.0;    // mosaic left half (x 0..639), for logs and tuning
    double score_right = 0.0;   // mosaic right half (x 640..1279)
    int skipped = 0;            // motion check: samples in the window with too little overlap to compare (0.1.22)
    std::vector<Detection> detections;   // detector engines: rear picture boxes in mosaic pixels (logs)
    std::vector<Detection> side_detections;   // side picture boxes in mosaic pixels (logs; not in the decision)
};

class Inferencer {
public:
    virtual ~Inferencer() {}
    // How many of the newest decoded pictures the engine needs (0 = all selected pictures).
    virtual size_t frames_needed() const { return 0; }
    virtual Verdict infer(const std::vector<Frame> &frames, Blinker side) = 0;
};
