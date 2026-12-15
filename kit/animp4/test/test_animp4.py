"""animp4 0.1.0 tests: fixtures made by ffmpeg, checked against ffprobe; a Range HTTP server for the URL path.
Run: python3 test/test_animp4.py (exit 0 = pass)."""

import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import animp4  # noqa: E402
import mp4  # noqa: E402
import source  # noqa: E402


def make_fixture(d, name, faststart):
    out = os.path.join(d, name)
    cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=3',
           '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=48000',
           '-c:v', 'libx264', '-g', '12', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k']
    if faststart:
        cmd += ['-movflags', '+faststart']
    cmd.append(out)
    subprocess.run(cmd, check=True)
    return out


def ffprobe_packets(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                        'packet=pts,flags', '-of', 'json', path], check=True, capture_output=True, text=True)
    return json.loads(r.stdout)['packets']


class RangeHandler(http.server.BaseHTTPRequestHandler):
    data = b''

    def log_message(self, *a):
        pass

    def do_GET(self):
        rng = self.headers.get('Range')
        total = len(self.data)
        if not rng:
            self.send_response(200)
            self.send_header('Content-Length', str(total))
            self.end_headers()
            self.wfile.write(self.data)
            return
        a, b = rng.split('=', 1)[1].split('-')
        start = int(a)
        end = min(int(b) if b else total - 1, total - 1)
        body = self.data[start:end + 1]
        self.send_response(206)
        self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, total))
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def check_file(path, label):
    v = animp4.open_file(path)
    probe = ffprobe_packets(path)
    assert len(v.samples) == len(probe), '%s: %d samples, ffprobe %d' % (label, len(v.samples), len(probe))
    keys_mine = sum(1 for s in v.samples if s['key'])
    keys_probe = sum(1 for p in probe if 'K' in p['flags'])
    assert keys_mine == keys_probe, '%s: keyframes %d vs ffprobe %d' % (label, keys_mine, keys_probe)
    # the decode-order samples as Annex B must decode to the same number of pictures
    with tempfile.TemporaryDirectory() as d:
        raw = os.path.join(d, 'out.h264')
        with open(raw, 'wb') as f:
            for i in range(len(v.samples)):
                f.write(v.sample_annexb(i))
        r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries',
                            'stream=nb_read_frames', '-of', 'json', raw], check=True, capture_output=True, text=True)
        frames = int(json.loads(r.stdout)['streams'][0]['nb_read_frames'])
        assert frames == len(v.samples), '%s: annexb decodes to %d frames, %d samples' % (label, frames, len(v.samples))
    first = v.sample_annexb(0)
    assert first.startswith(b'\x00\x00\x00\x01\x67'), label + ': keyframe starts with SPS'
    v.src.close()
    print('ok %s: %d samples, %d keyframes, timescale %d' % (label, len(v.samples), keys_mine, v.timescale))


def main():
    with tempfile.TemporaryDirectory() as d:
        moov_end = make_fixture(d, 'end.mp4', faststart=False)
        moov_front = make_fixture(d, 'front.mp4', faststart=True)
        check_file(moov_end, 'moov at end')
        check_file(moov_front, 'faststart')

        # seek: the keyframe before 1000 ms is the one a player starts from
        v = animp4.open_file(moov_front)
        k = v.keyframe_at_or_before(1000)
        assert v.samples[k]['key'] and v.samples[k]['pts_ms'] <= 1000
        assert all(not s['key'] for s in v.samples[k + 1:k + 1 + 1] if s['pts_ms'] <= 1000)
        print('ok seek: keyframe at %d ms for 1000 ms' % v.samples[k]['pts_ms'])

        # the same file over HTTP with Range requests
        with open(moov_front, 'rb') as f:
            RangeHandler.data = f.read()
        srv = http.server.HTTPServer(('127.0.0.1', 0), RangeHandler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        url = 'http://127.0.0.1:%d/a.mp4' % srv.server_address[1]
        hv = animp4.open_url(url)
        assert len(hv.samples) == len(v.samples), 'http: sample count'
        assert hv.sample_annexb(5) == v.sample_annexb(5), 'http: same bytes as the file'
        srv.shutdown()
        print('ok http range: %d bytes total' % hv.src.total)

        # the sound track: its AAC samples and config, checked against ffprobe
        assert v.audio is not None, 'audio track found'
        aprobe = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries',
                                 'packet=size', '-of', 'json', moov_front], check=True, capture_output=True, text=True)
        n_probe = len(json.loads(aprobe.stdout)['packets'])
        assert len(v.audio['samples']) == n_probe, 'audio: %d samples, ffprobe %d' % (len(v.audio['samples']), n_probe)
        ap = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries',
                             'stream=channels,sample_rate', '-of', 'json', moov_front], check=True, capture_output=True, text=True)
        st = json.loads(ap.stdout)['streams'][0]
        assert v.audio['desc']['rate'] == int(st['sample_rate']), (v.audio['desc'], st)
        assert v.audio['desc']['channels'] == st['channels'], (v.audio['desc'], st)
        assert v.audio['desc']['asc'][0] >> 3 == 2, 'AAC-LC (object type 2)'
        print('ok audio: %d AAC samples, %d Hz, %d ch' % (len(v.audio['samples']), v.audio['desc']['rate'], v.audio['desc']['channels']))

    # a server without Range support is refused, not streamed whole
    class NoRange(RangeHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header('Content-Length', str(len(self.data)))
            self.end_headers()
            self.wfile.write(self.data)
    srv = http.server.HTTPServer(('127.0.0.1', 0), NoRange)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        animp4.open_url('http://127.0.0.1:%d/a.mp4' % srv.server_address[1])
        raise AssertionError('no Range: must be refused')
    except source.SourceError:
        print('ok no Range refused')
    finally:
        srv.shutdown()
    print('ALL PASS (animp4)')


if __name__ == '__main__':
    main()
