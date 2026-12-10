// SPDX-License-Identifier: GPL-3.0-or-later
// 0.1.36: one worker thread per recorder pair (rear = pair 9, side = pair 10), each on its own CPU, with its own
// decoder and its own YOLO detector (INT8 320x160 ROI). The camera thread gives it every third picture of its pair
// (kSampleEvery: 15 pictures/s per pair -> 5 fps). While the UI asks for detection (receive on, a turn signal on)
// the worker first works the samples of the last kBacklogS seconds, then every new sample, and pushes one result
// per sample to the main thread, which decides the warning. The workers never decide anything themselves.
#pragma once

#include <condition_variable>
#include <map>
#include <string>
#include <cstddef>
#include <deque>
#include <memory>
#include <mutex>
#include <vector>

#include "au_frame_num.h"
#include "detect_inferencer.h"
#include "frame_decoder.h"
#include "input_state.h"
#include "lane_logic.h"

// The UI's H/W GPU decoder setting: true = the Intel Media SDK decoder, false = the FFmpeg one (set by the 'decoder' line).
void set_decoder_hw(bool hw);
// 0.1.61: which decoders opened at start (the log says so when the UI asks for one that is not there)
void set_decoder_available(bool hw_ok, bool sw_ok);
// 0.1.61: the decoder and the model for the status line: what the UI asked and what is in use or loaded
std::string decoder_status_text();
std::string model_status_text();

// 0.1.60: the folder that holds the model folders (with a trailing '/'), from the default or --model path.
void set_model_root(const std::string &root);
// 0.1.60: the UI's detection model: "int8", "fp16" or "fp32" (the 'model' line). Each worker switches its detector
// between two samples; a model that fails to load keeps the previous one. false: unknown name or no root.
bool set_model_choice(const std::string &name, std::string *err);
// 0.1.77: the UI's inference engine (ncnn or openvino); openvino is refused in a build without it
bool set_engine_choice(const std::string &name, std::string *err);
// 0.1.80: the UI's runtime setting in one: ncnn-int8, ncnn-fp16, ncnn-fp32, ov-int8 or ov-fp32
bool set_runtime_choice(const std::string &name, std::string *err);
// 0.1.81: the file that keeps the runtime choice (set before restore_runtime); restore_runtime applies it at start.
void set_runtime_file(const std::string &path);
bool restore_runtime(std::string *err);
// 0.1.84: the UI's "clear model" setting: back to ncnn INT8 and the saved runtime file removed.
bool clear_runtime(std::string *err);
std::string engine_choice();

// 0.1.44: --bench-live N (0 = off): work the live stream as if a request were on, N samples per pair, then report and exit.
extern unsigned long g_bench_live;

constexpr size_t kSampleEvery = 3;     // every third picture of a pair: 15 -> 5 pictures per second
constexpr double kBacklogS = 1.0;      // on a request: the samples of this many seconds before it are worked first
constexpr double kRingS = 1.5;         // samples kept in memory (the backlog and a little more)
constexpr unsigned long kStatEvery = 50;   // 0.1.43: timing window length (10 s at 5 fps)
constexpr size_t kMaxPending = 6;      // samples waiting for the detector; when more, the oldest are dropped

// One sampled picture of a pair: arrival time, stream index and Annex B bytes.
struct SampleJob {
    double t_s;
    size_t index;
    std::vector<uint8_t> annexb;
};

