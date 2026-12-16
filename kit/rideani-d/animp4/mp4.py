"""animp4 0.1.0: MP4 (ISO BMFF) reader for the video track: its sample table (where each frame is in the file, when
it plays, which frames are keyframes) and the H.264 parameter sets. Reads only the boxes it needs through a `read_at`
callable, so a file on an HTTP server (Range requests) is read without downloading the whole of it.

Python 3.10+ (the car runs 3.12). No third-party packages."""

import struct

CONTAINERS = {b'moov', b'trak', b'mdia', b'minf', b'stbl', b'edts', b'dinf'}


class Mp4Error(Exception):
    pass


def read_box_header(read_at, off, end):
    """(type, header_size, box_size) of the box at off, or None when fewer than 8 bytes are left before end"""
    if end - off < 8:
        return None
    head = read_at(off, 8)
    size, typ = struct.unpack('>I4s', head)
    hsize = 8
    if size == 1:
        size = struct.unpack('>Q', read_at(off + 8, 8))[0]
        hsize = 16
    elif size == 0:
        size = end - off
    if size < hsize or off + size > end:
        raise Mp4Error('bad box %r at %d (size %d)' % (typ, off, size))
    return typ, hsize, size


def top_level_boxes(read_at, total):
    """[(type, offset, size)] of the file's top-level boxes; mdat is not read, only its header"""
    out, off = [], 0
    while off < total:
        h = read_box_header(read_at, off, total)
        if h is None:
            break
        typ, hsize, size = h
        out.append((typ, off, size))
        off += size
    return out


def children(read_at, start, end):
    """[(type, payload_offset, payload_end)] of the boxes inside [start, end)"""
    out, off = [], start
    while off < end:
        h = read_box_header(read_at, off, end)
        if h is None:
            break
        typ, hsize, size = h
        out.append((typ, off + hsize, off + size))
        off += size
    return out


def find(read_at, start, end, path):
    """the first box of path (e.g. [b'moov', b'trak', ...]) inside [start, end): (payload_start, payload_end) or None"""
    for typ, ps, pe in children(read_at, start, end):
        if typ == path[0]:
            if len(path) == 1:
                return ps, pe
            return find(read_at, ps, pe, path[1:])
    return None


def parse_track(read_at, moov_start, moov_end, handler):
    """the first track whose handler is `handler` (b'vide' or b'soun'): timescale, its sample description and the
    sample table"""
    for typ, ts_start, ts_end in children(read_at, moov_start, moov_end):
        if typ != b'trak':
            continue
        mdia = find(read_at, ts_start, ts_end, [b'mdia'])
        if not mdia:
            continue
        hdlr = find(read_at, mdia[0], mdia[1], [b'hdlr'])
        if not hdlr or read_at(hdlr[0] + 8, 4) != handler:
            continue
        minf = find(read_at, mdia[0], mdia[1], [b'minf'])
        stbl = find(read_at, minf[0], minf[1], [b'stbl']) if minf else None
        if not stbl:
            raise Mp4Error('%r track without a sample table' % handler)
        return _track(read_at, mdia, stbl, handler)
    raise Mp4Error('no %r track' % handler)


def parse_video_track(read_at, moov_start, moov_end):
    return parse_track(read_at, moov_start, moov_end, b'vide')


def parse_audio_track(read_at, moov_start, moov_end):
    return parse_track(read_at, moov_start, moov_end, b'soun')


def _full(read_at, ps, pe):
    """(version, flags, payload start after them) of a full box"""
    vf = struct.unpack('>I', read_at(ps, 4))[0]
    return vf >> 24, vf & 0xFFFFFF, ps + 4


def _track(read_at, mdia, stbl, handler):
    mdhd = find(read_at, mdia[0], mdia[1], [b'mdhd'])
    if not mdhd:
        raise Mp4Error('no mdhd')
    v, _, p = _full(read_at, mdhd[0], mdhd[1])
    timescale = struct.unpack('>I', read_at(p + (16 if v == 1 else 8), 4))[0]
    stsd = find(read_at, stbl[0], stbl[1], [b'stsd'])
    if not stsd:
        raise Mp4Error('no stsd')
    stsd_raw = read_at(stsd[0] - 8, stsd[1] - stsd[0] + 8)   # the whole stsd box (its header is 8 bytes here)
    if stsd_raw[4:8] != b'stsd':
        raise Mp4Error('stsd header not at 8 bytes (large box size): not read')
    if handler == b'soun':
        desc = _aac_config(read_at, stsd)
    else:
        desc = _avc_config(read_at, stsd)
    stts = _table(read_at, stbl, b'stts')
    ctts = _table(read_at, stbl, b'ctts', signed=True)
    stsc = _table(read_at, stbl, b'stsc')
    sizes = _sizes(read_at, stbl)
    offsets = _chunk_offsets(read_at, stbl)
    keys = _keys(read_at, stbl, len(sizes))
    samples = _samples(stts, ctts, stsc, sizes, offsets, keys, timescale)
    total = sum(smp['dur'] for smp in samples)
    return {'timescale': timescale, 'handler': handler, 'desc': desc, 'samples': samples,
            'stsd': stsd_raw, 'duration_ticks': total, 'ctts': ctts}


