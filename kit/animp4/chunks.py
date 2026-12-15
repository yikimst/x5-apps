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

import json
import os
import struct
from fractions import Fraction

import mp4

CHUNK_MS = 20000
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


def _fps(video):
    n = len(video.samples)
    f = Fraction(n * video.timescale, video.track['duration_ticks'] or 1).limit_denominator(1000)
    return f.numerator, f.denominator


def get_chunk(video, src, entry, d):
    """one planned chunk: its Range reads, then video/NNNNNN.h264 + .idx and audio/NNNNNN.m4a under d. Returns the
    number of video frames written. Each file is written under a .part name and renamed when whole."""
    name = '%06d' % entry['n']
    vs = video.samples[entry['first']:entry['end']]
    au = []
    if video.audio is not None:
        # the last chunk takes the sound to its end: the sound can run past the picture's end by a frame or so
        stop = float('inf') if entry['last'] else entry['end_ms']
        au = [s for s in video.audio['samples'] if entry['start_ms'] <= s['dts_ms'] < stop]
    blobs = fetch(src, [(s['offset'], s['size']) for s in vs] + [(s['offset'], s['size']) for s in au])

    h264, recs, pos = [], [], 0
    for s in vs:
        out = mp4.annexb(piece(blobs, s['offset'], s['size']), video.avc, s['key'])
        recs.append(REC.pack(s['pts_ms'], pos, len(out), 1 if s['key'] else 0))
        h264.append(out)
        pos += len(out)
    vpath = os.path.join(d, 'video', name + '.h264')
    with open(vpath + '.part', 'wb') as f:
        f.write(b''.join(h264))
    os.replace(vpath + '.part', vpath)
    fn, fd = _fps(video)
    ipath = os.path.join(d, 'video', name + '.idx')
    with open(ipath + '.part', 'wb') as f:
        f.write(HDR.pack(b'MGYI', 1, video.avc['w'], video.avc['h'], fn, fd, len(recs), bytes(4)))
        f.write(b''.join(recs))
    os.replace(ipath + '.part', ipath)

    if au:
        parts = [piece(blobs, s['offset'], s['size']) for s in au]
        write_m4a(os.path.join(d, 'audio', name + '.m4a'), video.audio['timescale'], video.audio['stsd'],
                  [s['dur'] for s in au], parts)
    return len(vs)


def _entry(e, video):
    has_audio = video.audio is not None
    return {'n': e['n'], 'video': 'video/%06d.h264' % e['n'], 'index': 'video/%06d.idx' % e['n'],
            'audio': 'audio/%06d.m4a' % e['n'] if has_audio else None,
            'file': '%06d.m4a' % e['n'] if has_audio else None,
            'start_ms': e['start_ms'], 'end_ms': e['end_ms'], 'dur_ms': e['dur_ms'],
            'frames': 0, 'rec_end': 0, 'done': False}


def write_table(d, chunks, complete):
    """chunks.json, atomically: {"complete", "chunks": [...]}"""
    p = os.path.join(d, 'chunks.json')
    with open(p + '.part', 'w') as f:
        json.dump({'complete': complete, 'chunks': chunks}, f)
    os.replace(p + '.part', p)


def build(video, src, d, on_event=None):
    """the whole MP4 into chunk files under d. on_event(dict) for each step: plan, then chunk (as each is fetched).
    Returns the chunk list."""
    os.makedirs(os.path.join(d, 'video'), exist_ok=True)
    os.makedirs(os.path.join(d, 'audio'), exist_ok=True)
    spans = plan(video)
    chunks = [_entry(e, video) for e in spans]
    write_table(d, chunks, False)
    if on_event:
        on_event({'ev': 'plan', 'chunks': [dict(c) for c in chunks]})
    frames = 0
    for e, c in zip(spans, chunks):
        frames += get_chunk(video, src, e, d)
        c.update({'frames': e['end'] - e['first'], 'rec_end': frames, 'done': True})
        write_table(d, chunks, False)
        if on_event:
            on_event({'ev': 'chunk', 'n': c['n'], 'start_ms': c['start_ms'], 'dur_ms': c['dur_ms'],
                      'frames': c['frames'], 'rec_end': c['rec_end']})
    write_table(d, chunks, True)
    return chunks


def _recount(chunks):
    """rec_end: the picture records up to each chunk's end, counted from the first chunk; only where every chunk before
    it is done (a window can fetch out of order). Returns the frames counted so far."""
    run = 0
    for e in chunks:
        if not e['done']:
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


def build_stream(video, src, d, window, on_event=None, poll_s=0.5):
    """build, but only the chunks the playback needs: window is anifetch's Window (play, fetched, ahead, behind, jump,
    gone, cv). A chunk is fetched when it overlaps [play - behind, play + ahead]; a seek (window.take_jump) fetches the chunk
    holding that time at once, even beyond the window. Waits on window.cv while nothing is needed. Ends when every
    chunk is done or stdin is gone. Returns the chunk list (complete only when every chunk is done)."""
    os.makedirs(os.path.join(d, 'video'), exist_ok=True)
    os.makedirs(os.path.join(d, 'audio'), exist_ok=True)
    spans = plan(video)
    chunks = [_entry(e, video) for e in spans]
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
        frames = get_chunk(video, src, e, d)
        c.update({'frames': frames, 'done': True})
        frames_total = _recount(chunks)
        window.fetched = max([x['end_ms'] for x in spans if chunks[x['n']]['done']] or [0])
        write_table(d, chunks, False)
        if on_event:
            on_event({'ev': 'chunk', 'n': c['n'], 'start_ms': c['start_ms'], 'dur_ms': c['dur_ms'],
                      'frames': c['frames'], 'rec_end': frames_total})
    write_table(d, chunks, all(c['done'] for c in chunks))
    return chunks
