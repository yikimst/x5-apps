// SPDX-License-Identifier: GPL-3.0-or-later
// RTP depacketizer for H.264: RFC 3550 header, RFC 6184 payload (single NAL unit, STAP-A, FU-A).
// The camera's AVB packets are RTP packets (version 2, payload type 96). The output is Annex B
// (4-byte start codes), which AnnexBStream splits into pictures.
// 0.1.59: a FU-A NAL unit is passed on only when all its fragments arrived; a NAL unit cut by a lost packet is
// dropped, and the loss is reported (take_loss) so the picture being built is dropped too.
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
    // true once after a packet was found missing (cleared by the call)
    bool take_loss() {
        const bool v = loss_pending_;
        loss_pending_ = false;
        return v;
    }
    // FU-A NAL units dropped because a fragment was lost
    unsigned long discarded() const { return discarded_; }

private:
    void nal(const uint8_t *p, size_t len, std::vector<uint8_t> &out);
    void drop_fragments();   // the NAL unit being assembled is cut: forget its fragments

    bool have_seq_ = false;
    uint16_t last_seq_ = 0;
    bool fu_active_ = false;             // a FU-A start was seen and its end is not
    std::vector<uint8_t> fu_buf_;        // the NAL unit's bytes so far (header rebuilt, then the fragments)
    unsigned long lost_ = 0;
    bool loss_pending_ = false;
    unsigned long discarded_ = 0;
};
