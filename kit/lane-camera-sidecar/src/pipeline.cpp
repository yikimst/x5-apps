// SPDX-License-Identifier: GPL-3.0-or-later
#include "pipeline.h"

#include "au_prep.h"

#include <chrono>

namespace {
double now_ms() {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
}  // namespace

Pipeline::Pipeline(const LogicConfig &cfg, FrameDecoder &decoder, Inferencer &engine)
    : logic_(cfg), decoder_(decoder), engine_(engine), window_s_(cfg.window_s) {}

void Pipeline::set_control(bool receive, Blinker analyse) {
    side_ = analyse;
    logic_.set_receive(receive, analyse);
}

PipelineResult Pipeline::on_picture(int tag, double t_s, size_t index, std::vector<uint8_t> annexb) {
    PipelineResult r;
    store_.push_back({{tag, t_s, index}, std::move(annexb)});
    while (!store_.empty() && t_s - store_.front().ref.t_s > window_s_) store_.pop_front();

    Decision d = logic_.on_picture(tag, t_s, index);
    r.phase = d.phase;
    if (d.phase == Phase::NotReceiving) store_.clear();   // same rule as LaneLogic: no window below the speed threshold
    if (d.phase != Phase::Ready) return r;

    // picks are newest first; the engine gets the decoded pictures oldest first
    std::vector<Frame> frames;
    const double t_decode = now_ms();
    size_t limit = engine_.frames_needed();
    size_t decoded_newest = 0;
    for (auto p = d.picks.rbegin(); p != d.picks.rend(); ++p) {
        if (limit && decoded_newest >= limit) break;   // the engine only needs the newest pictures
        decoded_newest++;
        r.picks++;
        for (const Stored &s : store_) {
            if (s.ref.index != p->index) continue;
            Frame fr;
            if (decoder_.decode(prepare_picture(s.annexb), fr)) {
                fr.tag = s.ref.tag;
                r.decoded++;
                frames.push_back(fr);
            }
            break;
        }
    }
    const double t_infer = now_ms();
    r.decode_ms = t_infer - t_decode;
    r.verdict = engine_.infer(frames, side_);
    r.infer_ms = now_ms() - t_infer;
    r.analysed = true;
    return r;
}
