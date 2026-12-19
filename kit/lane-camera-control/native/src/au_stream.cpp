// SPDX-License-Identifier: GPL-3.0-or-later
#include "au_stream.h"

#include <utility>

#include "sei.h"

namespace {
const size_t kNone = (size_t)-1;
const size_t kMaxPicture = 1u << 20;   // a picture above this is dropped (up to the next AUD)
const size_t kMaxPending = 1u << 20;   // input without a usable start code is dropped
}  // namespace

void AnnexBStream::take_nal(const uint8_t *p, size_t len, std::vector<StreamPicture> &out) {
    if (len == 0) return;
    const int type = p[0] & 0x1f;
    const bool slice = type == 1 || type == 5;
    const bool first_slice = slice && len > 1 && (p[1] & 0x80);
    if (skip_) {                    // the rest of a damaged picture
        // 0.1.66: the camera's stream has no AUD, so the damaged picture ends at the next picture's start: an AUD,
        // a parameter set, a SEI (the recovery point of an intra picture) or its first slice. Waiting only for an
        // AUD dropped every NAL after a lost packet, so no picture was ever made again (status: nocam).
        const bool next_picture = type == 9 || type == 6 || type == 7 || type == 8 || first_slice;
        if (!next_picture) return;
        skip_ = false;
    }
    // a new picture starts at an AUD, or, in a stream without AUDs (the camera's RTP stream), at a parameter
    // set, a SEI or a first slice (first_mb_in_slice == 0: the first bit of the slice header is 1) once the
    // picture has a slice: the picture before it is complete
    const bool new_pic = type == 9 || (cur_.slices > 0 && (type == 6 || type == 7 || type == 8 || first_slice));
    if (!open_ || new_pic) {
        if (open_ && cur_.slices > 0) out.push_back(std::move(cur_));
        cur_ = StreamPicture();
        open_ = true;
    }
    if (cur_.annexb.size() + len + 4 > kMaxPicture) {   // too big: drop it, start again at the next AUD
        cur_ = StreamPicture();
        open_ = false;
        return;
    }
    cur_.annexb.insert(cur_.annexb.end(), {0, 0, 0, 1});
    cur_.annexb.insert(cur_.annexb.end(), p, p + len);
    if (slice) cur_.slices++;
    if (type == 6 && cur_.tag < 0) cur_.tag = sei_tag(p, len);
}

void AnnexBStream::drop_picture() {
    cur_ = StreamPicture();
    open_ = false;
    skip_ = true;
}

std::vector<StreamPicture> AnnexBStream::feed(const uint8_t *data, size_t n) {
    std::vector<StreamPicture> out;
    pending_.insert(pending_.end(), data, data + n);

    auto find_start = [this](size_t from) -> size_t {   // index of 00 00 01 at or after from
        for (size_t k = from; k + 2 < pending_.size(); ++k)
            if (pending_[k] == 0 && pending_[k + 1] == 0 && pending_[k + 2] == 1) return k;
        return kNone;
    };

    if (!synced_) {   // no start code yet: find the first one, keep only from there
        const size_t k = find_start(0);
        if (k == kNone) {
            if (pending_.size() > 2) pending_.erase(pending_.begin(), pending_.end() - 2);   // a start code may be cut
            return out;
        }
        pending_.erase(pending_.begin(), pending_.begin() + k);
        synced_ = true;
        scan_ = 3;
    }
    // pending_[0..3) is the start code of the NAL unit being collected; each NAL unit is taken once, when
    // the next start code arrives. Nothing before scan_ is searched again.
    for (;;) {
        const size_t next = find_start(scan_);
        if (next == kNone) {
            scan_ = pending_.size() > 4 ? pending_.size() - 2 : 3;   // a start code may be cut at the end
            break;
        }
        size_t end = next;          // a zero before the next start code is part of it (4-byte start code)
        while (end > 3 && pending_[end - 1] == 0) --end;
        take_nal(&pending_[3], end - 3, out);
        pending_.erase(pending_.begin(), pending_.begin() + next);   // the next NAL unit starts at 0 now
        scan_ = 3;
    }
    if (pending_.size() > kMaxPending) {   // no start code for a long time: start again at the next one
        pending_.clear();
        synced_ = false;
        scan_ = 0;
    }
    return out;
}
