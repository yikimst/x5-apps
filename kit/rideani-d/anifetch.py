#!/usr/bin/env python3
"""rideani-d on-car fetcher: yt-dlp (from anidlp.pyz) + streaming fMP4 -> Annex-B and WebM -> VP9 frames, MGYI demuxers.

  anifetch.py fetch <id> <dir> --cache-dir <d> [--height 720] [--avc1] [--node P] [--lease P] [--pyz P]
  anifetch.py extract <id> <info.json> --cache-dir <d> [...]
  anifetch.py serve --cache-dir <d> [...]
  anifetch.py check [<id>] --cache-dir <d> [--avc1] [--uid N] [--node P] [--lease P] [--pyz P] [--json]
  anifetch.py request --cache-dir <d> [--lease P]      (one request as JSON on stdin, see request_cmd)
  anifetch.py update --cache-dir <d> [--lease P] [--pyz P] [--releases URL]
  --no-cert-time (any command): TLS skips only the certificates' validity dates (the head unit's clock is wrong)

fetch writes <dir>/meta.json, audio.m4a, video.h264 (+ .part while running) and index.bin, and prints
one JSON event per line on stdout: meta, audio, audio_head, audio_ready, video, done | error (then exit 1).
audio_head {ms, bytes}: <dir>/audio.head.m4a is a complete MP4 of the audio's first ms, before audio.m4a.
Video: VP9 (webm, profile 0) when there is one at the height step, else H.264; --avc1: H.264 only. A VP9 video.h264
holds raw VP9 frames and index.bin says so (codec "VP9 " at offset 20; zero = H.264). A VP9 stream it cannot read is
error "vp9: ..." (the daemon fetches again with --avc1).
fetch --info <f>: the extraction extract wrote there (if fresh), not a new one: ~2.5 s less on the car.
serve: loads yt-dlp (~1.2 s on the car), prints {"ev":"warm"}, then runs the one argv list read from stdin.
check is the owner's self-test, run as root over ssh (it drops to the fetch uid itself). check --json: only its
fast probes (yt-dlp, DNS, TLS), one JSON line each: the daemon's health command runs it as the fetch uid.
"""
import argparse
import copy
import http.client
import io
import json
import os
import re
import shutil
import sys
import traceback
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from fractions import Fraction

HDR = struct.Struct('<4sHHHHHxxI4s8x')  # 32 bytes, record count at offset 16, codec at 20
REC = struct.Struct('<IQIB')            # 17 bytes: pts_ms, pos, size, key
CA = '/var/opt/mgu-python/current/ssl/cacert.pem'
LEASE = '/run/mgu-uplink/lease.json'
# the video's own language first where it has several tracks (no AI dub / translation): yt-dlp notes it "original"
# audio: parallel Range requests (googlevideo paces each connection), in file order so the prefix grows first
AUDIO_CONNS, AUDIO_FIRST, AUDIO_CHUNK = 4, 1 << 20, 2 << 20










# ---------------------------------------------------------------- events

_out = sys.stdout
_out_lock = threading.Lock()


_LAST_EMIT = [time.monotonic()]   # 0.1.71: when the fetcher last said anything (the watchdog's idle clock)
WATCH = {'window': None, 'seg': None, 'nseg': None}


def watchdog(main_id, idle_s=20):
    """0.1.71: while the fetch says nothing for idle_s, say where the main thread stands: the code (file, line, function) and
    the window's state. Repeats every idle_s while it stays silent. This is the line that shows a stall's cause."""
    while True:
        time.sleep(5)
        idle = time.monotonic() - _LAST_EMIT[0]
        if idle < idle_s:
            continue
        fr = sys._current_frames().get(main_id)
        where = ' < '.join('%s:%d %s' % (os.path.basename(f.filename), f.lineno, f.name)
                           for f in traceback.extract_stack(fr)[-5:][::-1]) if fr is not None else '?'
        w = WATCH['window']
        st = ('fetched %s play %s jump %s' % (w.fetched, w.play, w.jump)) if w is not None else 'no window'
        emit(ev='note', msg='STALL %.0f s silent: at %s; segment %s of %s; %s' % (idle, where, WATCH['seg'], WATCH['nseg'], st))
        _LAST_EMIT[0] = time.monotonic()


def emit(**kw):
    _LAST_EMIT[0] = time.monotonic()
    with _out_lock:
        try:
            _out.write(json.dumps(kw) + '\n')
            _out.flush()
        except OSError:
            os._exit(1)  # the daemon is gone








# --no-cert-time: the daemon found the head unit's clock before the service's build date (anid.js BUILT), so every
# certificate would look not yet valid. Only the validity dates are then not checked: OpenSSL still verifies the chain
# against the trusted CAs, and the host name still has to match.
NO_CHECK_TIME = 0x200000  # OpenSSL's X509_V_FLAG_NO_CHECK_TIME
cert_time = True


def tls_ctx():
    """The TLS context of every request anifetch.py makes itself (yt-dlp's get the same flag: cert_time_hook)."""
    ctx = ssl.create_default_context(cafile=CA if os.path.isfile(CA) else None)
    if not cert_time:
        ctx.verify_flags |= NO_CHECK_TIME
    return ctx




def fail(msg):
    emit(ev='error', msg=str(msg)[-500:])
    os._exit(1)  # the other thread may sit in a socket read


MIN_FREE = 256 << 20  # bytes left free on the cache's file system while a video downloads

# ---------------------------------------------------------------- streaming the video through RAM (WP8)
# fetch --stream AHEAD_MS,BEHIND_MS [--video-dir D]: only the video's window is kept, in D (on the capped tmpfs) or,
# short of RAM, in <dir>/win on flash. The audio, meta.json and stream-info.json stay in <dir> (flash), as without
# --stream. The video is fetched in Range requests of VIDEO_CHUNK, each only while less than the window's ahead is
# fetched past the playback position (anid.js sends "pos <ms>" lines on stdin), and video.h264 is hole-punched up to
# the last keyframe behind before it. anidec preads each access unit at its own offset and every keyframe carries its
# SPS/PPS, so it never reads a punched part. --start-ms starts at the fragment (the sidx's subsegment or the WebM
# Cues' cluster, each a keyframe) holding that point: a seek, a resume or a catch-up after a dropped link costs one
# fragment, never the video from byte 0. The link: tried again for as long as anid.js is there (backing off to 15 s),
# and an expired stream URL (403) is looked up again; the same format, the same bytes.
FALLOC_FL_KEEP_SIZE, FALLOC_FL_PUNCH_HOLE = 1, 2






class Window:
    """The playback position (anid.js's "pos <ms>" lines) against the video fetched so far, both in ms.
    gone: stdin closed (anid.js went away): nothing more is fetched."""

    def __init__(self, ahead_ms, behind_ms, play=0):
        self.ahead, self.behind = ahead_ms, behind_ms
        self.play, self.fetched = play, play
        self.gone = False
        self.waited = 0.0          # seconds spent waiting for room
        self.jump = None           # 0.1.32: a "seek <ms>" line: the chunk fetch moves there (jump_ok: chunk mode only)
        self.jump_ok = False
        self.scaled = {}           # 0.1.57: n -> ('ok', frames) | ('fail', msg): the daemon's answer to a chunk's transcode
        self.cv = threading.Condition()
        self.note = None           # 0.1.71: a log line sender (the fetcher's note): the waits say why they wait

    def listen(self, f):
        def run():
            try:
                for line in f:
                    p = line.split()
                    if len(p) == 2 and p[0] == 'pos' and p[1].isdigit():
                        with self.cv:
                            self.play = int(p[1])
                            self.cv.notify_all()
                    elif len(p) == 2 and p[0] == 'seek' and p[1].isdigit():
                        with self.cv:
                            self.jump = int(p[1])
                            self.cv.notify_all()
                    elif len(p) == 3 and p[0] == 'scaled' and p[1].isdigit() and p[2].isdigit():
                        with self.cv:
                            self.scaled[int(p[1])] = ('ok', int(p[2]))
                            self.cv.notify_all()
                    elif len(p) >= 2 and p[0] == 'scale_fail' and p[1].isdigit():
                        with self.cv:
                            self.scaled[int(p[1])] = ('fail', ' '.join(p[2:])[:300])
                            self.cv.notify_all()
            except (OSError, ValueError):
                pass
            with self.cv:
                self.gone = True
                self.cv.notify_all()
        threading.Thread(target=run, daemon=True).start()

    def take_jump(self):
        with self.cv:
            j, self.jump = self.jump, None
            return j

    def full(self, free_ok):
        return self.fetched - self.play > self.ahead or not free_ok()

    def wait_room(self, free_ok, tick=None):
        """tick: called on each wake while it waits (the Trimmer: what has played goes, written or not)"""
        t0 = time.monotonic()
        told = None
        with self.cv:
            while not self.gone and self.full(free_ok) and not (self.jump_ok and self.jump is not None):
                # 0.1.71: a silent wait looked like a stall: say why, first at once, then every 30 s
                if self.note and (told is None or time.monotonic() - told >= 30):
                    told = time.monotonic()
                    self.note('room: waiting (fetched %s ms, play %s ms, ahead %s ms, room %s)' % (
                        self.fetched, self.play, self.ahead, free_ok()))
                if tick:
                    tick()
                self.cv.wait(1.0)
            if told is not None and self.note:
                self.note('room: going on after %.1f s (fetched %s ms, play %s ms)' % (
                    time.monotonic() - t0, self.fetched, self.play))
        self.waited += time.monotonic() - t0
        if self.gone:
            raise OSError('anid.js closed the position feed')


class HTTPStatus(OSError):
    """an answer other than 206 to a Range request"""

    def __init__(self, code):
        super().__init__(f'HTTP {code}')
        self.code = code














class Throttle:
    def __init__(self, per_s=2):
        self.gap, self.last = 1 / per_s, 0

    def __call__(self):
        now = time.monotonic()
        if now - self.last < self.gap:
            return False
        self.last = now
        return True


# ---------------------------------------------------------------- DNS through the uplink's lease

def _skip_name(b, i):
    while True:
        n = b[i]
        if n & 0xc0 == 0xc0:
            return i + 2
        if n == 0:
            return i + 1
        i += n + 1


def _server(srv):
    """A lease DNS entry as (address, port): '1.1.1.1', '127.0.0.1:5354', '[::1]:5354' or a bare IPv6."""
    if srv.startswith('['):
        h, _, p = srv[1:].partition(']')
        return h, int(p[1:]) if p.startswith(':') else 53
    if srv.count(':') == 1:
        h, p = srv.split(':')
        return h, int(p)
    return srv, 53


