// SPDX-License-Identifier: GPL-3.0-or-later
#include "rtp_h264.h"

namespace {
void start_code(std::vector<uint8_t> &out) { out.insert(out.end(), {0, 0, 0, 1}); }
}  // namespace

void RtpH264::nal(const uint8_t *p, size_t len, std::vector<uint8_t> &out) {
    if (len == 0) return;
    start_code(out);
    out.insert(out.end(), p, p + len);
}

// 0.1.74: a fragmented NAL unit above this size is dropped (no picture is this big: au_stream drops above 1 MiB too)
static const size_t kMaxFuNal = 1u << 20;

void RtpH264::drop_fragments() {
    if (fu_active_) discarded_++;
    fu_active_ = false;
    fu_buf_.clear();
}

bool RtpH264::feed(const uint8_t *p, size_t n, std::vector<uint8_t> &out) {
    if (n < 12 || (p[0] >> 6) != 2) return false;
    size_t off = 12 + 4 * (size_t)(p[0] & 0x0f);          // fixed header and CSRC list
    if (p[0] & 0x10) {                                     // header extension: 16-bit id, 16-bit length in words
        if (n < off + 4) return true;
        off += 4 + 4 * (size_t)((p[off + 2] << 8) | p[off + 3]);
    }
    size_t end = n;
    if (p[0] & 0x20) {                                     // padding: the last byte counts the padding bytes
        const size_t pad = p[n - 1];
        if (pad > n) return true;
        end = n - pad;
    }

    const uint16_t seq = (uint16_t)((p[2] << 8) | p[3]);
    if (have_seq_) {
        const uint16_t gap = (uint16_t)(seq - last_seq_ - 1);
        if (gap > 0 && gap < 1000) {                       // packets missing: a NAL unit cut by them is dropped
            lost_ += gap;
            loss_pending_ = true;
            drop_fragments();
        }
    }
    have_seq_ = true;
    last_seq_ = seq;

    if (off >= end) return true;                           // no payload
    const uint8_t *q = p + off;
    const size_t len = end - off;
    const int type = q[0] & 0x1f;
    if (type >= 1 && type <= 23) {                         // single NAL unit packet
        nal(q, len, out);
    } else if (type == 24) {                               // STAP-A: 16-bit size, NAL unit, repeated
        size_t k = 1;
        while (k + 2 <= len) {
            const size_t sz = (size_t)((q[k] << 8) | q[k + 1]);
            k += 2;
            if (sz == 0 || k + sz > len) break;
            nal(q + k, sz, out);
            k += sz;
        }
    } else if (type == 28) {                               // FU-A: indicator, FU header, fragment
        if (len < 2) return true;
        const uint8_t fu = q[1];
        if (fu & 0x80) {                                   // start: a NAL unit still unfinished is dropped
            drop_fragments();
            fu_buf_.push_back((uint8_t)((q[0] & 0xe0) | (fu & 0x1f)));   // the NAL header rebuilt from both headers
            fu_active_ = true;
        } else if (!fu_active_) {
            return true;                                   // the start was lost: drop the rest of this NAL unit
        }
        if (fu_buf_.size() + (len - 2) > kMaxFuNal) {   // 0.1.74: too big to be a picture: drop it
            drop_fragments();
            return true;
        }
        fu_buf_.insert(fu_buf_.end(), q + 2, q + len);
        if (fu & 0x40) {                                   // end: the whole NAL unit is here, pass it on
            nal(fu_buf_.data(), fu_buf_.size(), out);
            fu_active_ = false;
            fu_buf_.clear();
        }
    }
    return true;
}
