"""animp4 0.2.4: the Range requests go through mp4get.js (Node https, the same trust as the library's list and thumbnails).

animp4 0.2.3: where the bytes of an MP4 come from. An HTTP(S) URL is read with Range requests (206 Partial Content);
a local file is read directly (tests, the same interface). read_at(off, n) returns exactly n bytes or raises.

0.2.1: HttpSource takes headers (the library's X-Api-Token) and refuses redirects, so the token never goes to another
host by way of a redirect.

0.2.3: read_at retries a range up to TRIES times (the wait BACKOFF seconds between), as anifetch's hls does for segments:
a network error, a timeout, a 5xx or a short read is retried; a 4xx answer (and a refused redirect) is not."""

import json
import os
import subprocess
import time
import urllib.error
import urllib.request

HELPER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'mp4get.js')


class SourceError(Exception):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise SourceError('redirect (%s) refused' % code)


class _Retryable(SourceError):
    pass


class HttpSource:
    TRIES = 3
    BACKOFF = (1, 3)   # seconds before the 2nd and 3rd try (hls: HLS_BACKOFF)

    def __init__(self, url, timeout=20, headers=None):
        self.url = url
        self.timeout = timeout
        self.headers = dict(headers or {})
        self.total = self._probe()

    def _get(self, off, n):
        """one Range request through mp4get.js; returns (status, Content-Range, body). The headers (the token)
        go in on stdin, not in the argument list."""
        args = ['node', HELPER, self.url, 'bytes=%d-%d' % (off, off + n - 1), str(self.timeout)]
        try:
            p = subprocess.run(args, input=json.dumps(self.headers).encode('utf-8'), capture_output=True, timeout=self.timeout + 10)
        except subprocess.TimeoutExpired:
            raise _Retryable('range %d+%d: timeout' % (off, n))
        except OSError as e:
            raise SourceError('node: %s' % e)
        err = p.stderr.decode('utf-8', 'replace').strip()
        if p.returncode == 3:
            raise SourceError('redirect refused (%s)' % err)
        if p.returncode != 0:
            raise _Retryable('range %d+%d: %s' % (off, n, err or 'exit %d' % p.returncode))
        head, _, body = p.stdout.partition(b'\n')
        try:
            info = json.loads(head.decode('utf-8'))
        except ValueError:
            raise _Retryable('range %d+%d: no answer head' % (off, n))
        return int(info['status']), info.get('content-range', ''), body

    def _probe(self):
        """the file's total size, from the Content-Range of a one-byte request"""
        st, cr, _ = self._get(0, 1)
        if st != 206:
            raise SourceError('server did not answer Range (status %s): no streaming without it' % st)
        if '/' not in cr:
            raise SourceError('no Content-Range in the answer')
        return int(cr.rsplit('/', 1)[1])

    def _range_once(self, off, n):
        st, _, data = self._get(off, n)
        if st != 206:
            if 500 <= st < 600:
                raise _Retryable('range %d+%d: HTTP %d' % (off, n, st))
            raise SourceError('range %d+%d: HTTP %d (not retried)' % (off, n, st))
        if len(data) != n:
            raise _Retryable('range %d+%d: got %d bytes' % (off, n, len(data)))
        return data

    def read_at(self, off, n):
        if n <= 0:
            return b''
        last = None
        for attempt in range(self.TRIES):
            if attempt:
                time.sleep(self.BACKOFF[min(attempt - 1, len(self.BACKOFF) - 1)])
            try:
                return self._range_once(off, n)
            except _Retryable as e:
                last = e
        raise SourceError('%s (after %d tries)' % (last, self.TRIES))


class FileSource:
    def __init__(self, path):
        self.f = open(path, 'rb')
        self.f.seek(0, 2)
        self.total = self.f.tell()

    def read_at(self, off, n):
        if n <= 0:
            return b''
        self.f.seek(off)
        data = self.f.read(n)
        if len(data) != n:
            raise SourceError('read %d+%d: got %d bytes' % (off, n, len(data)))
        return data

    def close(self):
        self.f.close()
