// SPDX-License-Identifier: GPL-3.0-or-later
#include "pipeline.h"

#include "au_prep.h"

#include <algorithm>
#include <chrono>
#include <cstdio>

namespace {
// 0.1.29: every picture of each pair (15 fps per pair) when the speed is known. Each pair decodes on its own core
// (0.1.28), about 19 ms per picture, so 15 fps is about 30% of a core per pair. The earlier 5 and 7.5 fps tiers
// (0.1.24) left the shift between two samples larger than the overlap of the zone at 25..60 km/h, so the check
// skipped those samples. Speed unknown: 5 fps (the check does not flag without speed).
size_t sample_period(double kmh) {
    if (kmh < 0.0) return 3;
    return 1;
}
// the backfill at the signal's start takes at most this many pictures per pair (newest first), so the burst stays
// at about 20 decodes whatever the rate
const size_t kMaxBackfillPerPair = 10;
// 0.1.96: no rolling window; the backfill at the signal's start only reaches pictures that arrived after it
const double kBackfillS = 1.0;
const int kMotionPairRear = 9, kMotionPairSide = 10;

double now_ms() {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// Decode failures are logged (the first few, then every 100th) so the cause shows in the journal (0.1.20).
void note_failure(const char *what, int tag, size_t index, size_t bytes) {
    static unsigned long count = 0;
    ++count;
    if (count <= 5 || count % 100 == 0)
        std::fprintf(stderr, "pipeline: %s (tag %d, picture %zu, %zu bytes), failure %lu\n", what, tag, index, bytes, count);
}
}  // namespace

Pipeline::Pipeline(const LogicConfig &cfg, FrameDecoder &decoder, Inferencer &engine, bool motion)
    : logic_(cfg), decoder_(decoder), engine_(engine), motion_(motion) {}

void Pipeline::set_control(bool receive, Blinker analyse) {
    if (analyse != Blinker::None && analyse != side_) activated_ = true;   // signal on, or changed side
    if (analyse == Blinker::None || !receive) activated_ = false;
    if (activated_ || !receive || analyse != side_) store_.clear();   // from the signal on: no picture from before it
    side_ = analyse;
    receive_ = receive;
    logic_.set_receive(receive, analyse);
}

PipelineResult Pipeline::on_picture(int tag, double t_s, size_t index, std::vector<uint8_t> annexb, double speed_kmh) {
    if (motion_) return motion_on_picture(tag, t_s, index, std::move(annexb), speed_kmh);

    PipelineResult r;
    // keep only the newest picture of this pair (the logic picks the newest of each pair)
    const bool pair = tag == 9 || tag == 10;
    if (pair) {
        for (auto it = store_.begin(); it != store_.end();) it = it->ref.tag == tag ? store_.erase(it) : it + 1;
        store_.push_back({{tag, t_s, index}, std::move(annexb), speed_kmh});
    }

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
        bool found = false;
        for (const Stored &s : store_) {
            if (s.ref.index != p->index) continue;
            found = true;
            Frame fr;
            if (decoder_.decode(prepare_picture(s.annexb), fr)) {
                fr.tag = s.ref.tag;
                r.decoded++;
                frames.push_back(fr);
            } else {
                decoder_.reset();   // a failed picture must not leave the decoder in a bad state
                note_failure("decode failed", s.ref.tag, s.ref.index, s.annexb.size());
            }
            break;
        }
        if (!found) note_failure("picture not in store", p->tag, p->index, 0);
    }
    const double t_infer = now_ms();
    r.decode_ms = t_infer - t_decode;
    r.verdict = engine_.infer(frames, side_);
    r.infer_ms = now_ms() - t_infer;
    r.analysed = true;
    return r;
}

const Pipeline::Stored *Pipeline::find_stored(size_t index) const {
    for (size_t i = store_.size(); i-- > 0;)
        if (store_[i].ref.index == index) return &store_[i];
    return nullptr;
}