// The result of one sample: whether the pair's check hit on the signalled side, and the times it took.
struct SampleResult {
    int pair = 0;            // 0 = rear (pair 9), 1 = side (pair 10)
    double t_s = 0.0;        // arrival time of the sampled picture
    bool decoded = false;    // false: the picture could not be decoded (no hit)
    bool hit = false;        // a vehicle in the rear zone (rear) or in the side band (side)
    double score = 0.0;      // best confidence of the hits
    double decode_ms = 0.0;
    double infer_ms = 0.0;
    Blinker side = Blinker::None;   // the side the check was for
    const char *decoder = "none";   // 0.1.62: MSDK or FFmpeg, the decoder that gave this sample's picture (or tried it)
    std::string why;                // 0.1.63: why no picture came out (empty when decoded)
    bool gpu_tried = false;         // 0.1.67: the GPU (MSDK) decoder was asked for this picture
    bool gpu_ok = false;            // 0.1.67: the GPU gave the picture itself (no fallback needed)
    std::string gpu_why;            // 0.1.69: why the GPU gave no picture (set when it failed, also if FFmpeg then gave one)
};

// Results from the workers to the main thread.
class ResultQueue {
public:
    void push(const SampleResult &r);
    // waits up to timeout_ms for a result; false on timeout
    bool pop(SampleResult &r, int timeout_ms);
private:
    std::mutex m_;
    std::condition_variable cv_;
    std::deque<SampleResult> q_;
};

class YoloPairWorker {
public:
    // pair: 0 = rear (rear check), 1 = side (side check). The threads are not pinned to a CPU.
    // hw: the Intel Media SDK decoder, sw: the FFmpeg decoder (either may be null); the UI's setting picks one
    YoloPairWorker(int pair, FrameDecoder *hw, FrameDecoder *sw, DetectInferencer &engine, InputState &input,
                   ResultQueue &out);
    // camera thread: a sampled picture of this pair (never blocks for decoding)
    void push(SampleJob &&job);
    // worker thread body (never returns)
    void run();
    unsigned long dropped() const { return dropped_; }

private:
    void apply_request(bool active, Blinker side, double now);
    void process(const SampleJob &job, Blinker side);
    void sync_model();                      // 0.1.60: switch this worker's detector to the model the UI asked for
    FrameDecoder *pick_decoder();           // the decoder the UI's setting asks for, else the other one
    void account(const SampleResult &r);   // 0.1.43: timing window on stderr
    void bench_report();                    // 0.1.44: statistics of the --bench-live run, exits after both pairs

    int pair_;
    FrameDecoder *hw_;
    FrameDecoder *sw_;
    FrameDecoder *last_dec_ = nullptr;   // the decoder of the last sample (a switch resets the new one)
    FrameNumRenumber renumber_;   // the pictures this decoder sees get consecutive frame_num
    Frame frame_;   // 0.1.40: the decoded picture, reused for every sample (only the worker's thread uses it)
    DetectInferencer &engine_;
    InputState &input_;
    ResultQueue &out_;

    std::mutex m_;                                      // guards incoming_
    std::condition_variable cv_;
    std::deque<std::shared_ptr<const SampleJob>> incoming_;

    // worker thread only
    std::deque<std::shared_ptr<const SampleJob>> ring_;     // the last kRingS seconds of samples
    std::deque<std::shared_ptr<const SampleJob>> pending_;  // to work, oldest first
    unsigned long model_gen_seen_ = 0;   // 0.1.60: the model generation this worker has applied
    bool active_ = false;
    Blinker side_ = Blinker::None;
    unsigned long dropped_ = 0;

    // 0.1.43: timing window (reset every kStatEvery samples)
    unsigned long stat_n_ = 0, stat_ok_ = 0;
    unsigned long stat_gpu_n_ = 0, stat_gpu_ok_ = 0;   // 0.1.67: GPU tries and GPU pictures in the timing window
    std::map<std::string, unsigned long> stat_gpu_why_;   // 0.1.69: the GPU's no-picture reasons in the timing window
    double stat_dec_sum_ = 0.0, stat_dec_max_ = 0.0, stat_inf_sum_ = 0.0, stat_inf_max_ = 0.0;
    std::map<std::string, unsigned long> stat_why_;   // 0.1.63: no-picture reasons in the timing window
    std::vector<double> bench_dec_, bench_inf_;   // 0.1.44: every sample of the --bench-live run
};
