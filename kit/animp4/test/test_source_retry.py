"""animp4 0.2.3: HttpSource.read_at retries (3 tries) on 5xx, reset and short reads; not on 4xx or a refused redirect.
Run: python3 test/test_source_retry.py (exit 0 = pass)."""

import http.server
import os
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import source  # noqa: E402

DATA = bytes(range(256)) * 64
PLAN = []   # per request: 'ok', 503, 404, 'short', 'reset' (popped in order)
COUNT = [0]


class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'

    def log_message(self, *a):
        pass

    def do_GET(self):
        COUNT[0] += 1
        step = PLAN.pop(0) if PLAN else 'ok'
        s, e = self.headers['Range'].split('=', 1)[1].split('-')
        s, e = int(s), int(e)
        if step == 503 or step == 404:
            self.send_response(step)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        if step == 'reset':
            self.close_connection = True
            self.connection.shutdown(2)
            return
        body = DATA[s:e + 1]
        if step == 'short':
            body = body[:-1]
        self.send_response(206)
        self.send_header('Content-Range', 'bytes %d-%d/%d' % (s, e, len(DATA)))
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def case(name, plan, ok, expect_count=None):
    PLAN[:] = plan
    COUNT[0] = 0
    src = source.HttpSource.__new__(source.HttpSource)
    src.url = 'http://127.0.0.1:%d/x' % srv.server_address[1]
    src.timeout = 5
    src.headers = {}
    import urllib.request
    src.opener = urllib.request.build_opener(source._NoRedirect)
    src.TRIES = source.HttpSource.TRIES
    src.BACKOFF = (0, 0)
    try:
        got = src.read_at(100, 50)
        assert ok, name + ': expected failure'
        assert got == DATA[100:150], name + ': wrong bytes'
    except source.SourceError as e:
        assert not ok, name + ': unexpected ' + str(e)
    if expect_count is not None:
        assert COUNT[0] == expect_count, '%s: %d requests, expected %d' % (name, COUNT[0], expect_count)
    print('ok', name, '(%d requests)' % COUNT[0])


srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
case('ok first try', [], True, 1)
case('503 then ok', [503, 'ok'], True, 2)
case('reset then ok', ['reset', 'ok'], True, 2)
case('short read then ok', ['short', 'ok'], True, 2)
case('three 503 -> fails', [503, 503, 503], False, 3)
case('404 not retried', [404, 'ok'], False, 1)
srv.shutdown()
print('all retry tests passed')
