// SPDX-License-Identifier: GPL-3.0-or-later
// Warning decision of the vehicle detector, run when the UI asks for it (speed above the
// threshold and a turn signal on). Mosaic layout (1280x480), found on the clips:
//   pair 10 pictures: left half = left side camera, right half = right side camera
//   pair 9 pictures:  left half = front camera,     right half = rear camera
// Two checks, either one warns (when the UI asks for detection, with a turn signal):
//  - rear picture (pair 9, right half): a vehicle whose bottom-centre lies inside the left or right
//    zone of that picture, on the side of the turn signal;
//  - side picture (pair 10, both halves inferred; the signalled side's half decides): a vehicle whose
//    bottom-centre lies in the red band of that half. 0.1.17: both halves are inferred (3 inferences).
// Each check needs need_hits pictures with a qualifying vehicle.
#pragma once

#include <vector>
#include "detector.h"
#include "inferencer.h"

struct Point {
    float x, y;   // fractions of the model input: x across, y down
};

struct DetectRule {
    // Zones in the rear picture, measured on the clip 20261205_103946 (red lines). Bottom-centre
    // of a box must be inside. The y fraction of a 640x480 half equals that of the 640x640 input.
    std::vector<Point> zone_left = {
        {0.0024f, 0.6391f}, {0.2422f, 0.5683f}, {0.4223f, 0.5723f}, {0.3994f, 0.5908f}, {0.0000f, 0.9518f}};
    std::vector<Point> zone_right = {
        {0.5849f, 0.5796f}, {0.7416f, 0.5748f}, {0.9994f, 0.6519f}, {0.9994f, 0.9992f}, {0.9494f, 0.9992f}};
    // 0.1.46: rear zone: the box must be at least min_h of the half's height (480 rows): 0.06 = 29 rows (was 0.10 = 48,
    // which dropped the smaller, farther vehicles)
    float min_h = 0.06f;
    // Side pictures (pair 10): a red band across the whole picture, measured on the screenshot
    // (picture 455 px tall, band 0.65..0.99 of its height). A vehicle counts when its bottom-centre
    // lies in the band, in the half of the signalled side (left signal: left half, right: right half).
    float band_y1 = 0.65f;
    float band_y2 = 0.99f;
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
    // side_hit: a vehicle in the band, on the signalled side's half of a pair 10 picture (the side check).
    // score: the best confidence of the hits (0 when none). Not thread-safe: one caller per instance.
    bool rear_hit(const Frame &f, Blinker side, double *score);
    bool side_hit(const Frame &f, Blinker side, double *score);
    const DetectRule &rule() const { return rule_; }
private:
    bool qualifies(const Detection &d, Blinker side) const;   // rear picture: zone
    bool in_band(const Detection &d) const;                  // side picture: band
    bool in_zone(float x, float y, const std::vector<Point> &poly) const;
    float bottom_frac(const Detection &d) const;   // bottom centre, fraction of the whole half height
    float height_rows(const Detection &d) const;   // box height in rows of the half
    Detector &det_;
    int w_;
    int h_;
    float conf_, iou_;
    DetectRule rule_;
    std::vector<float> chw_;   // the picture as CHW input, reused for every picture (no allocation per call)
};
