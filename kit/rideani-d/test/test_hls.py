"""hls (m3u8, VOD fMP4) tests: python3 -I test/test_hls.py [-v]. Needs ffmpeg. The fixture is a fragmented MP4 with
picture and sound in one stream (as a single media playlist has it). The segments come from a dict, not the network:
the video and the sound the m3u8 path writes must equal what demux_video writes from the whole file, byte for byte,
and the sound must equal the AAC packets ffmpeg copies out of the original."""
import io
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path[:0] = [ROOT, HERE]
import anifetch  # noqa: E402

FF = shutil.which('ffmpeg')
FRAG = ['-movflags', 'frag_keyframe+empty_moov+default_base_moof']
INIT = 'https://cdn.example.com/init.mp4'
GOOD = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-MAP:URI="%s"' % INIT]


def rd(p):
    with open(p, 'rb') as f:
        return f.read()


def make_fmp4(tmp, name, sound=True):
    """a fragmented MP4 of 4 s: 854x480 H.264 at 30 fps, a keyframe every 10 frames, AAC sound"""
    p = os.path.join(tmp, name)
    args = [FF, '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=854x480:rate=30:duration=4']
    if sound:
        args += ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=4', '-c:a', 'aac', '-b:a', '96k']
    else:
        args += ['-an']
    args += ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-pix_fmt', 'yuv420p'] + FRAG + [p]
    subprocess.check_call(args)
    return p


def packets(path, kind):
    """the packets of one stream, copied as they are (ffmpeg -c copy, raw): the reference for the sound"""
    return subprocess.run([FF, '-loglevel', 'error', '-i', path, '-map', '0:' + kind, '-c', 'copy', '-f', 'data', '-'],
                          stdout=subprocess.PIPE, check=True).stdout


def split(data):
    """(init bytes = ftyp + moov, [fragment bytes = moof + mdat]) of a fragmented MP4"""
    f = io.BytesIO(data)
    init, frags, moof = b'', [], None
    while True:
        bx = anifetch.read_box(f)
        if bx is None:
            break
        t, b = bx
        if t in (b'ftyp', b'moov') and not frags:
            init += b
        elif t == b'moof':
            moof = b
        elif t == b'mdat' and moof is not None:
            frags.append(moof + b)
            moof = None
    return init, frags


def playlist(urls):
    lines = GOOD[:]
    for u in urls:
        lines += ['#EXTINF:1.000,', u]
    return {'init': INIT, 'segments': [(u, 1.0) for u in urls], 'duration_ms': 1000 * len(urls)}


@unittest.skipUnless(FF, 'needs ffmpeg')
class HlsVideo(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix='hls-test-')
        cls.full = make_fmp4(cls.tmp, 'av.mp4')
        cls.plain = make_fmp4(cls.tmp, 'v.mp4', sound=False)
        cls.data = rd(cls.full)
        cls.init, cls.frags = split(cls.data)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def out(self, name):
        d = os.path.join(self.tmp, name)
        os.makedirs(d, exist_ok=True)
        return d

    def whole(self):
        d = self.out('whole')
        anifetch.demux_video(io.BytesIO(self.data), d, None, lambda *x: None, sound=True)
        return d

    def test_segments_equal_whole_file(self):
        self.assertGreater(len(self.frags), 8)
        segs = [b''.join(self.frags[i:i + 3]) for i in range(0, len(self.frags), 3)]
        urls = ['https://cdn.example.com/s%d.m4s' % i for i in range(len(segs))]
        store = dict(zip(urls, segs))
        store[INIT] = self.init
        parts = self.out('parts')
        frames, nbytes, ms = anifetch.hls_video(playlist(urls), parts, lambda u: store[u], lambda *x: None)
        self.assertEqual(frames, 120)   # 4 s at 30 fps
        whole = self.whole()
        for name in ('video.h264', 'index.bin', 'audio.m4a'):
            self.assertEqual(rd(os.path.join(whole, name)), rd(os.path.join(parts, name)), name)
        self.assertFalse(os.path.exists(os.path.join(parts, 'video.h264.part')))
        self.assertFalse(os.path.exists(os.path.join(parts, 'audio.raw.part')))

    def test_sound_is_the_packets_of_the_original(self):
        d = self.whole()
        self.assertEqual(packets(os.path.join(d, 'audio.m4a'), 'a'), packets(self.full, 'a'))

    def test_segment_cut_mid_fragment_is_fine(self):
        blob = b''.join(self.frags)
        half = len(blob) // 2
        urls = ['https://cdn.example.com/a.m4s', 'https://cdn.example.com/b.m4s']
        store = dict(zip(urls, [blob[:half], blob[half:]]))
        store[INIT] = self.init
        parts = self.out('cut')
        anifetch.hls_video(playlist(urls), parts, lambda u: store[u], lambda *x: None)
        d = self.whole()
        for name in ('video.h264', 'audio.m4a'):
            self.assertEqual(rd(os.path.join(d, name)), rd(os.path.join(parts, name)), name)

    def test_picture_only_is_refused(self):
        init, _ = split(rd(self.plain))
        with self.assertRaises(anifetch.HlsRefused) as cm:
            anifetch.hls_video(playlist([INIT]), self.out('pic'), lambda u: init, lambda *x: None)
        self.assertEqual(cm.exception.code, 'unsupported')

    def test_segment_failure_is_an_error(self):
        def get(u):
            if u == INIT:
                return self.init
            raise OSError('segment: network')
        with self.assertRaises(OSError):
            anifetch.hls_video(playlist(['https://cdn.example.com/x.m4s']), self.out('bad'), get, lambda *x: None)