def _avc_config(read_at, stsd):
    if not stsd:
        raise Mp4Error('no stsd')
    _, _, p = _full(read_at, stsd[0], stsd[1])
    entries = children(read_at, p + 4, stsd[1])   # entry_count first
    for typ, ps, pe in entries:
        if typ in (b'avc1', b'avc3'):
            # VisualSampleEntry: 78 bytes before its child boxes
            avcc = find(read_at, ps + 78, pe, [b'avcC'])
            if not avcc:
                raise Mp4Error('avc1 without avcC')
            cfg = _parse_avcc(read_at(avcc[0], avcc[1] - avcc[0]))
            # VisualSampleEntry: width and height follow 24 bytes of reserved and predefined fields
            cfg['w'], cfg['h'] = struct.unpack('>HH', read_at(ps + 24, 4))
            return cfg
    raise Mp4Error('video track is not H.264 (avc1)')


def _aac_config(read_at, stsd):
    """mp4a entry: channels, sample rate and the AudioSpecificConfig (object type, frequency index, channels) from esds"""
    if not stsd:
        raise Mp4Error('no stsd')
    _, _, p = _full(read_at, stsd[0], stsd[1])
    for typ, ps, pe in children(read_at, p + 4, stsd[1]):
        if typ == b'mp4a':
            ch = struct.unpack('>H', read_at(ps + 16, 2))[0]
            rate = struct.unpack('>I', read_at(ps + 24, 4))[0] >> 16
            esds = find(read_at, ps + 28, pe, [b'esds'])
            if not esds:
                raise Mp4Error('mp4a without esds')
            _, _, q = _full(read_at, esds[0], esds[1])
            asc = _asc(read_at(q, esds[1] - q))
            # the channels are the AudioSpecificConfig's (channelConfiguration, 4 bits after the 4-bit frequency index);
            # the sample entry's channel count is not reliable (ffmpeg writes 2 for mono)
            chcfg = ((asc[1] >> 3) & 0x0F) if len(asc) >= 2 else ch
            return {'channels': chcfg, 'rate': rate, 'asc': asc}
    raise Mp4Error('audio track is not mp4a (AAC)')


def _asc(b):
    """the AudioSpecificConfig inside an esds payload: ES (0x03) > DecoderConfig (0x04) > DecoderSpecificInfo (0x05).
    Descriptor lengths are expandable (1-4 bytes, high bit = more follows)."""
    def length(buf, p):
        n = 0
        for _ in range(4):
            c = buf[p]
            p += 1
            n = (n << 7) | (c & 0x7F)
            if not c & 0x80:
                break
        return n, p

    def walk(buf):
        p = 0
        while p < len(buf):
            tag = buf[p]
            ln, q = length(buf, p + 1)
            body = buf[q:q + ln]
            if tag == 0x03:
                got = walk(body[3:])
            elif tag == 0x04:
                got = walk(body[13:])
            elif tag == 0x05:
                return body
            else:
                got = None
            if got is not None:
                return got
            p = q + ln
        return None
    asc = walk(b)
    if not asc:
        raise Mp4Error('no AudioSpecificConfig')
    return asc


def _parse_avcc(b):
    if len(b) < 7 or b[0] != 1:
        raise Mp4Error('bad avcC')
    nal_len = (b[4] & 3) + 1
    n_sps = b[5] & 31
    p, sps = 6, []
    for _ in range(n_sps):
        ln = struct.unpack('>H', b[p:p + 2])[0]
        sps.append(b[p + 2:p + 2 + ln])
        p += 2 + ln
    n_pps = b[p]
    p += 1
    pps = []
    for _ in range(n_pps):
        ln = struct.unpack('>H', b[p:p + 2])[0]
        pps.append(b[p + 2:p + 2 + ln])
        p += 2 + ln
    return {'nal_len': nal_len, 'sps': sps, 'pps': pps}


def _table(read_at, stbl, typ, signed=False):
    box = find(read_at, stbl[0], stbl[1], [typ])
    if not box:
        return []
    _, _, p = _full(read_at, box[0], box[1])
    n = struct.unpack('>I', read_at(p, 4))[0]
    rows = []
    if typ == b'stsc':
        raw = read_at(p + 4, 12 * n)
        for i in range(n):
            rows.append(struct.unpack('>III', raw[12 * i:12 * i + 12]))
    else:
        fmt = '>ii' if signed else '>II'
        raw = read_at(p + 4, 8 * n)
        for i in range(n):
            rows.append(struct.unpack(fmt, raw[8 * i:8 * i + 8]))
    return rows


