// SPDX-License-Identifier: GPL-3.0-or-later
// RTP depacketizer for H.264: RFC 3550 header, RFC 6184 payload (single NAL unit, STAP-A, FU-A).
// The camera's AVB packets are RTP packets (version 2, payload type 96). The output is Annex B
// (4-byte start codes), which AnnexBStream splits into pictures.
#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

class RtpH264 {
public:
    // One AVB packet. Appends its NAL units to out. false if the packet is not RTP version 2.
    bool feed(const uint8_t *p, size_t n, std::vector<uint8_t> &out);
    // packets missing by sequence number so far
    unsigned long lost() const { return lost_; }
private:
    void nal(const uint8_t *p, size_t len, std::vector<uint8_t> &out);
    bool have_seq_ = false;
    uint16_t last_seq_ = 0;
    bool fu_active_ = false;   // a FU-A start was seen and its end is not
    unsigned long lost_ = 0;
};