def resolve_a(host, servers, timeout=3):
    qid = os.urandom(2)
    q = (qid + b'\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00'
         + b''.join(bytes([len(p)]) + p for p in host.rstrip('.').encode('idna').split(b'.'))
         + b'\x00\x00\x01\x00\x01')
    err = 'no server'
    for srv in servers:
        try:
            addr = _server(srv)
        except ValueError:
            err = f'{srv}: bad server'
            continue
        s = socket.socket(socket.AF_INET6 if ':' in addr[0] else socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.settimeout(timeout)
            s.sendto(q, addr)
            r = s.recv(4096)
            while r[:2] != qid:
                r = s.recv(4096)
            if r[3] & 15:
                err = f'{srv}: rcode {r[3] & 15}'
                continue
            i = _skip_name(r, 12) + 4
            ips = []
            for _ in range(struct.unpack_from('>H', r, 6)[0]):
                i = _skip_name(r, i)
                typ, cls, _ttl, ln = struct.unpack_from('>HHIH', r, i)
                i += 10
                if typ == 1 and cls == 1 and ln == 4:
                    ips.append(socket.inet_ntoa(r[i:i + 4]))
                i += ln
            if ips:
                return ips
            err = f'{srv}: no A record'
        except (OSError, IndexError, struct.error) as e:
            err = f'{srv}: {e}'
        finally:
            s.close()
    raise socket.gaierror(socket.EAI_NONAME, f'{host}: lease DNS: {err}')


def lease_servers(lease):
    try:
        with open(lease) as f:
            return [s for s in json.load(f).get('dns', []) if isinstance(s, str)]
    except (OSError, ValueError, AttributeError):
        return []


def _is_ip(h):
    for fam in (socket.AF_INET, socket.AF_INET6):
        try:
            socket.inet_pton(fam, h)
            return True
        except OSError:
            pass
    return False


# ---------------------------------------------------------------- the MGU Store's proxy
# The daemon reads the Store's `proxy` setting (proxy.js) and gives it to every fetch-uid child as RT_PROXY (JSON:
# kind http|socks5, host, port, user, pass, label) or RT_PROXY_ERROR. With one, every connection anifetch.py makes
# itself goes through the proxy (socket.create_connection, which http.client and urllib use), yt-dlp gets it as its
# `proxy`, and no name is looked up here but the proxy's own: the proxy looks them up. A wrong setting fails every
# connection; it never goes direct. The tunnels follow istt1899's fork (github.com/istt1899/ridetube, GPL-3.0).
PROXY = None
_PROXY_SET = False




class ProxyError(OSError):
    pass


def proxy_env(env=None):
    env = os.environ if env is None else env
    if env.get('RT_PROXY_ERROR'):
        return {'error': str(env['RT_PROXY_ERROR'])[:200]}
    raw = env.get('RT_PROXY')
    if not raw:
        return None
    try:
        p = json.loads(raw)
        if p.get('kind') not in ('http', 'socks5') or not isinstance(p.get('host'), str) or not 0 < int(p['port']) < 65536:
            raise ValueError('bad')
        return {'kind': p['kind'], 'host': p['host'], 'port': int(p['port']), 'user': str(p.get('user') or ''),
                'pass': str(p.get('pass') or ''), 'label': str(p.get('label') or p['host'])}
    except (ValueError, TypeError, KeyError, AttributeError):
        return {'error': 'proxy setting unreadable'}




def _recv_exact(sock, n):
    b = b''
    while len(b) < n:
        d = sock.recv(n - len(b))
        if not d:
            raise ProxyError('connection closed')
        b += d
    return b


SOCKS_REPLIES = ['', 'general failure', 'not allowed by its rules', 'network unreachable', 'host unreachable',
                 'connection refused', 'TTL expired', 'command not supported', 'address type not supported']


def _socks5(sock, p, host, port):
    auth = bool(p['user'] or p['pass'])
    sock.sendall(b'\x05\x01\x02' if auth else b'\x05\x01\x00')
    ver, method = _recv_exact(sock, 2)
    if ver != 5:
        raise ProxyError('not a SOCKS5 proxy')
    if method == 2 and auth:
        u, pw = p['user'].encode(), p['pass'].encode()
        sock.sendall(bytes([1, len(u)]) + u + bytes([len(pw)]) + pw)
        if _recv_exact(sock, 2)[1] != 0:
            raise ProxyError('user name or password refused')
    elif method != 0:
        raise ProxyError('it takes no user name and password' if auth else 'it wants a user name and password')
    try:
        dst = b'\x01' + socket.inet_pton(socket.AF_INET, host)
    except OSError:
        try:
            dst = b'\x04' + socket.inet_pton(socket.AF_INET6, host)
        except OSError:
            h = host.encode('idna')
            if len(h) > 255:
                raise ProxyError('host name over 255 bytes') from None
            dst = bytes([3, len(h)]) + h  # the proxy looks the name up
    sock.sendall(b'\x05\x01\x00' + dst + struct.pack('>H', port))
    hdr = _recv_exact(sock, 4)
    if hdr[0] != 5:
        raise ProxyError('not a SOCKS5 proxy')
    if hdr[1] != 0:
        raise ProxyError(SOCKS_REPLIES[hdr[1]] if hdr[1] < len(SOCKS_REPLIES) else f'refused (code {hdr[1]})')
    if hdr[3] == 1:
        _recv_exact(sock, 4 + 2)
    elif hdr[3] == 4:
        _recv_exact(sock, 16 + 2)
    elif hdr[3] == 3:
        _recv_exact(sock, _recv_exact(sock, 1)[0] + 2)
    else:
        raise ProxyError('bad answer')


def _connect(sock, p, host, port):
    target = f'[{host}]:{port}' if ':' in host else f'{host}:{port}'
    auth = ''
    if p['user'] or p['pass']:
        import base64
        auth = 'Proxy-Authorization: Basic ' + base64.b64encode(f"{p['user']}:{p['pass']}".encode()).decode() + '\r\n'
    sock.sendall(f'CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n{auth}\r\n'.encode())
    head = b''
    while b'\r\n\r\n' not in head:  # byte by byte: what follows the head is the tunnel's (TLS)
        if len(head) > 8192:
            raise ProxyError('answer too long')
        head += _recv_exact(sock, 1)
    m = re.match(rb'HTTP/\d\.\d\s+(\d{3})', head)
    if not m:
        raise ProxyError('not an HTTP proxy')
    code = m.group(1).decode()
    if code == '407':
        raise ProxyError('user name or password refused')
    if code != '200':
        raise ProxyError(f'CONNECT refused (HTTP {code})')


def tunnel(p, host, port, timeout=None, source_address=None):
    """A socket to host:port through the proxy p, the caller's timeout kept for the handshake and after."""
    if 'error' in p:
        raise ProxyError(p['error'])
    t = timeout if isinstance(timeout, (int, float)) else 30
    try:
        sock = _create_connection((p['host'], p['port']), t, source_address)
    except OSError as e:
        raise ProxyError(f"proxy {p['label']}: {e.strerror or e}") from None
    try:
        (_socks5 if p['kind'] == 'socks5' else _connect)(sock, p, host, int(port))
        sock.settimeout(timeout if isinstance(timeout, (int, float)) else None)
        return sock
    except socket.timeout:
        sock.close()
        raise ProxyError(f"proxy {p['label']}: no answer") from None
    except ProxyError as e:
        sock.close()
        raise ProxyError(f"proxy {p['label']}: {e}") from None
    except BaseException:
        sock.close()
        raise


_create_connection = socket.create_connection
_LOCAL = ('127.0.0.1', 'localhost', '::1')


def _name_allowed(h):
    """With a proxy, the only name looked up here is the proxy's own (and this machine's)."""
    return PROXY is None or h in _LOCAL or _is_ip(h) or ('error' not in PROXY and h == PROXY['host'])


def install_proxy(p):
    global PROXY
    PROXY = p
    if p is None:
        return
    orig = socket.getaddrinfo

    def create_connection(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None, **kw):
        h = address[0].decode() if isinstance(address[0], bytes) else address[0]
        if h in _LOCAL or ('error' not in p and h == p['host']):
            return _create_connection(address, timeout, source_address, **kw)
        return tunnel(p, h, address[1], timeout, source_address)

    def getaddrinfo(host, port, *args, **kw):
        h = host.decode() if isinstance(host, bytes) else host
        if h and not _name_allowed(h):
            raise socket.gaierror(socket.EAI_NONAME, f'{h}: looked up by the proxy only')
        return orig(host, port, *args, **kw)
    socket.create_connection = create_connection
    socket.getaddrinfo = getaddrinfo


def install_dns(lease):
    """The system resolver answers no internet names on the car: ask the uplink's DNS servers."""
    if getattr(socket.getaddrinfo, '_lease', None) == lease:  # serve installed it
        return lease_servers(lease)
    servers = lease_servers(lease)
    if not servers:
        return []
    orig, cache = socket.getaddrinfo, {}

    def getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        h = host.decode() if isinstance(host, bytes) else host
        if not h or h == 'localhost' or _is_ip(h) or family == socket.AF_INET6:
            return orig(host, port, family, type, proto, flags)
        if not _name_allowed(h):
            raise socket.gaierror(socket.EAI_NONAME, f'{h}: looked up by the proxy only')
        if h not in cache:
            cache[h] = resolve_a(h, servers)
        p = int(port or 0)  # shortcut: service names ('https') unsupported, urllib/yt-dlp pass numbers
        return [(socket.AF_INET, type or socket.SOCK_STREAM, proto, '', (ip, p)) for ip in cache[h]]

    getaddrinfo._lease = lease
    socket.getaddrinfo = getaddrinfo
    return servers


# ---------------------------------------------------------------- MP4 boxes

def boxes(b, i=0, end=None):
    """Yield (type, payload_start, box_end) for the boxes in b[i:end]."""
    end = len(b) if end is None else end
    while i + 8 <= end:
        size, typ = struct.unpack_from('>I4s', b, i)
        hdr = 8
        if size == 1:
            size, hdr = struct.unpack_from('>Q', b, i + 8)[0], 16
        elif size == 0:
            size = end - i
        if size < hdr or i + size > end:
            raise ValueError(f'bad {typ!r} box')
        yield typ, i + hdr, i + size
        i += size


def kid(b, s, e, *path):
    for name in path:
        s, e = next(((s2, e2) for t, s2, e2 in boxes(b, s, e) if t == name), (None, None))
        if s is None:
            raise ValueError(f'no {name.decode()} box')
    return s, e




def tracks_info(moov):
    """every track of a moov (fMP4 or DASH): id, handler ('vide', 'soun', ...), timescale, stsd box bytes and where
    they sit in moov, the stsz count (0 when fragmented), and the mvex defaults (duration, size, flags) of the track"""
    trex = {}
    try:
        xs, xe = kid(moov, 8, len(moov), b'mvex')
        for t, s, _ in boxes(moov, xs, xe):
            if t == b'trex':
                trex[struct.unpack_from('>I', moov, s + 4)[0]] = struct.unpack_from('>III', moov, s + 12)
    except ValueError:
        pass
    out = []
    for t, s, e in boxes(moov, 8, len(moov)):
        if t != b'trak':
            continue
        th, _ = kid(moov, s, e, b'tkhd')
        tid = struct.unpack_from('>I', moov, th + (20 if moov[th] else 12))[0]
        ms, _ = kid(moov, s, e, b'mdia', b'mdhd')
        ts = struct.unpack_from('>I', moov, ms + (20 if moov[ms] else 12))[0]
        hs, _ = kid(moov, s, e, b'mdia', b'hdlr')
        st, ste = kid(moov, s, e, b'mdia', b'minf', b'stbl')
        ds, de = kid(moov, st, ste, b'stsd')
        zs, _ = kid(moov, st, ste, b'stsz')
        out.append(dict(id=tid, handler=moov[hs + 8:hs + 12], ts=ts, stsd=moov[ds - 8:de], stsd_at=(ds, de),
                        samples=struct.unpack_from('>I', moov, zs + 8)[0], trex=trex.get(tid, (0, 0, 0))))
    return out


def parse_moof(b, next_dts, trex, track=None):
    """Samples of moof box bytes b: [(offset from moof start, size, dts, cto, flags)], next dts."""
    out = []
    for t, s, e in boxes(b, 8):
        if t != b'traf':
            continue
        hs, _ = kid(b, s, e, b'tfhd')
        if track is not None and struct.unpack_from('>I', b, hs + 4)[0] != track:
            continue
        fl = struct.unpack_from('>I', b, hs)[0] & 0xffffff
        p, base = hs + 8, None
        if fl & 1:
            base, p = struct.unpack_from('>Q', b, p)[0], p + 8
        if fl & 2:
            p += 4
        dd, dsz, dfl = trex
        if fl & 8:
            dd, p = struct.unpack_from('>I', b, p)[0], p + 4
        if fl & 0x10:
            dsz, p = struct.unpack_from('>I', b, p)[0], p + 4
        if fl & 0x20:
            dfl = struct.unpack_from('>I', b, p)[0]
        if base is not None:
            raise ValueError('tfhd base_data_offset unsupported')
        try:
            ts_, _ = kid(b, s, e, b'tfdt')
            next_dts = struct.unpack_from('>Q' if b[ts_] else '>I', b, ts_ + 4)[0]
        except ValueError:
            pass
        pos = 0
        for t2, rs, _ in boxes(b, s, e):
            if t2 != b'trun':
                continue
            v, rfl = b[rs], struct.unpack_from('>I', b, rs)[0] & 0xffffff
            n = struct.unpack_from('>I', b, rs + 4)[0]
            p = rs + 8
            if rfl & 1:
                pos, p = struct.unpack_from('>i', b, p)[0], p + 4
            first = None
            if rfl & 4:
                first, p = struct.unpack_from('>I', b, p)[0], p + 4
            for k in range(n):
                d, sz, sf, cto = dd, dsz, (first if k == 0 and first is not None else dfl), 0
                if rfl & 0x100:
                    d, p = struct.unpack_from('>I', b, p)[0], p + 4
                if rfl & 0x200:
                    sz, p = struct.unpack_from('>I', b, p)[0], p + 4
                if rfl & 0x400:
                    sf, p = struct.unpack_from('>I', b, p)[0], p + 4
                if rfl & 0x800:
                    cto, p = struct.unpack_from('>i' if v else '>I', b, p)[0], p + 4
                out.append((pos, sz, next_dts, cto, sf))
                pos += sz
                next_dts += d
    return out, next_dts


def is_key(flags):
    return not flags & 0x01010000  # ffmpeg's rule: not non-sync and not depends-on-others


# ---------------------------------------------------------------- audio: DASH m4a -> plain MP4, moov first

def box(t, *parts):
    body = b''.join(parts)
    return struct.pack('>I4s', 8 + len(body), t) + body


def full(t, flags, *parts):
    return box(t, struct.pack('>I', flags), *parts)


MATRIX = struct.pack('>9I', 0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)


# The car's media player is given only the file (MediaPlayer.playFile has no other argument), so the cluster shows
# what the file says: iTunes-style tags in moov/udta/meta/ilst, as music players read them. Without them it shows
# "unknown title" and "unknown artist".






def flat_moov(ts, stsd, durs, sizes, chunks, offsets, udta=b''):
    stts, run = [], None
    for d in durs:
        if run and run[1] == d:
            run[0] += 1
        else:
            run = [1, d]
            stts.append(run)
    stsc = []
    for i, (_, n) in enumerate(chunks):
        if not stsc or stsc[-1][1] != n:
            stsc.append((i + 1, n))
    total = sum(durs)
    stbl = box(b'stbl', stsd,
               full(b'stts', 0, struct.pack('>I', len(stts)), *(struct.pack('>II', *r) for r in stts)),
               full(b'stsc', 0, struct.pack('>I', len(stsc)), *(struct.pack('>III', c, n, 1) for c, n in stsc)),
               full(b'stsz', 0, struct.pack('>II', 0, len(sizes)), struct.pack(f'>{len(sizes)}I', *sizes)),
               full(b'stco', 0, struct.pack('>I', len(offsets)), struct.pack(f'>{len(offsets)}I', *offsets)))
    minf = box(b'minf', full(b'smhd', 0, b'\0' * 4),
               box(b'dinf', full(b'dref', 0, struct.pack('>I', 1), full(b'url ', 1))), stbl)
    mdia = box(b'mdia', full(b'mdhd', 0, struct.pack('>IIIIHH', 0, 0, ts, total, 0x55c4, 0)),
               full(b'hdlr', 0, b'\0' * 4, b'soun', b'\0' * 12, b'SoundHandler\0'), minf)
    tkhd = full(b'tkhd', 3, struct.pack('>IIIII', 0, 0, 1, 0, total), b'\0' * 8,
                struct.pack('>HHHH', 0, 0, 0x0100, 0), MATRIX, b'\0' * 8)
    mvhd = full(b'mvhd', 0, struct.pack('>IIIIIH', 0, 0, ts, total, 0x10000, 0x0100), b'\0' * 10,
                MATRIX, b'\0' * 24, struct.pack('>I', 2))
    return box(b'moov', mvhd, box(b'trak', tkhd, mdia), udta)






# ---------------------------------------------------------------- video: fMP4 stream -> Annex-B + MGYI

class AnnexB:
    """Length-prefixed NALs -> Annex-B, with SPS/PPS before IDRs: byte-for-byte ffmpeg's h264_mp4toannexb."""

    def __init__(self, avcc):
        self.ls = (avcc[4] & 3) + 1
        i, sps, pps = 6, [], []
        for _ in range(avcc[5] & 31):
            n = struct.unpack_from('>H', avcc, i)[0]
            sps.append(avcc[i + 2:i + 2 + n])
            i += 2 + n
        for _ in range(avcc[i]):
            n = struct.unpack_from('>H', avcc, i + 1)[0]
            pps.append(avcc[i + 3:i + 3 + n])
            i += 2 + n
        if not sps or not pps:
            raise ValueError('avcC without SPS/PPS')
        self.sps = b''.join(b'\0\0\0\1' + x for x in sps)
        self.pps = b''.join(b'\0\0\0\1' + x for x in pps)
        self.new_idr, self.sps_seen, self.pps_seen = True, False, False

    def convert(self, data):
        out, i, ls = bytearray(), 0, self.ls
        while i + ls <= len(data):
            n = int.from_bytes(data[i:i + ls], 'big')
            nal = data[i + ls:i + ls + n]
            i += ls + n
            if not nal:
                continue
            t = nal[0] & 31
            if t == 7:
                self.sps_seen = self.new_idr = True
            elif t == 8:
                self.pps_seen = self.new_idr = True
                if not self.sps_seen:
                    out += self.sps
                    self.sps_seen = True
            if not self.new_idr and t == 5 and len(nal) > 1 and nal[1] & 0x80:
                self.new_idr = True
            if self.new_idr and t == 5 and not self.sps_seen and not self.pps_seen:
                out += self.sps + self.pps
                self.new_idr = False
            elif self.new_idr and t == 5 and self.sps_seen and not self.pps_seen:
                out += self.pps
            out += (b'\0\0\0\1' if not out or t in (7, 8) else b'\0\0\1') + nal
            if not self.new_idr and t == 1:
                self.new_idr, self.sps_seen, self.pps_seen = True, False, False
        return bytes(out)


def read_box(f):
    """(type, whole box bytes) from a stream, None at a clean EOF."""
    h = f.read(8)
    if not h:
        return None
    if len(h) < 8:
        raise ValueError('video: truncated')
    size, t = struct.unpack('>I4s', h)
    if size == 1:
        x = f.read(8)
        h += x
        size = struct.unpack('>Q', x)[0]
    if size == 0:
        body = f.read()
    else:
        if size < len(h):
            raise ValueError(f'video: bad {t!r} box')
        body = f.read(size - len(h))
        if len(body) != size - len(h):
            raise ValueError('video: truncated')
    return t, h + body


def write_flat_m4a(raw, dst, ts, stsd, durs, sizes, chunks, udta=b''):
    """a plain MP4 (ftyp, moov, mdat) of the samples in raw, which holds them in order; chunks: (offset, count) runs,
    as flatten_m4a writes it"""
    ftyp = box(b'ftyp', b'M4A ', struct.pack('>I', 0x200), b'M4A isomiso2')
    n = len(chunks)
    head = len(ftyp) + len(flat_moov(ts, stsd, durs, sizes, chunks, [0] * n, udta)) + 8
    offsets, o, i = [], head, 0
    for _, k in chunks:
        offsets.append(o)
        o += sum(sizes[i:i + k])
        i += k
    moov = flat_moov(ts, stsd, durs, sizes, chunks, offsets, udta)
    if o - head + 8 > 0xffffffff:
        raise ValueError('audio: over 4 GB')
    with open(dst, 'wb') as g, open(raw, 'rb') as f:
        g.write(ftyp + moov + struct.pack('>I4s', o - head + 8, b'mdat'))
        shutil.copyfileobj(f, g)


def demux_video(f, d, duration_s, on_progress, trim=None, base=None, sound=False):
    """Stream fMP4 from f into d/video.h264.part + d/index.bin. Returns (frames, bytes, max_ms).
    trim (a Trimmer): told every keyframe, and called after each write to punch what has played.
    base: the time base, when f starts mid-file (stream_layout's): the index then says the same ms as from 0.
    sound: the stream's sound track ('soun', in the same fMP4 as the picture) is written as d/audio.m4a too (a plain
    MP4, moov first). Without it the sound track is skipped. Any other track is refused."""
    vfd = os.open(os.path.join(d, 'video.h264.part'), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
    ifd = os.open(os.path.join(d, 'index.bin'), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
    apart = os.path.join(d, 'audio.raw.part')
    afd = None
    at, conv, tk, sk, pos, count, max_ms, dts, adts, moof, hdr = 0, None, None, None, 0, 0, 0, 0, 0, None, False
    asizes, adurs, achunks, apos = [], [], [], 0
    try:
        while (bx := read_box(f)) is not None:
            t, b = bx
            if t == b'moov':
                trks = tracks_info(b)
                vids = [x for x in trks if x['handler'] == b'vide']
                snds = [x for x in trks if x['handler'] == b'soun']
                if len(vids) != 1 or len(vids) + len(snds) != len(trks):
                    raise ValueError('video: one video track (and its sound) only')
                tk = vids[0]
                if tk['samples']:
                    raise ValueError('video: not fragmented')
                ds, _ = tk['stsd_at']
                etype = b[ds + 12:ds + 16]  # first sample entry: stsd payload + 8, its payload + 16
                if etype not in (b'avc1', b'avc3'):
                    raise ValueError(f'video: {etype!r}, not avc1')
                es, ee = ds + 16, ds + 8 + struct.unpack_from('>I', b, ds + 8)[0]
                w, h = struct.unpack_from('>HH', b, es + 24)
                cs, _ = kid(b, es + 78, ee, b'avcC')
                conv = AnnexB(b[cs:])
                if sound and snds:
                    sk = snds[0]
                    afd = os.open(apart, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
            elif t == b'moof':
                if conv is None:
                    raise ValueError('video: moof before moov')
                moof = (at, b)
            elif t == b'mdat' and moof:
                m_at, mb = moof
                moof = None
                samples, dts = parse_moof(mb, dts, tk['trex'], track=tk['id'])
                asamples, anext = [], adts
                if sk is not None:
                    asamples, anext = parse_moof(mb, adts, sk['trex'], track=sk['id'])
                if not samples and not asamples:
                    at += len(b)
                    continue
                data_at = at + (16 if struct.unpack_from('>I', b)[0] == 1 else 8)
                payload = memoryview(b)[data_at - at:]
                if base is None and samples:
                    base = min(s[2] + s[3] for s in samples)
                if samples:
                    if not hdr:
                        hdr = True
                        dur = (samples[1][2] - samples[0][2]) if len(samples) > 1 else (tk['trex'][0] or 1)
                        fps = Fraction(tk['ts'], dur).limit_denominator(1001)
                        os.write(ifd, HDR.pack(b'MGYI', 1, w, h, fps.numerator, fps.denominator, 0, bytes(4)))
                    vbuf, ibuf = [], []
                    for off, sz, sdts, cto, sf in samples:
                        o = m_at + off - data_at
                        if o < 0 or o + sz > len(payload):
                            raise ValueError('video: sample outside mdat')
                        au = conv.convert(payload[o:o + sz])
                        key = is_key(sf)
                        if count == 0 and not key:
                            raise ValueError('video: first sample is not a keyframe')
                        ms = max(0, round((sdts + cto - base) * 1000 / tk['ts']))
                        max_ms = max(max_ms, ms)
                        vbuf.append(au)
                        ibuf.append(REC.pack(ms, pos, len(au), key))
                        if trim is not None and key:
                            trim.key(ms, pos)
                        pos += len(au)
                        count += 1
                    # order matters to the reader: bytes, then their records, then the count
                    os.write(vfd, b''.join(vbuf))
                    os.write(ifd, b''.join(ibuf))
                    os.pwrite(ifd, struct.pack('<I', count), 16)
                    on_progress(max_ms, count, pos)
                    if trim is not None:
                        trim.after_write(vfd)
                if asamples:
                    abuf = []
                    for i, (off, sz, sdts, _, _) in enumerate(asamples):
                        o = m_at + off - data_at
                        if o < 0 or o + sz > len(payload):
                            raise ValueError('audio: sample outside mdat')
                        abuf.append(bytes(payload[o:o + sz]))
                        asizes.append(sz)
                        adurs.append((asamples[i + 1][2] if i + 1 < len(asamples) else anext) - sdts)
                    os.write(afd, b''.join(abuf))
                    achunks.append([apos, len(asamples)])
                    apos += sum(len(x) for x in abuf)
                    adts = anext
            at += len(b)
    finally:
        os.close(vfd)
        os.close(ifd)
        if afd is not None:
            os.close(afd)
    if not count:
        raise ValueError('video: no frames')
    os.replace(os.path.join(d, 'video.h264.part'), os.path.join(d, 'video.h264'))
    if sk is not None:
        if asizes:
            write_flat_m4a(apart, os.path.join(d, 'audio.m4a.part'), sk['ts'], sk['stsd'], adurs, asizes, achunks)
            os.replace(os.path.join(d, 'audio.m4a.part'), os.path.join(d, 'audio.m4a'))
        try:
            os.remove(apart)
        except OSError:
            pass
    return count, pos, max_ms


# ---------------------------------------------------------------- video: WebM (Matroska) stream -> VP9 frames + MGYI

SEGMENT, CLUSTER, INFO, TRACKS = 0x18538067, 0x1F43B675, 0x1549A966, 0x1654AE6B
SIMPLEBLOCK, BLOCKGROUP, BLOCK, REFBLOCK, TIMECODE = 0xA3, 0xA0, 0xA1, 0xFB, 0xE7














SEEKHEAD, CUES = 0x114D9B74, 0x1C53BB6B




# ---------------------------------------------------------------- fetch













# visionos: avc1 https + AAC 140, no PO token, no JS solve, no tv_samsung ad wait (5 s); measured 2026-11-03


































# ---------------------------------------------------------------- m3u8 (VOD fMP4) -> video.h264 + index.bin (step 3)
# hls <id> <dir> --m3u8 <playlist>: the playlist text the daemon saved for a library item (library/<id>/playlist.m3u8).
# The init segment (EXT-X-MAP) and the media segments are read in order as one fMP4 stream, so demux_video does the
# rest. The same rules as the daemon's m3u8.js: VOD only (EXT-X-ENDLIST), no encryption (EXT-X-KEY METHOD=NONE only),
# absolute https URLs. One segment in memory at a time. A segment is tried a few times; a 4xx answer is not retried.

HLS_MAX_BYTES = 1 << 20       # the playlist text
HLS_MAX_SEGMENTS = 20000
HLS_SEGMENT_MAX = 64 << 20    # one fetched segment, bytes
HLS_TRIES = 3
HLS_BACKOFF = (1, 3)          # s between the tries


class HlsRefused(Exception):
    """the playlist is not one we read: code is 'unsupported' or 'encrypted'"""

    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code


def _attr(line, name):
    """an attribute value, quoted or bare"""
    m = re.search(name + r'=(?:"([^"]*)"|([^,\s]*))', line)
    if not m:
        return None
    return m.group(1) if m.group(1) is not None else m.group(2)


def _https(u, what):
    p = urllib.parse.urlsplit(u)
    if p.scheme != 'https' or not p.netloc:
        raise HlsRefused('unsupported', f'{what}: an absolute https URL is required')
    return u


def parse_vod_m3u8(text):
    """{'init': url or None, 'segments': [(url, seconds)], 'duration_ms': n} from the playlist text; HlsRefused when it
    is not one this reads (live, encrypted, relative or plain-http URLs). No init (no EXT-X-MAP): MPEG-TS segments."""
    if len(text.encode('utf-8')) > HLS_MAX_BYTES:
        raise HlsRefused('unsupported', 'playlist: too big')
    lines = [x.strip() for x in text.replace('\r\n', '\n').replace('\r', '\n').split('\n')]
    lines = [x for x in lines if x]
    if not lines or lines[0] != '#EXTM3U':
        raise HlsRefused('unsupported', 'not an m3u8 playlist')
    init, pending, endlist, dur_ms, segs = None, None, False, 0, []
    for line in lines:
        if line.startswith('#EXT-X-KEY:'):
            method = _attr(line, 'METHOD')
            if method != 'NONE':
                raise HlsRefused('encrypted', f'encrypted segments ({method or "no METHOD"}) are not supported')
        elif line.startswith('#EXT-X-MAP:'):
            uri = _attr(line, 'URI')
            if not uri:
                raise HlsRefused('unsupported', 'EXT-X-MAP without URI')
            init = _https(uri, 'init segment')
        elif line.startswith('#EXTINF:'):
            try:
                d = float(line[8:].split(',')[0])
            except ValueError:
                d = 0.0
            if not d > 0:
                raise HlsRefused('unsupported', 'bad EXTINF duration')
            pending = d
        elif line == '#EXT-X-ENDLIST':
            endlist = True
        elif not line.startswith('#'):
            if pending is None:
                raise HlsRefused('unsupported', 'segment without EXTINF')
            segs.append((_https(line, 'segment'), pending))
            dur_ms += round(pending * 1000)
            pending = None
            if len(segs) > HLS_MAX_SEGMENTS:
                raise HlsRefused('unsupported', 'too many segments')
    if not endlist:
        raise HlsRefused('unsupported', 'live playlist (no EXT-X-ENDLIST): VOD only')
    if not segs:
        raise HlsRefused('unsupported', 'no segments')
    return {'init': init, 'segments': segs, 'duration_ms': dur_ms}


def hls_get(url, timeout=20):
    """one segment's bytes. A 4xx is the answer (HTTPStatus, not retried); a network error or 5xx is tried again."""
    last = None
    for k in range(HLS_TRIES):
        if k:
            time.sleep(HLS_BACKOFF[min(k - 1, len(HLS_BACKOFF) - 1)])
        try:
            # 0.1.9: the token goes only to the library server's own origin, never to segment CDN hosts
            # 0.1.10: the segment CDN (Cloudflare) answers 403 to the default Python-urllib agent, so send a browser agent
            hdrs = {'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'}
            tok = os.environ.get('MGU_LIB_TOKEN', '')
            org = os.environ.get('MGU_LIB_ORIGIN', '')
            if tok and org and urllib.parse.urlsplit(url)[:2] == urllib.parse.urlsplit(org)[:2]:
                hdrs['X-Api-Token'] = tok
            with urllib.request.urlopen(urllib.request.Request(url, headers=hdrs), timeout=timeout, context=tls_ctx()) as r:
                data = r.read(HLS_SEGMENT_MAX + 1)
            if len(data) > HLS_SEGMENT_MAX:
                raise OSError('segment too big')
            if not data:
                raise OSError('empty segment')
            return data
        except urllib.error.HTTPError as e:
            if 400 <= e.code < 500:
                raise HTTPStatus(e.code)
            last = e
        except (OSError, ValueError) as e:
            last = e
            emit(ev='note', msg=f'segment try {k + 1} of {HLS_TRIES} failed ({url[-40:]}): {e}')   # 0.1.71: silent before
    raise OSError(f'segment: {last}')


class SegmentStream:
    """The init segment, then each media segment in order, as one stream for demux_video. A segment is fetched when
    the reader reaches it; the buffer holds the segment being read and nothing more."""

    def __init__(self, init, urls, get):
        self.buf, self.pos = init, 0
        self.urls, self.i, self.get = urls, 0, get

    def _more(self):
        if self.i >= len(self.urls):
            return False
        chunk = self.get(self.urls[self.i])
        self.i += 1
        self.buf = self.buf[self.pos:] + chunk
        self.pos = 0
        return True

    def read(self, n=-1):
        if n is None or n < 0:
            while self._more():
                pass
            out, self.buf, self.pos = self.buf[self.pos:], b'', 0
            return out
        while len(self.buf) - self.pos < n and self._more():
            pass
        out = self.buf[self.pos:self.pos + n]
        self.pos += len(out)
        return out


def _init_tracks(init):
    """the tracks of an init segment's moov (tracks_info); ValueError when it has no moov"""
    for t, s, e in boxes(init):
        if t == b'moov':
            return tracks_info(init[s - 8:e])
    raise ValueError('video: no moov in the init segment')


def hls_video(plist, d, get, on_progress, window=None, on_cut=None, on_length=None):
    """the picture and the sound of a parsed playlist into d/video.h264, d/index.bin and d/audio.m4a (demux_video);
    returns (frames, bytes, max_ms). Raises HlsRefused (a stream we do not read), HTTPStatus / OSError (the network),
    ValueError (the stream)."""
    if plist['init'] is None:
        return hls_ts_video(plist, d, get, on_progress, window, on_cut, on_length)
    init = get(plist['init'])
    trks = _init_tracks(init)
    if sum(1 for x in trks if x['handler'] == b'vide') != 1 or any(x['handler'] not in (b'vide', b'soun') for x in trks):
        raise HlsRefused('unsupported', 'one video track and its sound (soun) only')
    if not any(x['handler'] == b'soun' for x in trks):
        raise HlsRefused('unsupported', 'no sound track: the car plays the picture with audio.m4a')
    urls = [u for u, _ in plist['segments']]
    return demux_video(SegmentStream(init, urls, get), d, plist['duration_ms'] / 1000.0, on_progress, sound=True)


def hls(a):
    """`hls <id> <dir> --m3u8 <playlist> [--title T]`: the playlist's video into <dir> (video.h264, index.bin) and
    meta.json. Events as fetch: meta, video, done; an error ends it (fail)."""
    if not a.m3u8:
        fail('usage: hls <id> <dir> --m3u8 <playlist>')
    os.umask(0o022)
    install_dns(a.lease)
    try:
        with open(a.m3u8, 'rb') as f:
            text = f.read(HLS_MAX_BYTES + 1).decode('utf-8')
    except (OSError, UnicodeDecodeError) as e:
        fail(f'playlist: {e}')
    try:
        plist = parse_vod_m3u8(text)
    except HlsRefused as e:
        fail(f'{e.code}: {e}')
    dur_s = plist['duration_ms'] / 1000.0
    meta = {'id': a.id, 'title': a.title or '', 'channel': None, 'duration_s': dur_s, 'chapters': []}
    with open(os.path.join(a.dir, 'meta.json.tmp'), 'w') as f:
        json.dump(meta, f)
    os.replace(os.path.join(a.dir, 'meta.json.tmp'), os.path.join(a.dir, 'meta.json'))
    emit(ev='meta', title=meta['title'], duration_s=dur_s, chapters=[])
    tick = Throttle()

    def progress(ms, frames, nbytes):
        if tick():
            free = shutil.disk_usage(a.dir).free
            if free < MIN_FREE:
                fail(f'head unit storage almost full ({free >> 20} MiB free): video stopped')
            emit(ev='video', ms=ms, frames=frames, bytes=nbytes,
                 pct=min(100, round(ms * 100 / (dur_s * 1000))) if dur_s else 0)

    try:
        window = None
        if getattr(a, 'stream', None):   # 0.1.14: fetched as the playback position asks (anid.js's "pos <ms>" on stdin)
            window = Window(a.stream[0], a.stream[1])
            window.note = lambda msg: emit(ev='note', msg=msg)
            WATCH['window'] = window
            threading.Thread(target=watchdog, args=(threading.get_ident(),), daemon=True).start()
            window.listen(sys.stdin)
        def cut(e):   # 0.1.15: a sound chunk is ready (the daemon plays it; the first one is the head)
            if e['file'] == '000000.m4a':
                emit(ev='audio_head', ms=e['dur_ms'])
            emit(ev='chunk', file=e['file'], start_ms=e['start_ms'], dur_ms=e['dur_ms'], rec_end=e.get('rec_end', 0))
        last = {'ms': dur_s * 1000}
        def length(est_ms):   # 0.1.24: the length corrected as the picture is measured (about once a second of change)
            if abs(est_ms - last['ms']) >= 1000:
                last['ms'] = est_ms
                emit(ev='meta', title=meta['title'], duration_s=est_ms / 1000.0, chapters=[])
        if a.chunks:   # 0.1.25: chunk files (video/, audio/, chunks.json)
            def cut_chunk(e):
                if e['n'] == 0:
                    emit(ev='audio_head', ms=e['dur_ms'])
                emit(ev='chunk', file=e['file'], start_ms=e['start_ms'], dur_ms=e['dur_ms'], video=e['video'],
                     index=e['index'], n=e['n'])
            def plan_event(chunks):   # 0.1.32: the whole plan before the first segment (done false until each is cut)
                emit(ev='plan', chunks=[{'n': c['n'], 'file': c['file'], 'video': c['video'], 'index': c['index'],
                                         'start_ms': c['start_ms'], 'dur_ms': c['dur_ms'], 'done': c['done']} for c in chunks])
            _, ms, frames = hls_chunks(plist, a.chunk_dir or a.dir, hls_get, progress, cut_chunk, window, plan_event,
                                       scaler=a.scaler)
            nbytes = 0
        else:
            frames, nbytes, ms = hls_video(plist, a.dir, hls_get, progress, window, cut, length)
    except HlsRefused as e:
        fail(f'{e.code}: {e}')
    except HTTPStatus as e:
        fail(f'video: segment HTTP {e.code}')
    except (OSError, ValueError) as e:
        fail(f'video: {e}')
    # 0.1.24: the length is the picture's (the playlist's EXTINF can be ~5 % long): corrected when it differs
    if ms and abs(ms - dur_s * 1000) > 1000:
        emit(ev='meta', title=meta['title'], duration_s=ms / 1000.0, chapters=[])
    emit(ev='video', ms=ms, frames=frames, bytes=nbytes, pct=100)
    if os.path.exists(os.path.join(a.dir, 'audio', 'index.json')):   # chunks: the sound is all there (emitted as they came)
        n = 0
    else:
        try:
            n = os.path.getsize(os.path.join(a.dir, 'audio.m4a'))
        except OSError:
            fail('audio: no sound written')
    emit(ev='audio_ready', bytes=n)
    emit(ev='done')
    return 0


# ---------------------------------------------------------------- m3u8 of MPEG-TS segments -> video.h264 + index.bin + audio.m4a
# A playlist without EXT-X-MAP is MPEG-TS: each segment is a transport stream (PAT and PMT, then PES packets). The video
# PES is H.264 in Annex B already and is kept as it is (SPS and PPS go before an IDR that has none). The audio PES is AAC
# in ADTS: its raw frames are written as a plain MP4 (audio.m4a). Times are the PES PTS (90 kHz, unwrapped). The base is
# the first PES of either kind, so the video and the sound start at the same ms.

TS_SIZE = 188
CHUNK_MS = 20000         # 0.1.75: twenty seconds (was 30000 in 0.1.74, 60000 before); # 0.2.0 (was 12000); # 0.1.20: a sound chunk file (audio/NNNNNN.m4a) is cut about every this many ms of sound (was 6000)
TS_WAIT_MAX = 32 << 20   # video held while no sound has come (bytes): past it the stream has no sound we read
TS_CLOCK = 90000
TS_VIDEO, TS_AAC = 0x1B, 0x0F
TS_NO_HEADER = (0xBC, 0xBE, 0xBF, 0xF0, 0xF1, 0xFF, 0xF2, 0xF8)  # PES stream ids without the optional header
AAC_RATES = (96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350)
AAC_FRAME = 1024
H264_HIGH_PROFILES = (100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135)


def _pts(b):
    """a 33-bit PTS from its 5 PES bytes"""
    return ((b[0] >> 1) & 7) << 30 | b[1] << 22 | ((b[2] >> 1) & 0x7F) << 15 | b[3] << 7 | ((b[4] >> 1) & 0x7F)


class TsSplitter:
    """The PES packets of an MPEG-TS stream, fed a segment at a time. A PES is complete when the next one starts on its
    PID, or at flush: (kind, pts, payload) with kind TS_VIDEO or TS_AAC. The PAT and PMT name the first video and AAC
    PIDs; every other PID is skipped."""

    def __init__(self):
        self.pmt_pids = set()
        self.kinds = {}      # pid -> TS_VIDEO or TS_AAC
        self.open = {}       # pid -> [pts or None, bytearray] while a PES is being read
        self.last = {}       # pid -> the last raw 33-bit PTS
        self.wrap = {}       # pid -> ticks added for each wrap of the 33-bit clock
        self.out = []
        self.seg = 0        # 0.1.32: the segment being fed (the caller sets it): tags each PES with the segment it started in
        self.out_seg = []   # ... as take_seg() lists them, in the same order as take()

    def feed(self, data):
        mv = memoryview(data)
        for i in range(0, len(mv) - TS_SIZE + 1, TS_SIZE):
            p = mv[i:i + TS_SIZE]
            if p[0] != 0x47:
                raise ValueError('ts: no sync byte')
            pid = ((p[1] & 0x1F) << 8) | p[2]
            pusi = p[1] & 0x40
            afc = (p[3] >> 4) & 3
            if not (afc & 1):
                continue
            s = 5 + p[4] if afc & 2 else 4
            if s >= TS_SIZE:
                continue
            body = bytes(p[s:])
            if pid == 0:
                if pusi:
                    self._pat(body)
            elif pid in self.pmt_pids:
                if pusi:
                    self._pmt(body)
            elif pid in self.kinds:
                if pusi:
                    self._close(pid)
                    self._open(pid, body)
                elif self.open.get(pid) is not None:
                    self.open[pid][1] += body

    def flush(self):
        for pid in list(self.open):
            self._close(pid)

    def take(self):
        out, self.out = self.out, []
        return out

    def take_seg(self):
        segs, self.out_seg = self.out_seg, []
        return segs

    def _section(self, body, table_id):
        if not body or 1 + body[0] >= len(body):
            return None
        sec = body[1 + body[0]:]
        if len(sec) < 3 or sec[0] != table_id:
            return None
        return sec[:3 + (((sec[1] & 0x0F) << 8) | sec[2])]

    def _pat(self, body):
        sec = self._section(body, 0)
        if sec is None:
            return
        for i in range(8, len(sec) - 4, 4):
            if (sec[i] << 8) | sec[i + 1]:
                self.pmt_pids.add(((sec[i + 2] & 0x1F) << 8) | sec[i + 3])

    def _pmt(self, body):
        sec = self._section(body, 2)
        if sec is None or len(sec) < 12:
            return
        i, end = 12 + (((sec[10] & 0x0F) << 8) | sec[11]), len(sec) - 4
        while i + 5 <= end:
            st = sec[i]
            epid = ((sec[i + 1] & 0x1F) << 8) | sec[i + 2]
            if st in (TS_VIDEO, TS_AAC) and st not in self.kinds.values():
                self.kinds[epid] = st
            i += 5 + (((sec[i + 3] & 0x0F) << 8) | sec[i + 4])

    def _open(self, pid, body):
        self.open[pid] = None
        if len(body) < 9 or body[:3] != b'\0\0\1':
            return
        pts = None
        if body[3] in TS_NO_HEADER:
            at = 6
        else:
            at = 9 + body[8]
            if body[7] & 0x80:
                if len(body) < 14:
                    return
                pts = _pts(body[9:14])
        if at <= len(body) and pts is not None:
            self.open[pid] = [pts, bytearray(body[at:]), self.seg]

    def _close(self, pid):
        pes = self.open.pop(pid, None)
        if not pes or pes[0] is None:
            return
        raw = pes[0]
        last = self.last.get(pid)
        if last is not None and raw + (1 << 32) < last:
            self.wrap[pid] = self.wrap.get(pid, 0) + (1 << 33)
        self.last[pid] = raw
        self.out.append((self.kinds[pid], raw + self.wrap.get(pid, 0), bytes(pes[1])))
        self.out_seg.append(pes[2])


def annexb_nals(data):
    """(start, end) of each NAL unit's bytes (header byte first) in an Annex B buffer"""
    starts, i = [], data.find(b'\0\0\1')
    while i != -1:
        starts.append(i + 3)
        i = data.find(b'\0\0\1', i + 3)
    for k, s in enumerate(starts):
        e = starts[k + 1] - 3 if k + 1 < len(starts) else len(data)
        while e > s and data[e - 1] == 0:
            e -= 1
        yield s, e


class _Bits:
    """the bits of an RBSP, read MSB first (Exp-Golomb codes)"""

    def __init__(self, b):
        self.b, self.i = b, 0

    def u(self, n):
        v = 0
        for _ in range(n):
            byte = self.i >> 3
            if byte >= len(self.b):
                raise ValueError('sps: too short')
            v = (v << 1) | ((self.b[byte] >> (7 - (self.i & 7))) & 1)
            self.i += 1
        return v

    def ue(self):
        z = 0
        while self.u(1) == 0:
            z += 1
            if z > 31:
                raise ValueError('sps: bad code')
        return (1 << z) - 1 + self.u(z)

    def se(self):
        k = self.ue()
        return (k + 1) // 2 if k & 1 else -(k // 2)


def _skip_scaling(r, size):
    last = nxt = 8
    for _ in range(size):
        if nxt:
            nxt = (last + r.se() + 256) % 256
        if nxt:
            last = nxt


def sps_size(nal):
    """(width, height) of an H.264 SPS NAL unit (its header byte first), cropping applied"""
    r = _Bits(bytes(nal[1:]).replace(b'\0\0\3', b'\0\0'))
    profile = r.u(8)
    r.u(16)
    r.ue()
    chroma = 1
    if profile in H264_HIGH_PROFILES:
        chroma = r.ue()
        if chroma == 3:
            r.u(1)
        r.ue()
        r.ue()
        r.u(1)
        if r.u(1):
            for k in range(8 if chroma != 3 else 12):
                if r.u(1):
                    _skip_scaling(r, 16 if k < 6 else 64)
    r.ue()
    poc = r.ue()
    if poc == 0:
        r.ue()
    elif poc == 1:
        r.u(1)
        r.se()
        r.se()
        for _ in range(r.ue()):
            r.se()
    r.ue()
    r.u(1)
    w = (r.ue() + 1) * 16
    h_map = r.ue() + 1
    fmo = r.u(1)
    if not fmo:
        r.u(1)
    r.u(1)
    cl = cr = ct = cb = 0
    if r.u(1):
        cl, cr, ct, cb = r.ue(), r.ue(), r.ue(), r.ue()
    sub_w = 2 if chroma in (1, 2) else 1
    sub_h = 2 if chroma == 1 else 1
    return w - (cl + cr) * sub_w, h_map * 16 * (2 - fmo) - (ct + cb) * sub_h * (2 - fmo)


class TsVideo:
    """The H.264 access units of the video PES, in stream order, into video.h264 and index.bin (records as
    demux_video writes them). Frames before the first IDR are dropped: they cannot be decoded."""

    def __init__(self, vfd, ifd):
        self.vfd, self.ifd = vfd, ifd
        self.base = None
        self.sps = self.pps = None
        self.w = self.h = 0
        self.count = self.pos = self.max_ms = 0
        self.ticks = []
        self.pend = []        # 0.1.20: access units waiting for their sound chunk (ms, bytes, key), in stream order
        self.started = False
        os.write(ifd, HDR.pack(b'MGYI', 1, 0, 0, 0, 0, 0, bytes(4)))

    def au(self, pts, data):
        nals = [(s, e) for s, e in annexb_nals(data) if e > s]
        types = [data[s] & 31 for s, _ in nals]
        key = 5 in types
        if 7 in types:
            s, e = nals[types.index(7)]
            self.sps = b'\0\0\0\1' + bytes(data[s:e])
            if not self.w:
                self.w, self.h = sps_size(data[s:e])
        if 8 in types:
            s, e = nals[types.index(8)]
            self.pps = b'\0\0\0\1' + bytes(data[s:e])
        if not self.started and not key:
            return
        self.started = True
        out = bytes(data)
        if key and 7 not in types and 8 not in types and self.sps and self.pps:
            out = self.sps + self.pps + out
        ms = max(0, round((pts - self.base) * 1000 / TS_CLOCK))
        self.pend.append((ms, out, key))   # 0.1.20: written by flush(), when the sound up to ms exists
        if len(self.ticks) < 60:
            self.ticks.append(pts)

    def flush(self, upto_ms):
        """0.1.20: the waiting access units before upto_ms go to video.h264 and index.bin (the sound chunk that
        covers them is cut). The player's picture is never ahead of its sound."""
        n = 0
        while n < len(self.pend) and self.pend[n][0] < upto_ms:
            ms, out, key = self.pend[n]
            n += 1
            self.max_ms = max(self.max_ms, ms)
            os.write(self.vfd, out)
            os.write(self.ifd, REC.pack(ms, self.pos, len(out), key))
            self.pos += len(out)
            self.count += 1
        del self.pend[:n]

    def fps(self):
        t = sorted(set(self.ticks))
        d = min((b - a for a, b in zip(t, t[1:])), default=0)
        return Fraction(TS_CLOCK, d).limit_denominator(1001) if d > 0 else Fraction(25, 1)

    def header(self):
        if self.count:
            fps = self.fps()
            os.pwrite(self.ifd, HDR.pack(b'MGYI', 1, self.w, self.h, fps.numerator, fps.denominator, self.count,
                                         bytes(4)), 0)


def aac_stsd(rate, ch, aot, sfi):
    """the stsd box of an mp4a track: AAC-LC (or the profile in ADTS) at rate, with its AudioSpecificConfig"""
    asc = ((aot << 11) | (sfi << 7) | (ch << 3)).to_bytes(2, 'big')
    dsi = b'\x05' + bytes([len(asc)]) + asc
    dcd = b'\x04' + bytes([13 + len(dsi)]) + b'\x40\x15' + bytes(11) + dsi
    sl = b'\x06\x01\x02'
    es = b'\x03' + bytes([3 + len(dcd) + len(sl)]) + bytes(3) + dcd + sl
    mp4a = box(b'mp4a', bytes(6), struct.pack('>H', 1), bytes(8), struct.pack('>HHHH', ch, 16, 0, 0),
               struct.pack('>I', min(rate, 0xFFFF) << 16), full(b'esds', 0, es))
    return full(b'stsd', 0, struct.pack('>I', 1), mp4a)


class TsAudio:
    """The AAC frames of the audio PES, ADTS headers stripped, into a raw file with their sizes and runs (the input of
    write_flat_m4a). Frames before the base are dropped.
    0.1.12: also cut into small playable files audio/NNNNNN.m4a (chunk_dir, about CHUNK_MS each, each on its own clock
    from 0), listed in audio/index.json with start_ms (on the video's clock) and dur_ms: the car switches between them."""

    def __init__(self, path, chunk_dir=None, on_cut=None):
        # 0.1.15: with chunk_dir the sound is only kept as chunks (no whole raw file, no whole audio.m4a)
        self.f = None if chunk_dir else open(path, 'wb')
        self.on_cut = on_cut
        self.base = None
        self.rate = self.ch = self.aot = self.sfi = None
        self.sizes, self.durs, self.chunks, self.pos = [], [], [], 0
        self.cdir = chunk_dir
        self.index = []
        if chunk_dir:
            os.makedirs(chunk_dir, exist_ok=True)
            self.cf = open(os.path.join(chunk_dir, 'chunk.raw.part'), 'wb')
            self.csizes, self.cdurs, self.cchunks, self.cpos, self.cfirst = [], [], [], 0, None

    def pes(self, pts, data):
        n, i, frames = len(data), 0, []
        while i + 7 <= n:
            if data[i] != 0xFF or (data[i + 1] & 0xF0) != 0xF0:
                i += 1
                continue
            hdr = 7 if data[i + 1] & 1 else 9
            ln = ((data[i + 3] & 3) << 11) | (data[i + 4] << 3) | (data[i + 5] >> 5)
            if ln < hdr or i + ln > n:
                break
            sfi = (data[i + 2] >> 2) & 0xF
            if sfi >= len(AAC_RATES):
                raise ValueError('audio: bad ADTS sampling index')
            if self.rate is None:
                self.rate = AAC_RATES[sfi]
                self.aot = ((data[i + 2] >> 6) & 3) + 1
                self.sfi = sfi
                self.ch = max(1, ((data[i + 2] & 1) << 2) | (data[i + 3] >> 6))
            frames.append((i + hdr, i + ln))
            i += ln
        start, cnt, cstart = self.pos, 0, self.cpos
        for k, (a, b) in enumerate(frames):
            fpts = pts + k * AAC_FRAME * TS_CLOCK // self.rate
            if self.base is None or fpts < self.base:
                continue
            if self.f:
                self.f.write(bytes(data[a:b]))
            self.sizes.append(b - a)
            self.durs.append(AAC_FRAME)
            self.pos += b - a
            cnt += 1
            if self.cdir:
                if self.cfirst is None:
                    self.cfirst = fpts - self.base
                self.cf.write(bytes(data[a:b]))
                self.csizes.append(b - a)
                self.cdurs.append(AAC_FRAME)
                self.cpos += b - a
        if cnt:
            self.chunks.append((start, cnt))
            if self.cdir:
                self.cchunks.append((cstart, cnt))

    def chunk_ms(self):
        return len(self.cdurs) * AAC_FRAME * 1000 // self.rate if self.cdurs and self.rate else 0

    def cut(self):
        """the frames collected since the last cut -> audio/NNNNNN.m4a (written whole, then renamed), listed in index.json"""
        if not self.cdir or not self.cdurs:
            return
        self.cf.close()
        raw = os.path.join(self.cdir, 'chunk.raw.part')
        name = '%06d.m4a' % len(self.index)
        dst = os.path.join(self.cdir, name)
        write_flat_m4a(raw, dst + '.part', self.rate, aac_stsd(self.rate, self.ch, self.aot, self.sfi),
                       self.cdurs, self.csizes, self.cchunks)
        os.replace(dst + '.part', dst)
        self.index.append({'file': name, 'start_ms': self.cfirst * 1000 // TS_CLOCK, 'dur_ms': self.chunk_ms()})
        tmp = os.path.join(self.cdir, 'index.json.part')
        with open(tmp, 'w') as g:
            json.dump({'chunks': self.index}, g)
        os.replace(tmp, os.path.join(self.cdir, 'index.json'))
        if self.on_cut:
            self.on_cut(self.index[-1])
        self.cf = open(raw, 'wb')
        self.csizes, self.cdurs, self.cchunks, self.cpos, self.cfirst = [], [], [], 0, None

    def close(self):
        if self.f and not self.f.closed:
            self.f.close()
        if self.cdir and not self.cf.closed:
            self.cf.close()
            try:
                os.remove(os.path.join(self.cdir, 'chunk.raw.part'))   # the last cut's empty leftover
            except OSError:
                pass


def hls_ts_video(plist, d, get, on_progress, window=None, on_cut=None, on_length=None):
    """the video and the sound of a playlist of MPEG-TS segments into d/video.h264, d/index.bin and d/audio.m4a;
    returns (frames, bytes, max_ms). Raises HlsRefused (no sound track), HTTPStatus / OSError (the network), ValueError
    (the stream)."""
    # 0.1.15: the picture is written as video.h264 itself (the player reads it while it grows; index.bin says where)
    vpart = os.path.join(d, 'video.h264')
    apart = os.path.join(d, 'audio.raw.part')
    vfd = os.open(vpart, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
    ifd = os.open(os.path.join(d, 'index.bin'), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
    vid = TsVideo(vfd, ifd)

    def gate(entry):   # 0.1.20: the picture up to a sound chunk's end is written when that chunk exists
        vid.flush(entry['start_ms'] + entry['dur_ms'])
        entry['rec_end'] = vid.count   # 0.1.24: the chunk's end as a count of picture records (what anidec reports against)
        if on_cut:
            on_cut(entry)
    aud = TsAudio(apart, os.path.join(d, 'audio'), gate)
    split = TsSplitter()
    waiting, waiting_bytes, base = [], 0, None
    # 0.1.14: --stream: a segment is fetched only while the window has room ahead of the playback position (the same
    # Window as the YouTube stream); window.fetched moves to each segment's end on the video's clock (from 0)
    # 0.1.24: the window's clock is the picture's own (the frames written, ms from the stream's PTS), not the playlist's
    # EXTINF sum: a playlist's EXTINF can run ~5 % long (a 120 s video listed as 127 s), which would put the window ahead
    # of what is written and stop the fetch short of the playback position

    def route(kind, pts, payload):
        if kind == TS_VIDEO:
            vid.au(pts, payload)
        else:
            aud.pes(pts, payload)

    try:
        urls = [u for u, _ in plist['segments']]
        for k, url in enumerate(urls):
            last = k == len(urls) - 1
            if window is not None:
                window.wait_room(lambda: True)
            split.feed(get(url))
            if last:
                split.flush()
            done = split.take()
            if base is None:
                waiting += done
                waiting_bytes += sum(len(x[2]) for x in done)
                kinds = {x[0] for x in waiting}
                if TS_AAC not in kinds and waiting_bytes > TS_WAIT_MAX:
                    raise HlsRefused('unsupported', 'no sound track: the car plays the picture with audio.m4a')
                if last or (TS_VIDEO in kinds and TS_AAC in kinds):
                    if not waiting:
                        raise ValueError('ts: no PES')
                    base = min(x[1] for x in waiting)
                    vid.base = aud.base = base
                    for kind, pts, payload in waiting:
                        route(kind, pts, payload)
                    waiting = []
            else:
                for kind, pts, payload in done:
                    route(kind, pts, payload)
            vid.header()
            if aud.base is not None and aud.chunk_ms() >= CHUNK_MS:
                aud.cut()
            if window is not None:
                window.fetched = vid.max_ms   # written frames only (the gate's own clock): never ahead of what is there
            on_progress(vid.max_ms, vid.count, vid.pos)
            if on_length is not None:
                # 0.1.24: the length as the picture measures it so far: the playlist's EXTINF of the segments so far, scaled
                # to the picture's time for them; the rest of the playlist keeps its EXTINF, scaled the same way
                have = sum(dur for _, dur in plist['segments'][:k + 1])
                total = sum(dur for _, dur in plist['segments'])
                seen = max([vid.max_ms] + [ms for ms, _, _ in vid.pend])
                if have > 0 and seen > 0:
                    on_length(seen * total / have)   # ms: the picture's ms scaled by the playlist's seconds ratio
        if base is None:
            raise ValueError('ts: no PES')
        vid.flush(float('inf'))   # the picture to its end (no more sound is coming): before the last chunk, so its rec_end is all of it
        aud.cut()
        vid.header()
    finally:
        os.close(vfd)
        os.close(ifd)
        aud.close()
    if vid.count == 0:
        raise ValueError('video: no frames')
    # the real end: the last frame's start plus one frame (the playlist's EXTINF sum is not it)
    fr = vid.fps()
    vid.max_ms += round(1000 * fr.denominator / fr.numerator) if fr else 0
    if aud.rate is None or not aud.sizes:
        raise HlsRefused('unsupported', 'no sound track: the car plays the picture with audio.m4a')
    if not aud.cdir:   # 0.1.15: the chunks (audio/) are the sound; the whole audio.m4a only without them
        stsd = aac_stsd(aud.rate, aud.ch, aud.aot, aud.sfi)
        write_flat_m4a(apart, os.path.join(d, 'audio.m4a.part'), aud.rate, stsd, aud.durs, aud.sizes, aud.chunks)
        os.replace(os.path.join(d, 'audio.m4a.part'), os.path.join(d, 'audio.m4a'))
        os.remove(apart)
    return vid.count, vid.pos, vid.max_ms


# ---------------------------------------------------------------- 0.1.25: chunk files (video, index, sound)
# A chunk runs from one keyframe to the next keyframe once at least CHUNK_MS have passed: its picture is
# video/NNNNNN.h264 (decodable from its first byte: it starts on an IDR), its records video/NNNNNN.idx (the MGYI index
# of that file, ms on the video's clock), its sound audio/NNNNNN.m4a (the AAC frames whose time is in the chunk). The
# table (chunks.json) lists them; the daemon switches between them, never on a clock.
def write_table(d, chunks, complete):
    """chunks.json: {"complete", "chunks": [{n, video, index, audio, file, start_ms, end_ms, dur_ms, frames, rec_end}]}.
    Written as each chunk is cut (complete false) and once more at the end (complete true). rec_end: the picture records
    up to the chunk's end (anidec's count). Atomic: the .part is renamed."""
    p = os.path.join(d, 'chunks.json')
    with open(p + '.part', 'w') as f:
        json.dump({'complete': complete, 'chunks': chunks}, f)
    os.replace(p + '.part', p)


def plan_chunks(plist):
    """0.1.32: the chunk plan from the playlist's EXTINF alone, before any segment is fetched. Consecutive segments are
    grouped: a chunk ends at the segment that takes it to CHUNK_MS or more, so it starts at a segment, which is a keyframe
    (HLS authoring rule; checked when it is cut). Returns [{n, seg_start, seg_end, p_start, p_dur}]: segment indexes (seg_end
    exclusive) and the planned start and length in ms as EXTINF says them (about 5 % long: corrected as the chunks are cut)."""
    plan, start, acc, t = [], 0, 0, 0
    secs = [s for _, s in plist['segments']]
    for k, s in enumerate(secs):
        acc += round(s * 1000)
        if acc >= CHUNK_MS or k == len(secs) - 1:
            plan.append({'n': len(plan), 'seg_start': start, 'seg_end': k + 1, 'p_start': t, 'p_dur': acc})
            t += acc
            start, acc = k + 1, 0
    return plan


def plan_index_at(plan, ms):
    """0.1.32: the planned chunk that holds ms (the last one past the end)"""
    for p in plan:
        if ms < p['p_start'] + p['p_dur']:
            return p['n']
    return plan[-1]['n']


class SeekMoved(Exception):
    """0.1.55: a seek to a chunk not yet fetched came while a chunk was being transcoded: that work is dropped"""


def scale_chunk(scaler, vpath, ipath, cancel=None):
    """0.2.0: rideani-aniscaler (MSDK decode, 480p, 800 kbit/s encode) replaces the chunk's picture and index in place. Both
    files are in the chunk's folder (the RAM disk). Returns the new picture's record count (the index's)."""
    vo, io_ = vpath + '.s', ipath + '.s'
    p = subprocess.Popen([scaler, vpath, ipath, vo, io_, '--h', '480', '--kbps', '800'],
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    t0 = time.monotonic()
    while True:
        try:
            _, err = p.communicate(timeout=0.2)
            break
        except subprocess.TimeoutExpired:
            if cancel is not None and cancel():   # 0.1.55: the seek's chunk is not this one: stop here
                p.kill()
                p.communicate()
                for x in (vo, io_):
                    try:
                        os.remove(x)
                    except OSError:
                        pass
                raise SeekMoved()
            if time.monotonic() - t0 > 900:
                p.kill()
                p.communicate()
                raise RuntimeError('rideani-aniscaler: timed out')
    if p.returncode != 0:
        raise RuntimeError('rideani-aniscaler: ' + (err or '').strip()[-300:])
    os.replace(vo, vpath)
    os.replace(io_, ipath)
    with open(ipath, 'rb') as f:
        head = f.read(32)
    return struct.unpack_from('<I', head, 16)[0]


def hls_chunks(plist, d, get, on_progress, on_cut, window=None, on_plan=None, scaler=None):
    """the playlist's MPEG-TS segments into chunk files under d; on_cut(entry) per chunk, as it is cut.
    0.1.32: the whole plan (plan_chunks: every chunk's files and planned times, done false) is written to chunks.json and
    passed to on_plan before the first segment; a chunk is cut at its planned segment's first keyframe and marked done
    (its real times, rec_end and sound) as it is written. Later chunks' planned times follow the real length so far.
    A "seek <ms>" line (window.jump, chunk mode) moves the fetch to the chunk holding ms when that one is not done: what
    was collected for the chunk before is dropped, the fetch runs on from that chunk's first segment. After the last
    segment, the chunks still not done are fetched (the first of them first).
    window (--stream): a segment is fetched only while the window has room ahead of the playback position (the picture's
    time written so far is window.fetched). 0.1.26.
    Returns (chunks, end_ms, frames). Raises HlsRefused / HTTPStatus / OSError / ValueError as hls_ts_video does."""
    os.makedirs(os.path.join(d, 'video'), exist_ok=True)
    os.makedirs(os.path.join(d, 'audio'), exist_ok=True)
    devnull = os.open(os.devnull, os.O_WRONLY)
    vid = TsVideo(devnull, devnull)   # only its access-unit collection (pend) is used here
    split = TsSplitter()
    plan = plan_chunks(plist)
    chunks = [{'n': p['n'], 'video': 'video/%06d.h264' % p['n'], 'index': 'video/%06d.idx' % p['n'],
               'audio': 'audio/%06d.m4a' % p['n'], 'file': '%06d.m4a' % p['n'], 'start_ms': p['p_start'],
               'end_ms': p['p_start'] + p['p_dur'], 'dur_ms': p['p_dur'], 'frames': 0, 'rec_end': 0, 'done': False}
              for p in plan]
    write_table(d, chunks, False)
    if on_plan:
        on_plan(chunks)
    if window is not None:
        window.jump_ok = True
    waiting, waiting_bytes, base = [], 0, None
    rate = ch = aot = sfi = None
    cur_v, cur_s, cur_a = [], [], []   # the chunk being collected: (ms, bytes, key) of the picture, its segments; the sound
    pend_s = []                        # the segment of each access unit in vid.pend
    chunk_start = None
    c = 0                              # the planned chunk being collected
    frames = 0

    def aac(pts, payload):
        nonlocal rate, ch, aot, sfi
        i, m = 0, len(payload)
        out = []
        while i + 7 <= m:
            if payload[i] != 0xFF or (payload[i + 1] & 0xF0) != 0xF0:
                i += 1
                continue
            hdr = 7 if payload[i + 1] & 1 else 9
            ln = ((payload[i + 3] & 3) << 11) | (payload[i + 4] << 3) | (payload[i + 5] >> 5)
            if ln < hdr or i + ln > m:
                break
            f = (payload[i + 2] >> 2) & 0xF
            if f >= len(AAC_RATES):
                raise ValueError('audio: bad ADTS sampling index')
            if rate is None:
                rate, sfi = AAC_RATES[f], f
                aot = ((payload[i + 2] >> 6) & 3) + 1
                ch = max(1, ((payload[i + 2] & 1) << 2) | (payload[i + 3] >> 6))
            out.append((i + hdr, i + ln))
            i += ln
        for k, (a, b) in enumerate(out):
            fpts = pts + k * AAC_FRAME * TS_CLOCK // rate
            if base is None or fpts < base:
                continue
            cur_a.append(((fpts - base) * 1000 // TS_CLOCK, bytes(payload[a:b])))

    def route(kind, pts, payload, seg):
        if kind == TS_VIDEO:
            before = len(vid.pend)
            vid.au(pts, payload)
            if len(vid.pend) > before:
                pend_s.append(seg)
        else:
            aac(pts, payload)

    def recount():
        # rec_end: the picture records up to each chunk's end, counted from the first chunk; only where every chunk before
        # it is done (the fetch can run out of order), and the video's total frames so far
        nonlocal frames
        run = 0
        for e in chunks:
            if not e['done']:
                break
            run += e['frames']
            e['rec_end'] = run
        frames = run

    def emit_chunk(n, v, a, start, end):
        nonlocal frames
        name = '%06d' % n
        vpath = os.path.join(d, 'video', name + '.h264')
        ipath = os.path.join(d, 'video', name + '.idx')
        pos = 0
        with open(vpath + '.part', 'wb') as vf, open(ipath + '.part', 'wb') as xf:
            recs = []
            for ms, out, key in v:
                vf.write(out)
                recs.append(REC.pack(ms, pos, len(out), key))
                pos += len(out)
            fps = vid.fps()
            xf.write(HDR.pack(b'MGYI', 1, vid.w, vid.h, fps.numerator, fps.denominator, len(recs), bytes(4)))
            for r in recs:
                xf.write(r)
        os.replace(vpath + '.part', vpath)
        os.replace(ipath + '.part', ipath)
        frames_out = len(v)
        if scaler == 'daemon':   # 0.1.57: the daemon transcodes the chunk (root: the GPU); this waits for its answer
            _t0 = time.time()
            frames_out = request_scale(n, vpath, ipath)
            emit(ev='note', msg=f'chunk {n} scaled by the daemon in {time.time() - _t0:.1f} s, {frames_out} frames')
        elif scaler:   # 0.2.0: the picture at 480p, 800 kbit/s (the chunk's sound is not touched)
            _t0 = time.time()
            frames_out = scale_chunk(scaler, vpath, ipath, cancel=lambda: seek_target() is not None)
            emit(ev='note', msg=f'chunk {n} scaled 480p in {time.time() - _t0:.1f} s, {frames_out} frames')   # 0.1.54
        sizes = [len(b) for _, b in a]
        durs = [AAC_FRAME] * len(a)
        raw = os.path.join(d, 'audio', name + '.raw')
        with open(raw, 'wb') as f:
            for _, b in a:
                f.write(b)
        dst = os.path.join(d, 'audio', name + '.m4a')
        if a and rate:
            write_flat_m4a(raw, dst + '.part', rate, aac_stsd(rate, ch, aot, sfi), durs, sizes, [(0, len(a))])
            os.replace(dst + '.part', dst)
        try:
            os.remove(raw)
        except OSError:
            pass
        e = chunks[n]
        e.update({'start_ms': start, 'end_ms': end, 'dur_ms': end - start, 'frames': frames_out, 'rec_end': 0, 'done': True})
        recount()
        # the planned times of the chunks after this one follow the real length so far (EXTINF runs about 5 % long)
        orig_end = plan[n]['p_start'] + plan[n]['p_dur']
        if orig_end > 0:
            r = end / orig_end
            for j in range(n + 1, len(plan)):
                e2 = chunks[j]
                if e2['done']:
                    continue
                e2['start_ms'] = round(plan[j]['p_start'] * r)
                e2['dur_ms'] = round(plan[j]['p_dur'] * r)
                e2['end_ms'] = e2['start_ms'] + e2['dur_ms']
        write_table(d, chunks, False)
        on_cut(dict(e))

    def reset_to(t):
        """the fetch moves to planned chunk t: what was collected is dropped; the splitter starts again (its PIDs and the
        picture's SPS/PPS are kept: a segment starts with its own PAT/PMT-known PIDs and an IDR)"""
        nonlocal split, cur_v, cur_s, cur_a, pend_s, chunk_start, c, waiting
        old = split
        split = TsSplitter()
        split.kinds, split.pmt_pids = old.kinds, old.pmt_pids
        cur_v, cur_s, cur_a, pend_s, waiting = [], [], [], [], []
        vid.pend = []
        chunk_start = None
        c = t
        if window is not None:
            window.fetched = plan[t]['p_start']

    def seek_target():
        """0.1.55: the chunk a pending seek needs fetched, or None. Done: nothing moves (the daemon plays it from the
        disk). The chunk in progress: nothing moves. Not fetched yet: the current work stops and that chunk is fetched."""
        if window is None or not window.jump_ok or window.jump is None or base is None:
            return None
        t = plan_index_at(plan, window.jump)
        if t != c and chunks[t]['done'] and t + 1 < len(plan):
            t += 1
        if t != c and not chunks[t]['done']:
            return t
        return None

    def request_scale(n, vpath, ipath):
        """0.1.57: the 480p transcode runs in the daemon (root, the GPU, as anidec): this asks for it and waits for the
        answer on the daemon's stdin. A seek to a chunk not fetched yet cancels the wait (the daemon kills the transcode)."""
        if window is None:
            raise RuntimeError('no window: the daemon cannot be asked to scale')
        emit(ev='scale', n=n, vpath=vpath, ipath=ipath)
        t0 = asked = time.time()
        emit(ev='note', msg=f'chunk {n} scale: asked the daemon ({vpath})')
        with window.cv:
            while n not in window.scaled:
                if window.gone:
                    emit(ev='note', msg=f'chunk {n} scale: the position feed closed after {time.time() - t0:.1f} s, stopping')
                    raise OSError('anid.js closed the position feed')
                if seek_target() is not None:
                    emit(ev='note', msg=f'chunk {n} scale: cancelled after {time.time() - t0:.1f} s, seek target {seek_target()} (jump {window.jump}, play {window.play})')
                    emit(ev='scale_cancel', n=n)
                    raise SeekMoved()
                if time.time() - asked > 60:   # 0.1.61: no answer in 60 s: the request is sent again (the daemon replaces it)
                    asked = time.time()
                    emit(ev='note', msg=f'chunk {n} scale: no answer in 60 s (play {window.play}, jump {window.jump}), asking again')
                    emit(ev='scale', n=n, vpath=vpath, ipath=ipath)
                window.cv.wait(0.2)
            kind, val = window.scaled.pop(n)
        emit(ev='note', msg=f'chunk {n} scale: {kind} after {time.time() - t0:.1f} s ({val})')
        if kind == 'fail':
            raise RuntimeError('rideani-aniscaler: ' + val)
        return val

    try:
        urls = [u for u, _ in plist['segments']]
        nseg = len(urls)
        k = 0   # the next segment to fetch
        while True:
            if k >= nseg:
                # the picture so far is complete: the last chunk is written, then the chunks still not done (the first first)
                if cur_v and c == len(plan) - 1 and base is not None:
                    cur_v += vid.pend
                    cur_s += pend_s
                    vid.pend = []
                    pend_s = []
                    fps = vid.fps()
                    end = cur_v[-1][0] + round(1000 * fps.denominator / fps.numerator)
                    try:
                        emit_chunk(c, cur_v, cur_a, chunk_start if chunk_start is not None else cur_v[0][0], end)
                    except SeekMoved:
                        t = seek_target()
                        if t is None:
                            continue
                        window.take_jump()
                        reset_to(t)
                        k = plan[t]['seg_start']
                        continue
                    cur_v, cur_s, cur_a = [], [], []
                holes = [p['n'] for p in plan if not chunks[p['n']]['done']]
                if not holes or base is None:
                    break
                reset_to(holes[0])
                k = plan[holes[0]]['seg_start']
                continue
            last = k == nseg - 1
            if window is not None and window.jump_ok and base is not None:
                j = window.take_jump()
                if j is not None:
                    t = plan_index_at(plan, j)
                    emit(ev='note', msg=f'seek {j} ms -> chunk {t} (done {chunks[t]["done"]}), was at chunk {c}')   # 0.1.54
                    # 0.1.41: the daemon asks for the chunk after one it has played (its end, one ms short of the next start):
                    # that point is in the finished chunk, so the next one is the one to fetch
                    if t != c and chunks[t]['done'] and t + 1 < len(plan):
                        t += 1
                    if t != c and not chunks[t]['done']:
                        reset_to(t)
                        k = plan[t]['seg_start']
                        continue
            if window is not None:
                window.wait_room(lambda: True)
                if window.jump is not None and base is not None:
                    continue   # a seek came while waiting for room: handled at the top
            split.seg = k
            _t0 = time.time()
            WATCH['seg'], WATCH['nseg'] = k, nseg
            emit(ev='note', msg=f'segment {k} of {nseg}: fetching')   # 0.1.71: a start line: no end line after it = stuck in the download
            split.feed(get(urls[k]))
            emit(ev='note', msg=f'segment {k} of {nseg} in {time.time() - _t0:.1f} s')   # 0.1.54
            # 0.1.62: the preparing percent: the segments received so far against those the first chunk needs
            emit(ev='seg', got=k + 1, need=(plan[0]['seg_end'] if plan else nseg),
                 frm=plan[c]['p_start'], to=plan[c]['p_start'] + plan[c]['p_dur'],
                 at=(cur_v[-1][0] if cur_v else plan[c]['p_start']))   # 0.1.70: the chunk being fetched and how far it is (0.1.72: the fetcher's own position, not the daemon's fetchedMs)
            if last:
                split.flush()
            items = list(zip(split.take(), split.take_seg()))
            if base is None:
                waiting += items
                waiting_bytes += sum(len(x[0][2]) for x in items)
                kinds = {x[0][0] for x in waiting}
                if TS_AAC not in kinds and waiting_bytes > TS_WAIT_MAX:
                    raise HlsRefused('unsupported', 'no sound track: the car plays the picture with audio.m4a')
                if last or (TS_VIDEO in kinds and TS_AAC in kinds):
                    if not waiting:
                        raise ValueError('ts: no PES')
                    base = min(x[0][1] for x in waiting)
                    vid.base = base
                    for (kind, pts, payload), seg in waiting:
                        route(kind, pts, payload, seg)
                    waiting = []
            else:
                for (kind, pts, payload), seg in items:
                    route(kind, pts, payload, seg)
            cur_v += vid.pend
            cur_s += pend_s
            vid.pend = []
            pend_s = []
            if cur_v and chunk_start is None:
                chunk_start = cur_v[0][0]
            # a planned boundary is cut once its segment is fed through (the sound before it is complete then): at the
            # first access unit of that segment, which must be a keyframe
            while c + 1 < len(plan) and k > plan[c + 1]['seg_start']:
                b = plan[c + 1]['seg_start']
                i = next((j for j, sg in enumerate(cur_s) if sg >= b), None)
                if i is None:
                    break
                if not cur_v[i][2]:
                    raise HlsRefused('unsupported', 'segment %d does not start with a keyframe: the chunk plan needs one' % b)
                k_ms = cur_v[i][0]
                a_part = [x for x in cur_a if x[0] < k_ms]
                cur_a = [x for x in cur_a if x[0] >= k_ms]
                try:
                    emit_chunk(c, cur_v[:i], a_part, chunk_start, k_ms)
                except SeekMoved:
                    # 0.1.69: break (not continue): continue re-ran this inner while, asking the daemon for the same
                    # chunk again in a tight loop. break leaves it; the outer loop's top takes the seek.
                    break
                cur_v, cur_s = cur_v[i:], cur_s[i:]
                chunk_start = k_ms
                c += 1
            on_progress(cur_v[-1][0] if cur_v else 0, frames, 0)
            if window is not None and cur_v:
                window.fetched = max(window.fetched, cur_v[-1][0])
            elif window is not None and c:
                window.fetched = max(window.fetched, chunks[c - 1]['end_ms'])
            k += 1
    finally:
        os.close(devnull)
    recount()
    if not frames:
        raise ValueError('video: no frames')
    write_table(d, chunks, True)
    # the same listing the sound-chunk path writes (the hls command checks it for the sound)
    with open(os.path.join(d, 'audio', 'index.json.part'), 'w') as f:
        json.dump([{'file': c['file'], 'start_ms': c['start_ms'], 'dur_ms': c['dur_ms']} for c in chunks], f)
    os.replace(os.path.join(d, 'audio', 'index.json.part'), os.path.join(d, 'audio', 'index.json'))
    return chunks, chunks[-1]['start_ms'] + chunks[-1]['dur_ms'], frames


# ---------------------------------------------------------------- check (as root on the car)









# ---------------------------------------------------------------- yt-dlp updates
# YouTube changes break yt-dlp now and then, and a fixed yt-dlp is out within days; the one in anidlp.pyz waits for the
# next RideAni service. update fetches the newest yt-dlp release itself, as the fetch uid: the official zipapp,
# checked against the release's SHA2-256SUMS, repacked as tools/build_pyz.sh does (yt_dlp, yt_dlp_ejs and
# __main__.py, precompiled for this Python), loaded once in a child, then named in <cache-dir>/pyz/current.json. The
# daemon passes that as --pyz; anidlp.pyz stays the fallback. Nothing is fetched when the newest is not newer than both.





















# ---------------------------------------------------------------- request (the daemon's HTTP while the clock is wrong)
REQUEST_MAX = 8 << 20

def clock_wrong(e):
    """The user's message when TLS fails because the head unit's clock is off (YouTube's certificate is newer than
    the clock, or the clock is past it); None for any other error."""
    t = str(getattr(e, 'verify_message', '') or e)
    if 'certificate is not yet valid' not in t and 'certificate has expired' not in t:
        return None
    return "Wrong head unit clock (" + time.strftime('%Y-%m-%d', time.gmtime()) + "): set the car's date and time"

BOT_MSG = "YouTube is blocking this connection as a bot: try another network, such as the phone's hotspot"


def bot_check(e):
    """The user's message when YouTube asks to sign in to prove it's no bot (an IP it distrusts; seen on a US car
    2026-11-19, yt-dlp's raw text there advised cookies); None for any other error."""
    return BOT_MSG if 'not a bot' in str(e) else None

def request_cmd():
    """request: one HTTP request for the daemon, as its `anid.js --fetch` child does it (the daemon runs this one instead
    while the clock is wrong: Node 8 cannot skip only the certificate dates). {method, url, headers, body (JSON or
    null), timeoutMs} on stdin; {status, body (utf8)} or {error} on stdout. No redirects, 8 MiB at most, plain http
    only to this machine (the tests' fake relay)."""
    try:
        q = json.loads(sys.stdin.read())
        u = urllib.parse.urlsplit(str(q['url']))
        loop = u.scheme == 'http' and u.hostname in ('127.0.0.1', 'localhost')
        if u.scheme != 'https' and not loop:
            raise ValueError('https only')
        body = None if q.get('body') is None else json.dumps(q['body'], separators=(',', ':'), ensure_ascii=False).encode()
        h = dict(q.get('headers') or {})
        if body is not None:
            h['Content-Type'] = 'application/json'
        timeout = (q.get('timeoutMs') or 10000) / 1000
        c = (http.client.HTTPConnection(u.hostname, u.port, timeout=timeout) if loop
             else http.client.HTTPSConnection(u.hostname, u.port, timeout=timeout, context=tls_ctx()))
        c.request(str(q.get('method') or 'GET'), (u.path or '/') + ('?' + u.query if u.query else ''), body=body, headers=h)
        r = c.getresponse()
        data = r.read(REQUEST_MAX + 1)
        if len(data) > REQUEST_MAX:
            raise ValueError('answer too big')
        out = {'status': r.status, 'body': data.decode('utf-8', 'replace')}
    except Exception as e:  # noqa: BLE001 - every failure is the daemon's error text
        out = {'error': clock_wrong(e) or bot_check(e) or str(e)[:300] or type(e).__name__}
    sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False).encode('utf-8'))
    sys.stdout.flush()


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('cmd', choices=('hls', 'request'))
    ap.add_argument('id', nargs='?')
    ap.add_argument('dir', nargs='?')
    ap.add_argument('--cache-dir', required=True)
    ap.add_argument('--lease', default=LEASE)
    ap.add_argument('--stream', type=lambda s: tuple(int(x) for x in s.split(',')), metavar='AHEAD_MS,BEHIND_MS')
    ap.add_argument('--m3u8', help='hls: the saved playlist (VOD fMP4)')
    ap.add_argument('--title', help='hls: the title for meta.json')
    ap.add_argument('--chunks', action='store_true', help='hls: chunk files (video/, audio/, chunks.json)')
    ap.add_argument('--chunk-dir', help='hls --chunks: the chunk files go here (the RAM disk), not the video folder')
    ap.add_argument('--scaler', help='hls --chunks: rideani-aniscaler binary: each chunk picture is made 480p, 800 kbit/s')
    a = ap.parse_args(argv)
    global _PROXY_SET
    if not _PROXY_SET:  # once
        _PROXY_SET = True
        install_proxy(proxy_env())
        os.environ.pop('RT_PROXY', None)
        os.environ.pop('RT_PROXY_ERROR', None)
    if PROXY and 'error' in PROXY:
        fail(PROXY['error'])
    if a.cmd == 'request':
        install_dns(a.lease)
        return request_cmd()
    return hls(a)


if __name__ == '__main__':
    sys.exit(main())
