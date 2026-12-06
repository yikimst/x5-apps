// SPDX-License-Identifier: GPL-3.0-or-later
// The sidecar's per-picture pipeline: keeps the last window of pictures (access units),
// asks LaneLogic whether to analyse, decodes the picks (prepare_picture + FrameDecoder)
// and runs the Inferencer. No I/O here; the caller feeds pictures and states.
#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <vector>
#include "frame_decoder.h"
#include "inferencer.h"
#include "lane_logic.h"

struct PipelineResult {
    Phase phase = Phase::Idle;
    size_t picks = 0;     // pictures selected by LaneLogic
    size_t decoded = 0;   // of those, decoded successfully
    bool analysed = false;
    Verdict verdict;      // valid when analysed
    double decode_ms = 0.0;   // time to decode the picks (prepare_picture + decoder), when analysed
    double infer_ms = 0.0;    // time of the engine's infer(), when analysed
};

class Pipeline {
public:
    Pipeline(const LogicConfig &cfg, FrameDecoder &decoder, Inferencer &engine);

    // Control from the UI app: receive on/off, and the side to analyse (None = no analysis).
    void set_control(bool receive, Blinker analyse);

    // One picture (Annex B access unit) with its pair tag and arrival time.
    PipelineResult on_picture(int tag, double t_s, size_t index, std::vector<uint8_t> annexb);

    size_t stored() const { return store_.size(); }

private:
    struct Stored {
        PictureRef ref;
        std::vector<uint8_t> annexb;
    };
    LaneLogic logic_;
    FrameDecoder &decoder_;
    Inferencer &engine_;
    double window_s_;
    Blinker side_ = Blinker::None;
    std::deque<Stored> store_;
};
