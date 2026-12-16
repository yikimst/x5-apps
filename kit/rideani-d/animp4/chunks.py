"""animp4 0.2.2: an MP4 (URL or file) read into chunks in the form anidec and the car's player already read.

plan(video): the chunk plan from the MP4 header alone (moov: the sample table and its keyframes, no media data). A
chunk starts at a keyframe and ends at the first keyframe after it is at least CHUNK_MS long, so each chunk but the last
is 20 s or more. The last one is whatever is left.

get_chunk(video, src, entry, dir): one chunk's media. Its samples are fetched with HTTP Range requests (near ranges are
merged into one request), the video samples become video/NNNNNN.h264 (Annex B, SPS/PPS before each keyframe) with
video/NNNNNN.idx (MGYI records: time ms, position, size, key), and the AAC samples of the same time span become
audio/NNNNNN.m4a (a plain MP4, moov first, with the source's own stsd so the sound is not re-encoded).

build(video, src, dir, on_event): the plan written to chunks.json (done false), then each chunk fetched in order (done
true, its frames and rec_end), chunks.json complete at the end. The files match hls_chunks in rideani-d's anifetch.py,
so anidec and the daemon read them without change.

No scaling here: the source is 480p already. Python 3.10+ (the car runs 3.12). No third-party packages."""

import base64
import bisect
import json
import os
import struct
from fractions import Fraction

import mp4

CHUNK_MS = 20000
CACHE_MAX = 100 * 1024 * 1024   # 0.1.173: the chunk files on disk before the next chunk is fetched (the RAM is 250 MB)
GAP_MAX = 512 * 1024          # two byte ranges closer than this are fetched as one Range request
HDR = struct.Struct('<4sHHHHHxxI4s8x')   # MGYI: magic, version, w, h, fps num, fps den, count (offset 16), 4 bytes
REC = struct.Struct('<IQIB')             # time ms, position in the chunk's video file, size, key


class ChunkError(Exception):
    pass


def plan(video, chunk_ms=CHUNK_MS):
    """[{n, first, end, start_ms, end_ms, dur_ms}]: the video sample range (decode order, end exclusive) and the time
    span of each chunk, from the sample table only"""
    samples = video.samples
    if not samples:
        raise ChunkError('video track has no samples')
    if not samples[0]['key']:
        raise ChunkError('the first sample is not a keyframe: no chunk can start there')
    total_ms = video.track['duration_ticks'] * 1000 // video.timescale
    starts, cur = [0], 0
    for i in range(1, len(samples)):
        if samples[i]['key'] and samples[i]['dts_ms'] - samples[cur]['dts_ms'] >= chunk_ms:
            starts.append(i)
            cur = i
    out = []
    for n, first in enumerate(starts):
        end = starts[n + 1] if n + 1 < len(starts) else len(samples)
        start_ms = samples[first]['dts_ms']
        end_ms = samples[end]['dts_ms'] if end < len(samples) else total_ms
        out.append({'n': n, 'first': first, 'end': end, 'start_ms': start_ms, 'end_ms': end_ms,
                    'dur_ms': end_ms - start_ms, 'last': n + 1 == len(starts)})
    return out


def fetch(src, ranges):
    """[(offset, size)] -> [(start, bytes)]: the ranges read with as few Range requests as the gaps allow"""
    spans = sorted(set(ranges))
    blobs, i = [], 0
    while i < len(spans):
        start = spans[i][0]
        end = start + spans[i][1]
        j = i + 1
        while j < len(spans) and spans[j][0] - end <= GAP_MAX:
            end = max(end, spans[j][0] + spans[j][1])
            j += 1
        blobs.append((start, src.read_at(start, end - start)))
        i = j
    return blobs


def piece(blobs, off, size):
    for start, data in blobs:
        if start <= off and off + size <= start + len(data):
            return data[off - start:off - start + size]
    raise ChunkError('range %d+%d was not fetched' % (off, size))


def _box(t, *parts):
    body = b''.join(parts)
    return struct.pack('>I4s', 8 + len(body), t) + body


def _vbox(t, flags, *parts):
    return _box(t, struct.pack('>I', flags), *parts)


_MATRIX = struct.pack('>9I', 0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)


