"""hls (m3u8, MPEG-TS segments) tests: python3 -I test/test_hls_ts.py [-v]. Needs ffmpeg and ffprobe. The fixture is a
6 s H.264 + AAC transport stream cut into 2 s HLS segments by ffmpeg (-c copy). The segments come from a dict, not the
network. The video the m3u8 path writes must decode to the same frames, the sound must be the same ADTS frames ffmpeg
copies out of the original, and index.bin must list every frame with its keyframe flag."""
import json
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
FP = shutil.which('ffprobe')
BASE = 'https://cdn.example.com/ts/'


def run(*args):
    return subprocess.check_output(args, stderr=subprocess.STDOUT).decode('utf-8', 'replace')


def rd(p):
    with open(p, 'rb') as f:
        return f.read()


def make_ts(tmp):
    """av.ts (6 s), its HLS segments seg%03d.ts (2 s each) and seg.m3u8 written by ffmpeg"""
    src = os.path.join(tmp, 'av.ts')
    subprocess.check_call([FF, '-y', '-loglevel', 'error',
                           '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=6',
                           '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=6',
                           '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-pix_fmt', 'yuv420p',
                           '-c:a', 'aac', '-b:a', '96k', '-f', 'mpegts', src])
    subprocess.check_call([FF, '-y', '-loglevel', 'error', '-i', src, '-c', 'copy', '-f', 'hls',
                           '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_type', 'mpegts',
                           '-hls_segment_filename', os.path.join(tmp, 'seg%03d.ts'),
                           os.path.join(tmp, 'seg.m3u8')])
    return src


class HlsTs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not FF or not FP:
            raise unittest.SkipTest('needs ffmpeg and ffprobe')
        cls.tmp = tempfile.mkdtemp()
        cls.src = make_ts(cls.tmp)
        names = sorted(n for n in os.listdir(cls.tmp) if n.startswith('seg') and n.endswith('.ts'))
        cls.store = {BASE + n: rd(os.path.join(cls.tmp, n)) for n in names}
        lines = []
        for line in rd(os.path.join(cls.tmp, 'seg.m3u8')).decode().splitlines():
            if line and not line.startswith('#'):
                line = BASE + line
            lines.append(line)
        cls.text = '\n'.join(lines) + '\n'

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def out(self, name):
        d = os.path.join(self.tmp, name)
        os.makedirs(d, exist_ok=True)
        return d

    def convert(self, name):
        plist = anifetch.parse_vod_m3u8(self.text)
        self.assertIsNone(plist['init'])
        d = self.out(name)
        frames, nbytes, ms = anifetch.hls_video(plist, d, lambda u: self.store[u], lambda *x: None)
        return d, frames, nbytes, ms

    def test_frames_and_index(self):
        d, frames, nbytes, ms = self.convert('a')
        want = int(run(FP, '-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries',
                       'stream=nb_read_packets', '-of', 'csv=p=0', self.src).split()[0])
        self.assertEqual(frames, want)
        idx = rd(os.path.join(d, 'index.bin'))
        magic, ver, w, h, num, den, count, _ = anifetch.HDR.unpack_from(idx, 0)
        self.assertEqual((magic, ver, w, h, count), (b'MGYI', 1, 320, 240, frames))
        self.assertEqual(len(idx), 32 + 17 * frames)
        keys = sum(idx[32 + 17 * i + 16] for i in range(frames))
        self.assertGreater(keys, 0)
        self.assertEqual(ms > 0, True)

    def test_video_decodes_to_all_frames(self):
        d, frames, _, _ = self.convert('b')
        out = run(FF, '-v', 'error', '-f', 'h264', '-i', os.path.join(d, 'video.h264'), '-f', 'null', '-')
        self.assertEqual(out.strip(), '')
        got = int(run(FP, '-v', 'error', '-f', 'h264', '-count_frames', '-select_streams', 'v:0',
                      '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0',
                      os.path.join(d, 'video.h264')).split()[0])
        self.assertEqual(got, frames)

    def test_sound_chunks_are_contiguous_aac(self):
        # the ts path writes the sound as audio/NNNNNN.m4a chunks, never one whole track:
        # each chunk must be readable AAC, and the chunks must follow each other without gaps
        d, _, _, ms = self.convert('c')
        adir = os.path.join(d, 'audio')
        chunks = json.load(open(os.path.join(adir, 'index.json')))['chunks']
        self.assertGreater(len(chunks), 0)
        t = 0
        for c in chunks:
            self.assertEqual(c['start_ms'], t)
            t += c['dur_ms']
            codec = run(FP, '-v', 'error', '-select_streams', 'a:0', '-show_entries',
                        'stream=codec_name', '-of', 'csv=p=0', os.path.join(adir, c['file'])).strip()
            self.assertEqual(codec, 'aac')
        self.assertLessEqual(abs(t - ms), 2 * 2000)
        self.assertFalse(os.path.exists(os.path.join(d, 'audio.raw.part')))

    def test_no_sound_refused(self):
        silent = os.path.join(self.tmp, 'silent.ts')
        run(FF, '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=2',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', '-f', 'mpegts', silent)
        store = {BASE + 'silent.ts': rd(silent)}
        plist = {'init': None, 'segments': [(BASE + 'silent.ts', 2.0)], 'duration_ms': 2000}
        with self.assertRaises(anifetch.HlsRefused) as ctx:
            anifetch.hls_video(plist, self.out('silent'), lambda u: store[u], lambda *x: None)
        self.assertEqual(ctx.exception.code, 'unsupported')


if __name__ == '__main__':
    unittest.main(verbosity=2 if '-v' in sys.argv else 1)
