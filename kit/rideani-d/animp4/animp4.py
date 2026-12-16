"""animp4 0.2.0: an MP4 (a URL or a file) as its video samples, in the order they are decoded, each with its file
range, its times and whether it is a keyframe; and each sample as Annex B H.264, the form anidec reads.

Nothing here plays anything yet: this is the reader the player will use (see README)."""

import base64

import mp4
import source2 as source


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


class Video:
    def __init__(self, src):
        self.src = src
        moov_start, moov_end = mp4.find_moov(src.read_at, src.total)
        # the whole moov in one Range request (faststart: it sits at the front); the parsers read it from memory
        moov = src.read_at(moov_start, moov_end - moov_start)

        def read_at(off, n):
            if moov_start <= off and off + n <= moov_end:
                return moov[off - moov_start:off - moov_start + n]
            return src.read_at(off, n)
        self.track = mp4.parse_video_track(read_at, moov_start, moov_end)
        self.timescale = self.track['timescale']
        self.avc = self.track['desc']
        self.samples = self.track['samples']
        try:
            self.audio = mp4.parse_audio_track(read_at, moov_start, moov_end)
        except mp4.Mp4Error:
            self.audio = None   # no sound track: the picture only

    def to_index(self):
        """the parsed tracks as plain JSON data (bytes as base64): what a later play reads back instead of the moov"""
        return _enc({'track': self.track, 'timescale': self.timescale, 'avc': self.avc,
                     'samples': self.samples, 'audio': self.audio})

    @classmethod
    def from_index(cls, src, idx):
        v = cls.__new__(cls)
        v.src = src
        d = _dec(idx)
        v.track, v.timescale, v.avc = d['track'], d['timescale'], d['avc']
        v.samples, v.audio = d['samples'], d['audio']
        return v

    def sample_bytes(self, i):
        s = self.samples[i]
        return self.src.read_at(s['offset'], s['size'])

    def sample_annexb(self, i):
        return mp4.annexb(self.sample_bytes(i), self.avc, self.samples[i]['key'])

    def keyframe_at_or_before(self, ms):
        """the index of the keyframe a seek to ms starts from (the last keyframe whose presentation time is <= ms)"""
        best = 0
        for i, s in enumerate(self.samples):
            if s['pts_ms'] <= ms and s['key']:
                best = i
            if s['pts_ms'] > ms and i > best:
                break
        return best


def open_url(url):
    return Video(source.HttpSource(url))


def open_file(path):
    return Video(source.FileSource(path))