def _flat_moov(ts, stsd, durs, sizes, offset):
    """moov of one sound track whose samples are one run starting at offset"""
    stts, run = [], None
    for d in durs:
        if run and run[1] == d:
            run[0] += 1
        else:
            run = [1, d]
            stts.append(run)
    total = sum(durs)
    stbl = _box(b'stbl', stsd,
                _vbox(b'stts', 0, struct.pack('>I', len(stts)), *(struct.pack('>II', *r) for r in stts)),
                _vbox(b'stsc', 0, struct.pack('>I', 1), struct.pack('>III', 1, len(sizes), 1)),
                _vbox(b'stsz', 0, struct.pack('>II', 0, len(sizes)), struct.pack('>%dI' % len(sizes), *sizes)),
                _vbox(b'stco', 0, struct.pack('>II', 1, offset)))
    minf = _box(b'minf', _vbox(b'smhd', 0, b'\0' * 4),
                _box(b'dinf', _vbox(b'dref', 0, struct.pack('>I', 1), _vbox(b'url ', 1))), stbl)
    mdia = _box(b'mdia', _vbox(b'mdhd', 0, struct.pack('>IIIIHH', 0, 0, ts, total, 0x55c4, 0)),
                _vbox(b'hdlr', 0, b'\0' * 4, b'soun', b'\0' * 12, b'SoundHandler\0'), minf)
    tkhd = _vbox(b'tkhd', 3, struct.pack('>IIIII', 0, 0, 1, 0, total), b'\0' * 8,
                 struct.pack('>HHHH', 0, 0, 0x0100, 0), _MATRIX, b'\0' * 8)
    mvhd = _vbox(b'mvhd', 0, struct.pack('>IIIIIH', 0, 0, ts, total, 0x10000, 0x0100), b'\0' * 10,
                 _MATRIX, b'\0' * 24, struct.pack('>I', 2))
    return _box(b'moov', mvhd, _box(b'trak', tkhd, mdia))


def write_m4a(dst, ts, stsd, durs, data_parts):
    """a plain MP4 (ftyp, moov, mdat) holding the samples in data_parts, in order; moov first, so it plays from the
    start. The stsd is the source track's own sample description."""
    sizes = [len(p) for p in data_parts]
    ftyp = _box(b'ftyp', b'M4A ', struct.pack('>I', 0x200), b'M4A isomiso2')
    head = len(ftyp) + len(_flat_moov(ts, stsd, durs, sizes, 0)) + 8
    moov = _flat_moov(ts, stsd, durs, sizes, head)
    tmp = dst + '.part'
    with open(tmp, 'wb') as g:
        g.write(ftyp + moov + struct.pack('>I4s', 8 + sum(sizes), b'mdat'))
        for p in data_parts:
            g.write(p)
    os.replace(tmp, dst)


def _read_table(d):
    try:
        with open(os.path.join(d, 'chunks.json')) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def write_table(d, chunks, complete):
    """chunks.json, atomically: the saved index keys stay; "complete" and "chunks" are set"""
    p = os.path.join(d, 'chunks.json')
    out = _read_table(d)
    out['complete'], out['chunks'] = complete, chunks
    os.makedirs(d, exist_ok=True)
    with open(p + '.part', 'w') as f:
        json.dump(_enc(out), f)
    os.replace(p + '.part', p)


