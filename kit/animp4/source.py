"""animp4 0.2.3: where the bytes of an MP4 come from. An HTTP(S) URL is read with Range requests (206 Partial Content);
a local file is read directly (tests, the same interface). read_at(off, n) returns exactly n bytes or raises.

0.2.1: HttpSource takes headers (the library's X-Api-Token) and refuses redirects, so the token never goes to another
host by way of a redirect.

0.2.3: read_at retries a range up to TRIES times (the wait BACKOFF seconds between), as anifetch's hls does for segments:
a network error, a timeout, a 5xx or a short read is retried; a 4xx answer (and a refused redirect) is not."""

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
        self.opener = urllib.request.build_opener(_NoRedirect)
        self.total = self._probe()

    def _get(self, off, n):
        h = dict(self.headers)
        h['Range'] = 'bytes=%d-%d' % (off, off + n - 1)
        return self.opener.open(urllib.request.Request(self.url, headers=h), timeout=self.timeout)

    def _probe(self):
        """the file's total size, from the Content-Range of a one-byte request"""
        with self._get(0, 1) as r:
            if r.status != 206:
                raise SourceError('server did not answer Range (status %s): no streaming without it' % r.status)
            cr = r.headers.get('Content-Range', '')
        if '/' not in cr:
            raise SourceError('no Content-Range in the answer')
        return int(cr.rsplit('/', 1)[1])

    def _range_once(self, off, n):
        try:
            with self._get(off, n) as r:
                if r.status != 206:
                    raise _Retryable('range %d+%d answered with status %s' % (off, n, r.status))
                data = r.read()
        except urllib.error.HTTPError as e:
            if 500 <= e.code < 600:
                raise _Retryable('range %d+%d: HTTP %d' % (off, n, e.code))
            raise SourceError('range %d+%d: HTTP %d (not retried)' % (off, n, e.code))
        except (urllib.error.URLError, OSError) as e:   # timeouts and resets are OSError too
            if isinstance(e, SourceError):
                raise
            raise _Retryable('range %d+%d: %s' % (off, n, e))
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
