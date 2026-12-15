"""animp4 0.2.7: the Range requests go through the library's fetch helper (anid.js --fetch, the same path as the list), set by the daemon in MGU_ANI_FETCH_CMD."""

import base64
import json
import os
import subprocess
import time
import urllib.error
import urllib.request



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
        """one Range request through the library's own fetch helper (anid.js --fetch, the list's path)"""
        cmd = json.loads(os.environ.get('MGU_ANI_FETCH_CMD') or '[]')
        if not cmd:
            raise SourceError('no MGU_ANI_FETCH_CMD: the fetch helper is not set')
        headers = dict(self.headers)
        headers['Range'] = 'bytes=%d-%d' % (off, off + n - 1)
        req = {'method': 'GET', 'url': self.url, 'headers': headers, 'timeoutMs': int(self.timeout * 1000), 'binary': True}
        try:
            p = subprocess.run(cmd, input=json.dumps(req).encode('utf-8'), capture_output=True, timeout=self.timeout + 10)
        except subprocess.TimeoutExpired:
            raise _Retryable('range %d+%d: timeout' % (off, n))
        except OSError as e:
            raise SourceError('fetch helper: %s' % e)
        try:
            info = json.loads(p.stdout.decode('utf-8'))
        except ValueError:
            raise _Retryable('range %d+%d: no answer from the fetch helper' % (off, n))
        if 'error' in info:
            raise _Retryable('range %d+%d: %s' % (off, n, info['error']))
        return int(info['status']), info.get('range', ''), base64.b64decode(info['body'])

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
