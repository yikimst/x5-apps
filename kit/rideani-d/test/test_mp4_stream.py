"""rideani-d 0.1.150 test: `anifetch.py mp4 --stream` fetches only the chunks the playback needs.
A local Range server (token checked) serves a 45 s MP4 made by ffmpeg (chunks 0-20 s, 20-40 s, 40-45 s).
With --stream 30000,10000 and "pos 0": chunks 0 and 1 are fetched, chunk 2 (starts at 40 s) waits; then "seek 40000"
fetches chunk 2; then done. Run: python3 test/test_mp4_stream.py (exit 0 = pass)."""

import http.server
import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
FETCH = os.path.join(os.path.dirname(HERE), 'anifetch.py')
DATA = b''


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.headers.get('X-Api-Token') != 'tok':
            self.send_response(401)
            self.end_headers()
            return
        a, b = self.headers['Range'].split('=', 1)[1].split('-')
        s = int(a)
        e = min(int(b) if b else len(DATA) - 1, len(DATA) - 1)
        body = DATA[s:e + 1]
        self.send_response(206)
        self.send_header('Content-Range', 'bytes %d-%d/%d' % (s, e, len(DATA)))
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def events(proc, q):
    for line in proc.stdout:
        q.put(json.loads(line))
    q.put(None)


def expect(q, pred, what, timeout=60):
    end = time.time() + timeout
    seen = []
    while time.time() < end:
        try:
            e = q.get(timeout=max(0.1, end - time.time()))
        except queue.Empty:
            break
        if e is None:
            raise AssertionError('fetcher ended before %s; events %s' % (what, seen))
        seen.append(e)
        if e.get('ev') == 'error':
            raise AssertionError('fetcher error: %s' % e.get('msg'))
        if pred(e):
            return e, seen
    raise AssertionError('timeout waiting for %s; events %s' % (what, seen))


def main():
    global DATA
    tmp = tempfile.mkdtemp()
    src = os.path.join(tmp, 'src.mp4')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24:duration=45',
                    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=45:sample_rate=48000', '-c:v', 'libx264',
                    '-g', '48', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k',
                    '-movflags', '+faststart', src], check=True)
    DATA = open(src, 'rb').read()
    srv = http.server.HTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = 'http://127.0.0.1:%d' % srv.server_address[1]
    out = os.path.join(tmp, 'out')
    os.makedirs(out)
    env = dict(os.environ, MGU_LIB_ORIGIN=base, MGU_LIB_TOKEN='tok')
    proc = subprocess.Popen([sys.executable, FETCH, 'mp4', '7', out, '--cache-dir', out,
                             '--url', base + '/api/library/items/7/video', '--chunks', '--chunk-dir', out,
                             '--stream', '30000,10000'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, env=env, text=True)
    q = queue.Queue()
    threading.Thread(target=events, args=(proc, q), daemon=True).start()
    proc.stdin.write('pos 0\n')
    proc.stdin.flush()
    _, seen = expect(q, lambda e: e.get('ev') == 'chunk' and e['n'] == 1, 'chunk 1 (inside the window)')
    time.sleep(2)
    chunk_events = [e['n'] for e in seen if e.get('ev') == 'chunk']
    # chunk 2 starts at 40 s: outside [0, 30 s] -> not fetched yet
    print('ok fetched inside the window:', chunk_events)
    assert 2 not in chunk_events and not os.path.exists(os.path.join(out, 'video', '000002.h264')), 'chunk 2 fetched too early'
    while not q.empty():
        e = q.get()
        assert e is None or e.get('ev') != 'chunk' or e['n'] != 2, 'chunk 2 fetched before seek'
    proc.stdin.write('seek 40000\n')
    proc.stdin.flush()
    expect(q, lambda e: e.get('ev') == 'chunk' and e['n'] == 2, 'chunk 2 after seek')
    print('ok seek 40000 fetched chunk 2')
    expect(q, lambda e: e.get('ev') == 'done', 'done')
    print('ok done')
    proc.stdin.close()
    rc = proc.wait(timeout=30)
    assert rc == 0, 'exit %s' % rc
    tbl = json.load(open(os.path.join(out, 'chunks.json')))
    assert tbl['complete'] is True and all(c['done'] for c in tbl['chunks']), 'table not complete'
    print('ok exit 0, table complete')
    srv.shutdown()
    print('all mp4 stream tests passed')


if __name__ == '__main__':
    main()
