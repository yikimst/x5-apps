// SPDX-License-Identifier: GPL-3.0-or-later
// A live H.264 byte stream (Annex B, as the camera's AVB packets carry it) split into pictures
// (access units) at the access unit delimiters. A picture is returned when the next AUD arrives.
#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

struct StreamPicture {
    int tag = -1;                   // pair tag from the SEI (9 or 10 for the recorder's pairs), -1 if none
    int slices = 0;                 // slice NAL units in the picture
    std::vector<uint8_t> annexb;    // the picture's NAL units, Annex B
};

class AnnexBStream {
public:
    // Adds bytes of the stream (any split, a start code may come in two pieces); returns the finished pictures.
    std::vector<StreamPicture> feed(const uint8_t *data, size_t n);
    // 0.1.59: the picture being built is damaged (a packet was lost): it is dropped, and its remaining NAL units
    // are skipped up to the next access unit delimiter
    void drop_picture();
private:
    void take_nal(const uint8_t *p, size_t len, std::vector<StreamPicture> &out);
    std::vector<uint8_t> pending_;  // bytes from the unfinished NAL unit's start code on (none before the first)
    bool synced_ = false;           // pending_ starts with a start code
    size_t scan_ = 0;               // where the next search for a start code resumes (nothing before it is searched again)
    StreamPicture cur_;
    bool open_ = false;
    bool skip_ = false;             // NAL units are skipped until the next picture starts (after drop_picture, 0.1.66)
};