bool Pipeline::motion_sample(const Stored &s, PipelineResult &r) {
    r.picks++;
    Frame fr;
    if (!decoder_.decode(prepare_picture(s.annexb), fr)) {
        decoder_.reset();   // a failed picture must not leave the decoder in a bad state
        note_failure("decode failed", s.ref.tag, s.ref.index, s.annexb.size());
        return false;
    }
    r.decoded++;
    const size_t luma = static_cast<size_t>(fr.width) * static_cast<size_t>(fr.height);
    if (fr.width != 1280 || fr.height != 480 || fr.nv12.size() < luma) {
        note_failure("unexpected picture size", s.ref.tag, s.ref.index, fr.nv12.size());
        return false;
    }
    motion_engine_.on_picture(s.ref.tag, fr.nv12.data(), static_cast<size_t>(fr.width), s.ref.t_s, s.speed_kmh, side_);
    return true;
}

PipelineResult Pipeline::motion_on_picture(int tag, double t_s, size_t index, std::vector<uint8_t> annexb, double speed_kmh) {
    PipelineResult r;
    const bool pair = tag == kMotionPairRear || tag == kMotionPairSide;
    if (!pair) return r;   // not a recorder picture: nothing to do
    if (pair_tag_ != 0 && tag != pair_tag_) return r;   // the other pair has its own pipeline (0.1.28)
    const size_t period = sample_period(speed_kmh);

    // no rolling window (0.1.96): the newest picture of this pair only; the store is cleared when the signal comes on
    for (auto it = store_.begin(); it != store_.end();) it = it->ref.tag == tag ? store_.erase(it) : it + 1;
    store_.push_back({{tag, t_s, index}, std::move(annexb), speed_kmh});

    if (!receive_) {   // no receive: no window, no history (same rule as the detector mode)
        store_.clear();
        motion_engine_.reset();
        activated_ = false;
        pair_count_[0] = pair_count_[1] = 0;
        pending_.clear();
        r.phase = Phase::NotReceiving;
        return r;
    }
    if (side_ == Blinker::None) {
        pending_.clear();
        r.phase = Phase::Idle;
        return r;
    }
    r.phase = Phase::Ready;

    const double t_start = now_ms();
    const size_t p = tag == kMotionPairRear ? 0 : 1;
    if (activated_) {
        // the signal came on: the history starts again. 0.1.30: the backfill is the last kBackfillS of pictures per
        // pair (every period-th picture, counted back from the newest, at most kMaxBackfillPerPair per pair). It is
        // queued oldest first; the newest arrival is among it, so it is not queued again.
        activated_ = false;
        motion_engine_.reset();
        pair_count_[0] = pair_count_[1] = 0;
        pending_.clear();
        std::vector<size_t> picks;   // stream indices
        for (size_t q = 0; q < 2; ++q) {
            const int want = q == 0 ? kMotionPairRear : kMotionPairSide;
            size_t k = 0, taken = 0;
            for (size_t i = store_.size(); i-- > 0;) {
                if (t_s - store_[i].ref.t_s > kBackfillS) break;   // store is in time order
                if (store_[i].ref.tag != want) continue;
                if (k++ % period == 0 && taken < kMaxBackfillPerPair) {
                    picks.push_back(store_[i].ref.index);
                    ++taken;
                }
            }
        }
        std::sort(picks.begin(), picks.end());
        pending_.assign(picks.begin(), picks.end());
    } else if (++pair_count_[p] % period == 0) {
        pending_.push_back(index);   // a sampled arrival: after the backfill and any earlier arrivals
    }

    // the motion check takes the pending pictures in arrival order; the live picture is the last of them
    bool any = false;
    while (!pending_.empty()) {
        const size_t idx = pending_.front();
        pending_.pop_front();
        const Stored *s = find_stored(idx);
        if (!s) {
            note_failure("picture left the window before its check", tag, idx, 0);
            continue;
        }
        if (motion_sample(*s, r)) any = true;
    }
    r.analysed = any;
    const double t_check = now_ms();
    r.decode_ms = t_check - t_start;
    if (r.analysed) {
        r.verdict = Verdict();
        const MotionVerdict mv = motion_engine_.verdict(side_);
        r.motion = mv;
        r.verdict.warn = mv.warn;
        r.verdict.score = mv.score;
        r.verdict.score_left = mv.score_left;
        r.verdict.score_right = mv.score_right;
        r.verdict.skipped = mv.no_compare;
    }
    r.infer_ms = now_ms() - t_check;
    r.fps = 15.0 / static_cast<double>(period);
    return r;
}
