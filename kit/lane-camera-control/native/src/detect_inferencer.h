// SPDX-License-Identifier: GPL-3.0-or-later
// Warning decision of the vehicle detector, run when the UI asks for it (speed above the
// threshold and a turn signal on). Mosaic layout (1280x480), found on the clips:
//   pair 10 pictures: left half = left side camera, right half = right side camera
//   pair 9 pictures:  left half = front camera,     right half = rear camera
// Two checks, either one warns (when the UI asks for detection, with a turn signal):
//  - rear picture (pair 9, right half): a vehicle whose box touches the left or right zone of that picture,
//    on the side of the turn signal;
//  - side picture (pair 10, both halves inferred; the signalled side's half decides): a vehicle whose
//    box touches the side zone of that half. 0.1.17: both halves are inferred (3 inferences).
// 0.1.65: a box counts when it shares any area with the zone (box and zone polygon intersect), not only its
// bottom-centre. Any overlap, even a sliver, is a hit.
// Each check needs need_hits pictures with a qualifying vehicle.
#pragma once

#include <vector>
#include "detector.h"
#include "inferencer.h"

struct Point {
    float x, y;   // fractions of the model input: x across, y down
};

struct DetectRule {
    // Zones in the rear picture (fractions of the rear half). The right zone is the hand-drawn one from clip
    // 20261205_103946, extended to the frame edges; the left zone is its mirror. Bottom-centre
    // of a box must overlap it (0.1.65: any shared area, the whole box is tested). The y fraction of a 640x480 half equals that of the 640x640 input.
    // 0.1.131: redrawn on the image of the rear picture (pixels of the 1280x960 view, divided by 1280 x 960):
    // right = the box drawn by hand (838,553) (890,553) (1280,685) (1280,795); left = its mirror (x -> 1 - x).
    std::vector<Point> zone_left = {
        {0.3453f, 0.5760f}, {0.3047f, 0.5760f}, {0.0000f, 0.7135f}, {0.0000f, 0.8281f}};
    std::vector<Point> zone_right = {
        {0.6547f, 0.5760f}, {0.6953f, 0.5760f}, {1.0000f, 0.7135f}, {1.0000f, 0.8281f}};
    // 0.1.46: rear zone: the box must be at least min_h of the half's height (480 rows): 0.06 = 29 rows (was 0.10 = 48,
    // which dropped the smaller, farther vehicles)
    float min_h = 0.06f;
    // Side pictures (pair 10): side zones in each half (fractions of the half). A vehicle counts when its
    // box overlaps the zone of the signalled side's half (left signal: left half, right: right half). 0.1.65.
    // 0.1.49: the right zone is the hand-drawn one from clip 20261205_103946; the left zone is its mirror.
    // 0.1.96: redrawn on the side picture (the 1920x720 view, each half 960x720): right = the blue box drawn by hand,
    // as fractions of the half (x/960, y/720); left = its mirror (x -> 1 - x).
    std::vector<Point> side_zone_left = {
        {0.5625f, 0.7639f}, {0.0052f, 0.5833f}, {0.0000f, 0.5833f}, {0.0000f, 0.9972f}, {0.5625f, 0.9972f}};
    std::vector<Point> side_zone_right = {
        {0.4375f, 0.7639f}, {0.9948f, 0.5833f}, {1.0000f, 0.5833f}, {1.0000f, 0.9972f}, {0.4375f, 0.9972f}};
    // 0.1.35: the model input may be a region of the half (ROI) and not square. input_h = 0: square (the width of
    // DetectInferencer). roi_r0..roi_r1: rows of the half that the input covers (0..480 = the whole half). The zones
    // and the band above are fractions of the whole half, so the detections are mapped back to the half first.
    int input_h = 0;
    int roi_r0 = 0;
    int roi_r1 = 480;
    size_t need_hits = 1;      // rear pictures (of the ones given) with a qualifying vehicle; 0 counts as 1
                               // (0.1.16: one picture per pair, so one hit is enough; was 2 with two pictures)
    int rear_tag = 9;          // pair tag of the rear/front pictures
    int side_tag = 10;         // pair tag of the left/right pictures
    int rear_half = 1;         // mosaic half of the rear camera (right); -1 = not mapped, never warns
};

class DetectInferencer : public Inferencer {
public:
    DetectInferencer(Detector &det, int size, float conf, float iou, const DetectRule &rule);
    size_t frames_needed() const override { return 0; }   // all selected pictures: one picture is not enough
    Verdict infer(const std::vector<Frame> &frames, Blinker side) override;
    // 0.1.36: one picture at a time, for the sidecar's per-pair workers (each worker owns its engine and detector).
    // rear_hit: a vehicle in the zone of the signalled side, on the rear half of a pair 9 picture (the rear check).
    // side_hit: a vehicle in the side zone, on the signalled side's half of a pair 10 picture (the side check).
    // score: the best confidence of the hits (0 when none). Not thread-safe: one caller per instance.
    bool rear_hit(const Frame &f, Blinker side, double *score);
    bool side_hit(const Frame &f, Blinker side, double *score);
    const DetectRule &rule() const { return rule_; }
    Detector &detector() { return det_; }   // 0.1.60: the worker switches the model of its detector
private:
    bool qualifies(const Detection &d, Blinker side) const;   // rear picture: zone
    bool in_band(const Detection &d, int half) const;        // side picture: side zone of that half (0 left, 1 right)
    float height_rows(const Detection &d) const;   // box height in rows of the half
    Detector &det_;
    int w_;
    int h_;
    float conf_, iou_;
    DetectRule rule_;
    std::vector<float> chw_;   // the picture as CHW input, reused for every picture (no allocation per call)
};
