"""animp4 0.2.8: the Range requests go through the library's fetch helper (anid.js --fetch, the same path as the list), set by the daemon in MGU_ANI_FETCH_CMD."""

import atexit
import base64
import json
import os
import select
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


class _Helper:
    """the fetch helper kept alive for this process (0.1.171, anid.js --fetch-serve): one JSON request per line on its
    stdin, one answer per line on its stdout. Started at the first range, started again after it dies."""

    def __init__(self, cmd):
        self.cmd = cmd
        self.p = None
        self.seq = 0
        self.rbuf = b''   # 0.1.176: the bytes read past the last answer (several answers can come in one read)

    def _spawn(self):
        if self.p is None or self.p.poll() is not None:
            self.close()
            self.p = subprocess.Popen(self.cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)
            self.rbuf = b''

    def request_many(self, reqs, timeout):
        """0.1.176: several requests at once; their answers come back by id (the helper runs them in parallel).
        Returns the answers in the order of reqs. Raises _Retryable when the helper fails or a answer is missing."""
        self._spawn()
        ids = []
        try:
            for req in reqs:
                self.seq += 1
                ids.append(self.seq)
                data = memoryview((json.dumps(dict(req, id=self.seq)) + '\n').encode('utf-8'))
                while data:
                    data = data[self.p.stdin.write(data):]
            got = {}
            while len(got) < len(ids):
                ans = self._read_line(timeout)
                if ans is None:
                    raise _Retryable('fetch helper: no answer in %d s' % timeout)
                if ans.get('id') not in ids:
                    raise _Retryable('fetch helper: answer %s for requests %s' % (ans.get('id'), ids))
                got[ans['id']] = ans
        except (OSError, ValueError) as e:
            self.close()
            raise _Retryable('fetch helper: %s' % e)
        except _Retryable:
            self.close()
            raise
        return [got[i] for i in ids]

    def request(self, req, timeout):
        self._spawn()
        self.seq += 1
        rid = self.seq
        try:
            data = memoryview((json.dumps(dict(req, id=rid)) + '\n').encode('utf-8'))
            while data:
                data = data[self.p.stdin.write(data):]
            ans = self._read_line(timeout)
        except (OSError, ValueError) as e:
            self.close()
            raise _Retryable('fetch helper: %s' % e)
        if ans is None:
            self.close()
            raise _Retryable('fetch helper: no answer in %d s' % timeout)
        if ans.get('id') != rid:
            self.close()
            raise _Retryable('fetch helper: answer %s for request %d' % (ans.get('id'), rid))
        return ans

    def _read_line(self, timeout):
        fd = self.p.stdout.fileno()
        deadline = time.monotonic() + timeout
        while True:
            i = self.rbuf.find(b'\n')
            if i >= 0:
                line, self.rbuf = self.rbuf[:i], self.rbuf[i + 1:]
                return json.loads(line.decode('utf-8'))
            left = deadline - time.monotonic()
            if left <= 0 or not select.select([fd], [], [], left)[0]:
                return None
            got = os.read(fd, 262144)
            if not got:
                raise OSError('fetch helper closed its output')
            self.rbuf += got

    def close(self):
        p, self.p = self.p, None
        self.rbuf = b''
        if p is None:
            return
        try:
            p.stdin.close()
            p.wait(timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            p.kill()
            p.wait()


_helpers = {}


def _helper_for(cmd):
    key = json.dumps(cmd)
    if key not in _helpers:
        _helpers[key] = _Helper(cmd)
    return _helpers[key]


@atexit.register
def _close_helpers():
    for h in _helpers.values():
        h.close()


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
        if cmd[-1] == '--fetch':   # 0.1.171: the same helper kept alive (no new process and connection per range)
            info = _helper_for(cmd[:-1] + ['--fetch-serve']).request(req, self.timeout + 10)
        else:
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

    def read_many(self, ranges):
        """0.1.176: several ranges [(off, n)] at once through the helper (in parallel). A range that fails is read again
        one by one with read_at (its own retries). Returns the bytes in the order of ranges."""
        cmd = json.loads(os.environ.get('MGU_ANI_FETCH_CMD') or '[]')
        if not cmd or cmd[-1] != '--fetch':
            return [self.read_at(off, n) for off, n in ranges]
        reqs = []
        for off, n in ranges:
            headers = dict(self.headers)
            headers['Range'] = 'bytes=%d-%d' % (off, off + n - 1)
            reqs.append({'method': 'GET', 'url': self.url, 'headers': headers, 'timeoutMs': int(self.timeout * 1000), 'binary': True})
        try:
            infos = _helper_for(cmd[:-1] + ['--fetch-serve']).request_many(reqs, self.timeout + 10)
        except _Retryable:
            infos = [None] * len(ranges)
        out = []
        for (off, n), info in zip(ranges, infos):
            data = None
            if info is not None and 'error' not in info and int(info.get('status', 0)) == 206:
                data = base64.b64decode(info['body'])
                if len(data) != n:
                    data = None
            out.append(data if data is not None else self.read_at(off, n))
        return out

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