def _sizes(read_at, stbl):
    box = find(read_at, stbl[0], stbl[1], [b'stsz'])
    if not box:
        raise Mp4Error('no stsz')
    _, _, p = _full(read_at, box[0], box[1])
    fixed, count = struct.unpack('>II', read_at(p, 8))
    if fixed:
        return [fixed] * count
    raw = read_at(p + 8, 4 * count)
    return list(struct.unpack('>%dI' % count, raw))


def _chunk_offsets(read_at, stbl):
    box = find(read_at, stbl[0], stbl[1], [b'co64'])
    wide = True
    if not box:
        box = find(read_at, stbl[0], stbl[1], [b'stco'])
        wide = False
    if not box:
        raise Mp4Error('no stco/co64')
    _, _, p = _full(read_at, box[0], box[1])
    n = struct.unpack('>I', read_at(p, 4))[0]
    if wide:
        return list(struct.unpack('>%dQ' % n, read_at(p + 4, 8 * n)))
    return list(struct.unpack('>%dI' % n, read_at(p + 4, 4 * n)))


def _keys(read_at, stbl, count):
    box = find(read_at, stbl[0], stbl[1], [b'stss'])
    if not box:
        return set(range(count))   # no sync table: every sample is a sync sample
    _, _, p = _full(read_at, box[0], box[1])
    n = struct.unpack('>I', read_at(p, 4))[0]
    return set(x - 1 for x in struct.unpack('>%dI' % n, read_at(p + 4, 4 * n)))


def _samples(stts, ctts, stsc, sizes, offsets, keys, timescale):
    """the sample table: for each sample in decode order, its file offset, size, decode and presentation time (ms)
    and whether it is a keyframe"""
    out = []
    keys = set(keys)   # a set: 'i in keys' per sample was a scan of the whole list (O(n^2) on a long film)
    # the sample-to-chunk runs: chunk i (1-based) holds samples_per_chunk of the run it falls in
    s = 0
    runs = stsc
    r = 0   # runs are in chunk order: the run of chunk_no moves forward, never back (a scan per chunk was O(n^2))
    for ci, chunk_off in enumerate(offsets):
        chunk_no = ci + 1
        while r + 1 < len(runs) and chunk_no >= runs[r + 1][0]:
            r += 1
        per = runs[r][1] if runs and chunk_no >= runs[r][0] else 0
        off = chunk_off
        for _ in range(per):
            if s >= len(sizes):
                break
            out.append({'n': s, 'offset': off, 'size': sizes[s]})
            off += sizes[s]
            s += 1
    dts = 0
    ct = _expand(ctts)
    st = _expand(stts)
    for i, smp in enumerate(out):
        smp['dts_ms'] = dts * 1000 // timescale if timescale else 0
        smp['pts_ms'] = (dts + (ct[i] if i < len(ct) else 0)) * 1000 // timescale if timescale else 0
        smp['key'] = i in keys
        smp['dur'] = st[i] if i < len(st) else 0
        dts += smp['dur']
    return out


def _expand(rows):
    """[(count, value)] -> the per-sample values"""
    out = []
    for count, val in rows:
        out.extend([val] * count)
    return out


def annexb(sample_bytes, avc, key):
    """one sample's NAL units (length-prefixed in the file) as Annex B (start codes); on a keyframe the parameter sets
    come first, as an H.264 decoder that starts there needs them"""
    n = avc['nal_len']
    out = []
    if key:
        for ps in avc['sps'] + avc['pps']:
            out.append(b'\x00\x00\x00\x01' + ps)
    p = 0
    while p < len(sample_bytes):
        ln = int.from_bytes(sample_bytes[p:p + n], 'big')
        p += n
        out.append(b'\x00\x00\x00\x01' + sample_bytes[p:p + ln])
        p += ln
    return b''.join(out)


def find_moov(read_at, total):
    boxes = top_level_boxes(read_at, total)
    moov = [b for b in boxes if b[0] == b'moov']
    if not moov:
        raise Mp4Error('no moov box')
    _, off, size = moov[0]
    hsize = read_box_header(read_at, off, off + size)[1]
    return off + hsize, off + size


def open_video(read_at, total):
    """the video track of the file of total bytes, as parse_video_track; moov may be anywhere (before or after mdat)"""
    boxes = top_level_boxes(read_at, total)
    moov = [b for b in boxes if b[0] == b'moov']
    if not moov:
        raise Mp4Error('no moov box')
    _, off, size = moov[0]
    hsize = read_box_header(read_at, off, off + size)[1]
    return parse_video_track(read_at, off + hsize, off + size)
