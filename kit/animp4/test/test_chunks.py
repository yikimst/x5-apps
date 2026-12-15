"""animp4 0.2.0 chunk tests: a 45 s MP4 made by ffmpeg (2 s GOP, AAC), cut over HTTP Range; checked with ffprobe.
Run: python3 test/test_chunks.py (exit 0 = pass)."""

import http.server
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import animp4  # noqa: E402
import chunks  # noqa: E402
import source  # noqa: E402


def make_fixture(d):
    out = os.path.join(d, 'src.mp4')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=45',
                    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=45:sample_rate=48000',
                    '-c:v', 'libx264', '-g', '48', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k',
                    '-movflags', '+faststart', out], check=True)
    return out


def ffprobe_count(path, stream, entries):
    r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', stream, '-count_packets', '-show_entries',
                        'stream=nb_read_packets,codec_name,width,height', '-of', 'json'] + (['-f', 'h264'] if path.endswith('.h264') else []) + [path],
                       check=True, capture_output=True, text=True)
    s = json.loads(r.stdout)['streams'][0]
    return s


class RangeHandler(http.server.BaseHTTPRequestHandler):
    data = b''
    requests = []

    def log_message(self, *a):
        pass

    def do_GET(self):
        rng = self.headers.get('Range')
        total = len(self.data)
        RangeHandler.requests.append(rng)
        a, b = rng.split('=', 1)[1].split('-')
        start = int(a)
        end = min(int(b) if b else total - 1, total - 1)
        body = self.data[start:end + 1]
        self.send_response(206)
        self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, total))
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)
    print('ok', msg)


def main():
    with tempfile.TemporaryDirectory() as d:
        src_path = make_fixture(d)
        with open(src_path, 'rb') as f:
            RangeHandler.data = f.read()
        srv = http.server.HTTPServer(('127.0.0.1', 0), RangeHandler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        url = 'http://127.0.0.1:%d/src.mp4' % srv.server_address[1]

        video = animp4.open_url(url)
        plan = chunks.plan(video)
        check(len(plan) == 3, 'plan: 45 s with 2 s GOP -> 3 chunks (got %d)' % len(plan))
        check(all(video.samples[p['first']]['key'] for p in plan), 'every chunk starts at a keyframe')
        check(all(p['dur_ms'] >= 20000 for p in plan[:-1]), 'chunks but the last are 20 s or more')
        check(plan[0]['end'] == plan[1]['first'] and plan[1]['end'] == plan[2]['first'], 'chunks are contiguous')

        out = os.path.join(d, 'out')
        RangeHandler.requests = []
        events = []
        entries = chunks.build(video, source.HttpSource(url), out, on_event=events.append)
        check(len(RangeHandler.requests) >= 3, 'media read with HTTP Range requests (%d)' % len(RangeHandler.requests))
        check([e['ev'] for e in events][:1] == ['plan'] and events[-1]['ev'] == 'chunk', 'events: plan then chunks')
        tbl = json.load(open(os.path.join(out, 'chunks.json')))
        check(tbl['complete'] is True and len(tbl['chunks']) == 3, 'chunks.json complete with 3 chunks')

        total_frames = 0
        for c in entries:
            vpath = os.path.join(out, c['video'])
            s = ffprobe_count(vpath, 'v:0', None)
            check(s['codec_name'] == 'h264' and s['width'] == 320, 'chunk %d h264 320 wide' % c['n'])
            check(s['nb_read_packets'] == str(c['frames']) or int(s['nb_read_packets']) == c['frames'],
                  'chunk %d frames: ffprobe %s == table %d' % (c['n'], s['nb_read_packets'], c['frames']))
            total_frames += c['frames']
            with open(os.path.join(out, c['index']), 'rb') as f:
                hdr = f.read(32)
            magic, ver, w, h, fn, fd, count = struct.unpack('<4sHHHHHxxI', hdr[:20])
            check(magic == b'MGYI' and w == 320 and h == 180 and count == c['frames'],
                  'chunk %d index: MGYI %dx%d, %d records' % (c['n'], w, h, count))
            a = os.path.join(out, c['audio'])
            if os.path.exists(a):
                check(ffprobe_count(a, 'a:0', None)['codec_name'] == 'aac', 'chunk %d sound is AAC m4a' % c['n'])

        src_v = ffprobe_count(src_path, 'v:0', None)
        check(total_frames == int(src_v['nb_read_packets']), 'all chunks: %d frames == source %s'
              % (total_frames, src_v['nb_read_packets']))
        src_a = ffprobe_count(src_path, 'a:0', None)
        audio_total = 0
        for c in entries:
            a = os.path.join(out, c['audio'])
            audio_total += int(ffprobe_count(a, 'a:0', None)['nb_read_packets'])
        check(audio_total == int(src_a['nb_read_packets']), 'all chunk sound: %d packets == source %s'
              % (audio_total, src_a['nb_read_packets']))
        for c in entries:
            r = subprocess.run(['ffmpeg', '-v', 'error', '-i', os.path.join(out, c['video']), '-f', 'null', '-'],
                               capture_output=True, text=True)
            check(r.returncode == 0 and not r.stderr.strip(), 'chunk %d video decodes without errors' % c['n'])
        srv.shutdown()
    print('all chunk tests passed')


if __name__ == '__main__':
    main()
