// SPDX-License-Identifier: GPL-3.0-or-later
#include "au_stream.h"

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
    // a new picture starts at an AUD, or, in a stream without AUDs (the camera's RTP stream), at a parameter
    // set, a SEI or a first slice (first_mb_in_slice == 0: the first bit of the slice header is 1) once the
    // picture has a slice: the picture before it is complete
    const bool first_slice = slice && len > 1 && (p[1] & 0x80);
    const bool new_pic = type == 9 || (cur_.slices > 0 && (type == 6 || type == 7 || type == 8 || first_slice));
    if (!open_ || new_pic) {
        if (open_ && cur_.slices > 0) out.push_back(cur_);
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

std::vector<StreamPicture> AnnexBStream::feed(const uint8_t *data, size_t n) {
    std::vector<StreamPicture> out;
    pending_.insert(pending_.end(), data, data + n);

    auto find_start = [this](size_t from) -> size_t {   // index of 00 00 01
        for (size_t k = from; k + 2 < pending_.size(); ++k)
            if (pending_[k] == 0 && pending_[k + 1] == 0 && pending_[k + 2] == 1) return k;
        return kNone;
    };

    size_t sc = find_start(0);
    if (sc == kNone) {   // no start code yet: keep the last two bytes (a start code may be split)
        if (pending_.size() > 2) pending_.erase(pending_.begin(), pending_.end() - 2);
        return out;
    }
    if (sc > 0) pending_.erase(pending_.begin(), pending_.begin() + sc);
    sc = 0;
    for (;;) {
        const size_t next = find_start(sc + 3);
        if (next == kNone) break;   // the NAL unit from sc on is not finished yet
        size_t end = next;          // a zero before the next start code is part of it (4-byte start code)
        while (end > sc + 3 && pending_[end - 1] == 0) --end;
        take_nal(&pending_[sc + 3], end - (sc + 3), out);
        sc = next;
    }
    pending_.erase(pending_.begin(), pending_.begin() + sc);
    if (pending_.size() > kMaxPending) pending_.clear();
    return out;
}
