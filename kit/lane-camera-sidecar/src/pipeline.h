// SPDX-License-Identifier: GPL-3.0-or-later
// The sidecar's per-picture pipeline: keeps the newest picture of each pair (access units; no rolling window, 0.1.96) and either
//   - motion (0.1.22, the unit's mode): samples the recorder pictures at 5 fps per pair while a turn signal is on
//     (backfilling the last 2 s when the signal comes on) and runs the motion check of motion_flow.h, or
//   - the detector mode (before 0.1.22): asks LaneLogic for picks, decodes them and runs the Inferencer.
// No I/O here; the caller feeds pictures and states.
#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <vector>
#include "frame_decoder.h"
#include "inferencer.h"
#include "lane_logic.h"
#include "motion_flow.h"

struct PipelineResult {
    Phase phase = Phase::Idle;
    size_t picks = 0;     // pictures selected (detector: by LaneLogic; motion: sampled, incl. backfill)
    size_t decoded = 0;   // of those, decoded successfully
    bool analysed = false;
    Verdict verdict;      // valid when analysed
    MotionVerdict motion; // 0.1.28: the motion check's counts for this pipeline's pair (valid when analysed, motion mode)
    double decode_ms = 0.0;   // time to decode the picks (prepare_picture + decoder), when analysed
    double infer_ms = 0.0;    // time of the engine's infer() (motion: the check itself), when analysed
    double fps = 0.0;         // motion: sampling rate per recorder pair for this picture (0.1.24), when analysed
};

class Pipeline {
public:
    // motion = true: the motion check (0.1.22); false: the Inferencer with LaneLogic picks (detector mode)
    Pipeline(const LogicConfig &cfg, FrameDecoder &decoder, Inferencer &engine, bool motion = false);

    // Control from the UI app: receive on/off, and the side to analyse (None = no analysis).
    void set_control(bool receive, Blinker analyse);

    // One picture (Annex B access unit) with its pair tag, arrival time and the car speed (km/h, < 0 = unknown).
    PipelineResult on_picture(int tag, double t_s, size_t index, std::vector<uint8_t> annexb, double speed_kmh = -1.0);

    size_t stored() const { return store_.size(); }
    // 0.1.28: the recorder pair this pipeline takes (9 or 10); 0 = both (one pipeline for both pairs)
    void set_pair(int tag) { pair_tag_ = tag; }

private:
    struct Stored {
        PictureRef ref;
        std::vector<uint8_t> annexb;
        double speed_kmh;
    };
    PipelineResult motion_on_picture(int tag, double t_s, size_t index, std::vector<uint8_t> annexb, double speed_kmh);
    // decode one stored picture and feed it to the motion engine; false when it could not be decoded
    bool motion_sample(const Stored &s, PipelineResult &r);
    // the stored picture with this stream index, or null when it has left the window
    const Stored *find_stored(size_t index) const;

    LaneLogic logic_;
    FrameDecoder &decoder_;
    Inferencer &engine_;
    Blinker side_ = Blinker::None;
    bool receive_ = false;
    bool motion_;
    int pair_tag_ = 0;              // 0.1.28: the pair this pipeline takes (0 = both)
    bool activated_ = false;        // the signal came on (or changed side): backfill on the next picture
    size_t pair_count_[2] = {0, 0}; // pictures per pair (rear 9, side 10) since the last backfill
    MotionEngine motion_engine_;
    std::deque<Stored> store_;   // detector mode: the newest picture of each pair only (no rolling window, 0.1.96)
    // 0.1.30: sampled pictures waiting for the motion check, by stream index, oldest first (backfill, then arrivals)
    std::deque<size_t> pending_;
};