class SegmentStreamRead(unittest.TestCase):
    def test_reads_across_segments_in_order(self):
        got = []

        def get(u):
            got.append(u)
            return {'a': b'BBBB', 'b': b'CCCC'}[u]
        s = anifetch.SegmentStream(b'AAAA', ['a', 'b'], get)
        self.assertEqual(s.read(2), b'AA')
        self.assertEqual(s.read(6), b'AABBBB')
        self.assertEqual(got, ['a'])          # the second segment is not fetched until it is read
        self.assertEqual(s.read(), b'CCCC')
        self.assertEqual(s.read(4), b'')      # EOF
        self.assertEqual(got, ['a', 'b'])


class ParseVod(unittest.TestCase):
    URL = 'https://cdn.example.com/'

    def good(self):
        return '\n'.join(GOOD + ['#EXTINF:5.005,', self.URL + 's1.m4s', '#EXTINF:4.000,', self.URL + 's2.m4s', '#EXT-X-ENDLIST', ''])

    def test_vod_is_read(self):
        p = anifetch.parse_vod_m3u8(self.good())
        self.assertEqual(p['init'], INIT)
        self.assertEqual([u for u, _ in p['segments']], [self.URL + 's1.m4s', self.URL + 's2.m4s'])
        self.assertEqual(p['duration_ms'], 9005)

    def test_crlf_and_bare_key_none(self):
        t = self.good().replace('\n', '\r\n').replace('#EXT-X-MAP', '#EXT-X-KEY:METHOD=NONE\n#EXT-X-MAP')
        self.assertEqual(len(anifetch.parse_vod_m3u8(t)['segments']), 2)

    def test_refusals(self):
        g = self.good()
        cases = {
            'live': (g.replace('#EXT-X-ENDLIST', ''), 'unsupported'),
            'encrypted': (g.replace('#EXT-X-MAP', '#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXT-X-MAP'), 'encrypted'),
            'http': (g.replace(self.URL + 's1', 'http://cdn.example.com/s1'), 'unsupported'),
            'relative': (g.replace(self.URL + 's1.m4s', 's1.m4s'), 'unsupported'),
            'not m3u8': (g.replace('#EXTM3U', '#EXTX'), 'unsupported'),
            'no extinf': (g.replace('#EXTINF:4.000,\n', ''), 'unsupported'),
            'empty': ('', 'unsupported'),
        }
        for name, (text, code) in cases.items():
            with self.subTest(name):
                with self.assertRaises(anifetch.HlsRefused) as cm:
                    anifetch.parse_vod_m3u8(text)
                self.assertEqual(cm.exception.code, code)


if __name__ == '__main__':
    unittest.main()
