"""animp4 0.2.0: an MP4 (a URL or a file) as its video samples, in the order they are decoded, each with its file
range, its times and whether it is a keyframe; and each sample as Annex B H.264, the form anidec reads.

Nothing here plays anything yet: this is the reader the player will use (see README)."""

import mp4
import source2 as source


class Video:
    def __init__(self, src):
        self.src = src
        moov_start, moov_end = mp4.find_moov(src.read_at, src.total)
        self.track = mp4.parse_video_track(src.read_at, moov_start, moov_end)
        self.timescale = self.track['timescale']
        self.avc = self.track['desc']
        self.samples = self.track['samples']
        try:
            self.audio = mp4.parse_audio_track(src.read_at, moov_start, moov_end)
        except mp4.Mp4Error:
            self.audio = None   # no sound track: the picture only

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
