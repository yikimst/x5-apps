// SPDX-License-Identifier: GPL-3.0-or-later
#include "ts_demux.h"

#include <cstring>

namespace {

struct TsPacket { uint16_t pid; bool pusi; const uint8_t *pay; size_t len; };

std::vector<TsPacket> ts_packets(const std::vector<uint8_t> &d) {
    std::vector<TsPacket> out;
    for (size_t i = 0; i + 188 <= d.size(); i += 188) {
        const uint8_t *p = &d[i];
        if (p[0] != 0x47) continue;
        uint16_t pid = (uint16_t)(((p[1] & 0x1f) << 8) | p[2]);
        bool pusi = (p[1] & 0x40) != 0;
        int afc = (p[3] >> 4) & 3;
        if (!(afc & 1)) continue;
        size_t off = 4;
        if (afc & 2) off += 1 + p[4];
        if (off >= 188) continue;
        out.push_back({pid, pusi, p + off, 188 - off});
    }
    return out;
}

// The video PID: PAT -> PMT -> stream_type 0x1b (H.264).
int video_pid(const std::vector<TsPacket> &pk) {
    std::vector<int> pmt;
    for (const auto &t : pk) {
        if (t.pid != 0 || !t.pusi) continue;
        const uint8_t *s = t.pay + 1 + t.pay[0];
        int len = ((s[1] & 0x0f) << 8) | s[2];
        for (int k = 8; k + 4 <= 3 + len - 4; k += 4) {
            int prog = (s[k] << 8) | s[k + 1];
            if (prog) pmt.push_back(((s[k + 2] & 0x1f) << 8) | s[k + 3]);
        }
        break;
    }
    for (const auto &t : pk) {
        bool is_pmt = false;
        for (int p : pmt) if (t.pid == p) is_pmt = true;
        if (!is_pmt || !t.pusi) continue;
        const uint8_t *s = t.pay + 1 + t.pay[0];
        int len = ((s[1] & 0x0f) << 8) | s[2];
        int pil = ((s[10] & 0x0f) << 8) | s[11];
        int k = 12 + pil, end = 3 + len - 4;
        while (k + 5 <= end) {
            int st = s[k];
            int es = ((s[k + 1] & 0x1f) << 8) | s[k + 2];
            int il = ((s[k + 3] & 0x0f) << 8) | s[k + 4];
            if (st == 0x1b) return es;
            k += 5 + il;
        }
    }
    return -1;
}

// Elementary stream of the video PID; the PES header of each packet that starts one is removed.
std::vector<uint8_t> video_es(const std::vector<TsPacket> &pk, int vpid) {
    std::vector<uint8_t> es;
    for (const auto &t : pk) {
        if (t.pid != vpid) continue;
        size_t off = 0;
        if (t.pusi) {
            if (t.len < 9 || t.pay[0] != 0 || t.pay[1] != 0 || t.pay[2] != 1) continue;
            off = 9 + t.pay[8];
            if (off > t.len) continue;
        }
        es.insert(es.end(), t.pay + off, t.pay + t.len);
    }
    return es;
}

struct Nal { size_t begin, end; };   // [begin, end) without the start code

std::vector<Nal> split_nals(const std::vector<uint8_t> &es) {
    std::vector<size_t> starts;
    for (size_t i = 0; i + 3 <= es.size();) {
        if (es[i] == 0 && es[i + 1] == 0 && es[i + 2] == 1) { starts.push_back(i + 3); i += 3; }
        else i++;
    }
    std::vector<Nal> out;
    for (size_t k = 0; k < starts.size(); ++k) {
        size_t b = starts[k];
        size_t e = k + 1 < starts.size() ? starts[k + 1] - 3 : es.size();
        while (e > b && es[e - 1] == 0) --e;
        if (e > b) out.push_back({b, e});
    }
    return out;
}

// The tag: "01 33 32 XX" in the user data of a SEI user_data_unregistered message (16-byte UUID first).
int sei_tag(const uint8_t *n, size_t len) {
    size_t i = 1;
    while (i < len) {
        int ptype = 0, psize = 0;
        while (i < len && n[i] == 0xff) { ptype += 255; i++; }
        if (i >= len) break;
        ptype += n[i++];
        while (i < len && n[i] == 0xff) { psize += 255; i++; }
        if (i >= len) break;
        psize += n[i++];
        if (i + (size_t)psize > len) break;
        if (ptype == 5 && psize > 16) {
            const uint8_t *u = n + i + 16;
            size_t ul = (size_t)psize - 16;
            for (size_t j = 0; j + 3 < ul; ++j)
                if (u[j] == 0x01 && u[j + 1] == 0x33 && u[j + 2] == 0x32) return u[j + 3];
        }
        i += psize;
    }
    return -1;
}

struct Pic {
    size_t index = 0;
    int tag = -1;
    bool idr = false, sps = false, pps = false;
    int slices = 0;
    std::vector<uint8_t> annexb;
};

// One picture = the NAL units from one AUD (type 9) up to the next one.
std::vector<Pic> pictures(const std::vector<uint8_t> &es, const std::vector<Nal> &nals) {
    std::vector<Pic> pics;
    Pic cur;
    bool open = false;
    for (const Nal &n : nals) {
        const uint8_t *p = &es[n.begin];
        size_t len = n.end - n.begin;
        int type = p[0] & 0x1f;
        if (type == 9 || !open) {
            if (open && cur.slices > 0) pics.push_back(cur);
            cur = Pic();
            cur.index = pics.size();
            open = true;
        }
        cur.annexb.insert(cur.annexb.end(), {0, 0, 0, 1});
        cur.annexb.insert(cur.annexb.end(), p, p + len);
        if (type == 1 || type == 5) { cur.slices++; if (type == 5) cur.idr = true; }
        if (type == 7) cur.sps = true;
        if (type == 8) cur.pps = true;
        if (type == 6 && cur.tag < 0) cur.tag = sei_tag(p, len);
    }
    if (open && cur.slices > 0) pics.push_back(cur);
    return pics;
}

}  // namespace

std::vector<DemuxPicture> demux_pictures(const std::vector<uint8_t> &d) {
    std::vector<DemuxPicture> out;
    std::vector<TsPacket> pk = ts_packets(d);
    int vpid = video_pid(pk);
    if (vpid < 0) return out;
    std::vector<uint8_t> es = video_es(pk, vpid);
    std::vector<Nal> nals = split_nals(es);
    for (const Pic &p : pictures(es, nals)) {
        DemuxPicture q;
        q.index = p.index;
        q.tag = p.tag;
        q.idr = p.idr;
        q.slices = p.slices;
        q.annexb = p.annexb;
        out.push_back(std::move(q));
    }
    return out;
}