def _enc(o):
    if isinstance(o, bytes):
        return {'__b': base64.b64encode(o).decode('ascii')}
    if isinstance(o, dict):
        return {k: _enc(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_enc(v) for v in o]
    return o


def _dec(o):
    if isinstance(o, dict):
        if set(o) == {'__b'}:
            return base64.b64decode(o['__b'])
        return {k: _dec(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_dec(v) for v in o]
    return o


PIECE = 256 * 1024
FETCH_PARALLEL = 4   # 0.1.176: pieces asked at once (the answers are joined in order)   # 0.1.171: a span is read in pieces of this size (each one a range; progress after each)


def _fetch_span(src, offs, sizes, on_piece=None):
    """the bytes from the first sample to the end of the last one (the samples of a track are not back to back: the other
    track's samples sit between them), read in PIECE-sized ranges, FETCH_PARALLEL at a time (0.1.176: the source's
    read_many when it has one). on_piece(got): the bytes so far, after each piece.
    Returns (start, bytes)."""
    if not offs:
        raise ChunkError('empty chunk')
    start = min(offs)
    end = max(o + z for o, z in zip(offs, sizes))
    pieces, pos = [], start
    while pos < end:
        k = min(PIECE, end - pos)
        pieces.append((pos, k))
        pos += k
    parts = []
    for i in range(0, len(pieces), FETCH_PARALLEL):
        batch = pieces[i:i + FETCH_PARALLEL]
        many = getattr(src, 'read_many', None)
        got = many(batch) if many else [src.read_at(o, k) for o, k in batch]
        for (o, k), data in zip(batch, got):
            parts.append(data)
            if on_piece:
                on_piece(o + k - start)
    return start, b''.join(parts)


def _runs(runs):
    """[(count, value)] -> (first sample index of each run, value of each run)"""
    starts, vals, pos = [], [], 0
    for cnt, val in runs:
        starts.append(pos)
        vals.append(val)
        pos += cnt
    return starts, vals


def _ct_at(starts, vals, i):
    """the composition offset (ticks) of sample i; 0 past the table"""
    k = bisect.bisect_right(starts, i) - 1
    return vals[k] if k >= 0 else 0


def make_index(video):
    """the chunk index of a parsed MP4 (the only place the sample table is read): per chunk its frame range, its time
    span, its video byte range and the frame sizes inside it, and its sound's byte range, sizes and durations.
    Frame times come from the constant frame duration; the key flag comes from the NAL units (get_chunk_ix)."""
    samples = video.samples
    durs = {s['dur'] for s in samples}
    if len(durs) != 1:
        raise ChunkError('frame durations are not constant')
    dur, ts = durs.pop(), video.timescale
    ctts = [[int(c), int(v)] for c, v in video.track.get('ctts', [])]   # composition offsets: a few runs
    starts, vals = _runs(ctts)
    for i, s in enumerate(samples):
        if s['pts_ms'] != (i * dur + _ct_at(starts, vals, i)) * 1000 // ts:
            raise ChunkError('a presentation time does not follow the stored runs')
    fn, fd = Fraction(len(samples) * ts, video.track['duration_ticks'] or 1).limit_denominator(1000).as_integer_ratio()
    chunks = []
    for e in plan(video):
        vs = samples[e['first']:e['end']]
        c = {'n': e['n'], 'first': e['first'], 'end': e['end'], 'start_ms': e['start_ms'], 'end_ms': e['end_ms'],
             'dur_ms': e['dur_ms'], 'last': e['last'], 'voff': [s['offset'] for s in vs], 'vsz': [s['size'] for s in vs],
             'video': 'video/%06d.h264' % e['n'], 'index': 'video/%06d.idx' % e['n'],
             'audio': None, 'file': None, 'frames': 0, 'rec_end': 0, 'done': False}
        if video.audio is not None:
            stop = float('inf') if e['last'] else e['end_ms']
            au = [s for s in video.audio['samples'] if e['start_ms'] <= s['dts_ms'] < stop]
            adurs = [s['dur'] for s in au]
            c.update({'audio': 'audio/%06d.m4a' % e['n'], 'file': '%06d.m4a' % e['n'],
                      'aoff': [s['offset'] for s in au], 'asz': [s['size'] for s in au],
                      'adur': adurs[0] if len(set(adurs)) == 1 else adurs})
        chunks.append(c)
    ix = {'timescale': ts, 'dur_ticks': dur, 'ctts': ctts, 'fps': [fn, fd], 'avc': video.avc, 'chunks': chunks, 'audio': None}
    if video.audio is not None:
        ix['audio'] = {'timescale': video.audio['timescale'], 'stsd': video.audio['stsd']}
    return ix


def save_index(d, ix):
    """chunks.json: the index (ix['total'] is the source file's size) with every chunk's done state"""
    os.makedirs(d, exist_ok=True)
    out = dict(ix, complete=all(c['done'] for c in ix['chunks']))
    p = os.path.join(d, 'chunks.json')
    with open(p + '.part', 'w') as f:
        json.dump(_enc(out), f)
    os.replace(p + '.part', p)


def load_index(d, total):
    """the index saved by save_index, if it is for a file of this size; else None"""
    t = _read_table(d)
    if t.get('total') != total or 'chunks' not in t or 'avc' not in t:
        return None
    return _dec(t)


def _has_idr(frame, nal_len):
    """an IDR picture (NAL type 5) is in this access unit: a key frame"""
    p = 0
    while p + nal_len <= len(frame):
        ln = int.from_bytes(frame[p:p + nal_len], 'big')
        if p + nal_len < len(frame) and frame[p + nal_len] & 0x1f == 5:
            return True
        p += nal_len + ln
    return False


def get_chunk_ix(ix, src, e, d, prog=None):
    """one chunk from the index: its video byte range (one Range request), cut into frames by the stored sizes, and
    its sound byte range cut by the stored sizes. Writes the same files as get_chunk. Returns the frame count.
    prog(frac), when given: 0 as the fetch starts, the video share of the bytes once the picture is in, 1 at the end."""
    name = '%06d' % e['n']
    avc = ix['avc']
    vb = max(o + z for o, z in zip(e['voff'], e['vsz'])) - min(e['voff'])
    ab = (max(o + z for o, z in zip(e['aoff'], e['asz'])) - min(e['aoff'])) if e.get('aoff') else 0
    total = max(1, vb + ab)
    if prog: prog(0.0)
    base, data = _fetch_span(src, e['voff'], e['vsz'], on_piece=(lambda got: prog(got / total)) if prog else None)
    h264, recs, pos = [], [], 0
    starts, vals = _runs(ix['ctts'])
    for k, (o, sz) in enumerate(zip(e['voff'], e['vsz'])):
        fb = data[o - base:o - base + sz]
        key = _has_idr(fb, avc['nal_len'])
        out = mp4.annexb(fb, avc, key)
        g = e['first'] + k
        pts = (g * ix['dur_ticks'] + _ct_at(starts, vals, g)) * 1000 // ix['timescale']
        recs.append(REC.pack(pts, pos, len(out), 1 if key else 0))
        h264.append(out)
        pos += len(out)
    vpath = os.path.join(d, 'video', name + '.h264')
    with open(vpath + '.part', 'wb') as f:
        f.write(b''.join(h264))
    os.replace(vpath + '.part', vpath)
    fn, fd = ix['fps']
    ipath = os.path.join(d, 'video', name + '.idx')
    with open(ipath + '.part', 'wb') as f:
        f.write(HDR.pack(b'MGYI', 1, avc['w'], avc['h'], fn, fd, len(recs), bytes(4)))
        f.write(b''.join(recs))
    os.replace(ipath + '.part', ipath)
    if prog: prog(vb / total)

    if e.get('aoff') is not None:
        abase, adata = _fetch_span(src, e['aoff'], e['asz'], on_piece=(lambda got: prog((vb + got) / total)) if prog else None)
        parts = [adata[o - abase:o - abase + sz] for o, sz in zip(e['aoff'], e['asz'])]
        durs = e['adur'] if isinstance(e['adur'], list) else [e['adur']] * len(e['asz'])
        write_m4a(os.path.join(d, 'audio', name + '.m4a'), ix['audio']['timescale'], ix['audio']['stsd'], durs, parts)
    if prog: prog(1.0)
    return len(e['vsz'])


def _prog(on_event, n):
    """the progress of chunk n's fetch for on_event: {'ev': 'progress', 'n', 'frac'} (None when nobody listens)"""
    if not on_event:
        return None
    return lambda frac: on_event({'ev': 'progress', 'n': n, 'frac': frac})


def build(ix, src, d, on_event=None):
    """the whole MP4 into chunk files under d from the index: each chunk fetched in order (done true), chunks.json
    complete at the end. Chunks already done (a play before) are not fetched again. Returns the chunk list."""
    os.makedirs(os.path.join(d, 'video'), exist_ok=True)
    os.makedirs(os.path.join(d, 'audio'), exist_ok=True)
    chunks = ix['chunks']
    write_table(d, chunks, False)
    if on_event:
        on_event({'ev': 'plan', 'chunks': [dict(c) for c in chunks]})
    frames = 0
    for c in chunks:
        if not c['done']:
            n = get_chunk_ix(ix, src, c, d, prog=_prog(on_event, c['n']))
            c.update({'frames': n, 'done': True})
        frames += c['frames']
        c['rec_end'] = frames
        write_table(d, chunks, False)
        if on_event:
            on_event({'ev': 'chunk', 'n': c['n'], 'start_ms': c['start_ms'], 'dur_ms': c['dur_ms'],
                      'frames': c['frames'], 'rec_end': c['rec_end']})
    write_table(d, chunks, True)
    return chunks


def _dir_bytes(d):
    """0.1.173: the bytes of the chunk files (video/ and audio/) now on disk"""
    total = 0
    for sub in ('video', 'audio'):
        for root, _, names in os.walk(os.path.join(d, sub)):
            for nm in names:
                try: total += os.path.getsize(os.path.join(root, nm))
                except OSError: pass
    return total


def _chunk_files(d, n):
    name = '%06d' % n
    return [os.path.join(d, 'video', name + '.h264'), os.path.join(d, 'video', name + '.idx'),
            os.path.join(d, 'audio', name + '.m4a')]


def _chunk_size(d, n):
    """0.1.173: the bytes of one chunk's files now on disk"""
    t = 0
    for f in _chunk_files(d, n):
        try: t += os.path.getsize(f)
        except OSError: pass
    return t


def _span_need(e):
    """0.1.173: the bytes a chunk will take on disk, from its index (its video and sound byte ranges), with a margin for
    the sample headers and the picture index"""
    vb = max(o + z for o, z in zip(e['voff'], e['vsz'])) - min(e['voff'])
    ab = (max(o + z for o, z in zip(e['aoff'], e['asz'])) - min(e['aoff'])) if e.get('aoff') else 0
    return int((vb + ab) * 1.05) + 65536


def _room(spans, chunks, d, window, on_event=None, need=0, save=None):
    """0.1.173: the chunk files on disk, with the next chunk (need bytes), stay within CACHE_MAX (100 MB). While they would
    not, a done chunk goes: the oldest one outside the playback window first; when every done chunk is inside it, the one
    farthest from the play position, never the one playing. Its files are removed and it is not done any more; its frames
    stay known, so the picture count after it is the same when it is fetched again. save(d, chunks, False) writes the table
    (chunks.json's writer by default)."""
    save = save or write_table
    total = _dir_bytes(d)
    while total + need > CACHE_MAX:
        play = window.play
        lo, hi = play - window.behind, play + window.ahead
        done = [e for e in spans if chunks[e['n']]['done']]
        far = [e for e in done if not (e['end_ms'] > lo and e['start_ms'] <= hi)]
        if far:
            e = min(far, key=lambda x: x['start_ms'])
        else:
            near = [e for e in done if not (e['start_ms'] <= play < e['end_ms'])]
            if not near:
                break
            e = max(near, key=lambda x: abs((x['start_ms'] + x['end_ms']) / 2.0 - play))
        n = e['n']
        for f in _chunk_files(d, n):
            try: os.remove(f)
            except OSError: pass
        total = _dir_bytes(d)
        chunks[n].update({'done': False, 'known': True})
        save(d, chunks, False)
        if on_event:
            on_event({'ev': 'evict', 'n': n})


def _recount(chunks):
    """rec_end: the picture records up to each chunk's end, counted from the first chunk; only where every chunk before
    it is done (a window can fetch out of order). Returns the frames counted so far."""
    run = 0
    for e in chunks:
        if not e['done'] and not e.get('known'):
            break
        run += e['frames']
        e['rec_end'] = run
    return run


def _index_at(spans, ms):
    """the chunk that holds time ms (the last one that starts at or before it)"""
    n = 0
    for e in spans:
        if e['start_ms'] <= ms:
            n = e['n']
    return n


def _pick(spans, chunks, play, ahead, behind):
    """the first chunk not done that overlaps the window [play - behind, play + ahead], or None"""
    for e in spans:
        c = chunks[e['n']]
        if c['done']:
            continue
        if e['end_ms'] > play - behind and e['start_ms'] <= play + ahead:
            return e['n']
    return None


def build_stream(ix, src, d, window, on_event=None, poll_s=0.5):
    """build, but only the chunks the playback needs: window is anifetch's Window (play, fetched, ahead, behind, jump,
    gone, cv). A chunk is fetched when it overlaps [play - behind, play + ahead]; a seek (window.take_jump) fetches the chunk
    holding that time at once, even beyond the window. Waits on window.cv while nothing is needed. Ends when every
    chunk is done or stdin is gone. Returns the chunk list (complete only when every chunk is done)."""
    os.makedirs(os.path.join(d, 'video'), exist_ok=True)
    os.makedirs(os.path.join(d, 'audio'), exist_ok=True)
    chunks = ix['chunks']
    spans = chunks
    write_table(d, chunks, False)
    if on_event:
        on_event({'ev': 'plan', 'chunks': [dict(c) for c in chunks]})
    want = None
    while not all(c['done'] for c in chunks):
        j = window.take_jump()
        if j is not None:
            want = _index_at(spans, j)
        n = want if want is not None and not chunks[want]['done'] else None
        want = None
        if n is None:
            n = _pick(spans, chunks, window.play, window.ahead, window.behind)
        if n is None:
            if window.gone:
                break
            with window.cv:
                if window.jump is None and not window.gone:
                    window.cv.wait(poll_s)
            continue
        e, c = spans[n], chunks[n]
        _room(spans, chunks, d, window, on_event, need=_span_need(e))   # 0.1.173: room for this chunk first
        frames = get_chunk_ix(ix, src, e, d, prog=_prog(on_event, c['n']))
        c.update({'frames': frames, 'done': True})
        frames_total = _recount(chunks)
        window.fetched = max([x['end_ms'] for x in spans if chunks[x['n']]['done']] or [0])
        write_table(d, chunks, False)
        if on_event:
            on_event({'ev': 'chunk', 'n': c['n'], 'start_ms': c['start_ms'], 'dur_ms': c['dur_ms'],
                      'frames': c['frames'], 'rec_end': frames_total})
    write_table(d, chunks, all(c['done'] for c in chunks))
    return chunks
