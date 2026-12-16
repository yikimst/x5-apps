'use strict';
// RideAni library: the car's client of the AniDownloader server (its API: claude/rideani_api_spec.md).
// The daemon keeps the server address and the API token in stateDir/library.json (mode 0600). The app sends them
// with library_settings and never gets the token back. Requests go out through opts.request(method, url, headers,
// body) -> Promise<{status, body}>: anid.js passes its own HTTPS helper (the proxy setting, the uplink's lookup),
// so this file has no network code of its own. Tests pass a fake.

const fs = require('fs');
const path = require('path');
const URL = require('url').URL;
const m3u8 = require('./m3u8.js');
const jpegDecode = require('./vendor/jpeg-js/decoder.js');

const FILE = 'library.json';
// (0.1.5) the car's built-in AniDownloader server and token: used until library.json is written (no typing on the car)
const BUILT_IN = { server: 'https://plx.idevglobal.biz', token: 'qwer1234' };
const ART_INDEX = 'index.json';         // the pictures' marks: 'sr:<id>' / 'ep:<id>' -> the server's URL they were fetched from
const IMG_MAX_BYTES = 10 << 20;         // the picture cache's size: the oldest go past it
const MAX_ID = 2147483647;
const MAX_TITLE = 200;
const MAX_TOKEN = 256;

function fail(code, msg, status) {
    const e = new Error(msg);
    e.code = code;
    e.status = status || null;
    return e;
}

// https only (the token must not travel in clear); no credentials, query or fragment; a path prefix is kept
function normalizeServer(s) {
    let u;
    try { u = new URL(String(s || '').trim()); } catch (e) { throw fail('bad_settings', 'server: not a URL'); }
    if (u.protocol !== 'https:') throw fail('bad_settings', 'server: https only');
    if (u.username || u.password || u.search || u.hash) throw fail('bad_settings', 'server: no credentials, query or fragment');
    return u.origin + u.pathname.replace(/\/+$/, '');
}

function checkToken(t) {
    if (typeof t !== 'string' || t.length < 1 || t.length > MAX_TOKEN || /[\r\n\s]/.test(t)) {
        throw fail('bad_settings', 'token: one line, no spaces');
    }
    return t;
}

const intIn = (v, lo, hi, dflt) => {
    const n = Math.floor(Number(v));
    if (!isFinite(n)) return dflt;
    return Math.min(hi, Math.max(lo, n));
};
const validId = (id) => {
    const n = Number(id);
    if (!Number.isInteger(n) || n < 1 || n > MAX_ID) throw fail('bad_request', 'id: a positive integer');
    return n;
};

function mkdirp(d) {
    if (!fs.existsSync(d)) { mkdirp(path.dirname(d)); fs.mkdirSync(d); }
}

// written whole, then renamed in place; mode 0600 (the token's file), or 0644 for what the player reads (0.1.6)
function writeAtomic(file, text, mode) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, text, { mode: mode || 0o600 });
    fs.renameSync(tmp, file);
}

function Library(opts) {
    // 0.1.6: the player's uid walks through the state dir (not its files: library.json stays 0600), as RideTube's video dir
    try { fs.chmodSync(opts.stateDir, 0o711); } catch (e) { /* not there yet: the first write makes it */ }
    this.stateDir = opts.stateDir;
    this.request = opts.request;
    this.file = path.join(opts.stateDir, FILE);
    this.imgDir = path.join(opts.stateDir, 'library', 'img');
    this.art = null;                    // the marks (ART_INDEX), read on first use
    this.cfg = null;
    this.load();
}

Library.prototype.load = function () {
    try {
        const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.cfg = j && typeof j.server === 'string' && typeof j.token === 'string' ? j : BUILT_IN;
    } catch (e) {
        this.cfg = BUILT_IN;
    }
    return this.cfg;
};

// the server address and token; throws (code bad_settings) when either is wrong. Nothing is kept on failure.
Library.prototype.configure = function (server, token) {
    const cfg = { server: normalizeServer(server), token: checkToken(token) };
    mkdirp(this.stateDir);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(cfg) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.cfg = cfg;
    return this.status();
};

// what the app may show: never the token
Library.prototype.status = function () {
    return { configured: !!this.cfg, server: this.cfg ? this.cfg.server : null };
};

// the request: GET with the token; a JSON answer is parsed, an image (opts.binary) comes back as a Buffer
Library.prototype.get = function (p, accept) {
    const cfg = this.cfg;
    if (!cfg) return Promise.reject(fail('not_configured', 'the server is not set'));
    const headers = { 'X-Api-Token': cfg.token, Accept: accept || 'application/json' };
    return Promise.resolve(this.request('GET', cfg.server + p, headers, null)).then((r) => {
        check(r);
        if (accept) return r.body;
        try { return JSON.parse(r.body); } catch (e) { throw fail('server', 'bad json', r.status); }
    });
};

function check(r) {
    if (r.status < 200 || r.status > 299) {
        let msg = 'http ' + r.status;
        try { const j = JSON.parse(String(r.body)); if (j && typeof j.message === 'string') msg = j.message; } catch (e) { /* not JSON */ }
        throw fail(r.status === 401 ? 'unauthorized' : 'server', msg, r.status);
    }
}

const pageQ = (offset, limit) => '?offset=' + intIn(offset, 0, MAX_ID, 0) + '&limit=' + intIn(limit, 1, 200, 50);

// the pictures' marks: a picture whose server URL changed is dropped from the cache (its next ask fetches it again)
Library.prototype.artIndex = function () {
    if (!this.art) {
        try { this.art = JSON.parse(fs.readFileSync(path.join(this.imgDir, ART_INDEX), 'utf8')) || {}; } catch (e) { this.art = {}; }
        if (typeof this.art !== 'object' || Array.isArray(this.art)) this.art = {};
    }
    return this.art;
};
Library.prototype.noteArt = function (items, kind, field) {
    if (!Array.isArray(items)) return;
    const idx = this.artIndex();
    let changed = false;
    items.forEach((x) => {
        if (!x || !Number.isSafeInteger(x.id)) return;
        const k = kind + ':' + x.id, url = typeof x[field] === 'string' ? x[field] : '';
        if (idx[k] === url) return;
        if (idx[k] !== undefined) { try { fs.unlinkSync(this.imgFile(kind, x.id)); } catch (e) { /* not cached */ } }
        idx[k] = url;
        changed = true;
    });
    if (changed) {
        mkdirp(this.imgDir);
        writeAtomic(path.join(this.imgDir, ART_INDEX), JSON.stringify(idx) + '\n');
    }
};
Library.prototype.imgFile = function (kind, n) {
    return path.join(this.imgDir, kind + '-' + n + '.jpg');
};
// the cache's size: the oldest pictures go until it is under the limit (the index stays)
Library.prototype.pruneImgs = function () {
    let files;
    try { files = fs.readdirSync(this.imgDir).filter((f) => f.endsWith('.jpg')).map((f) => {
        const st = fs.statSync(path.join(this.imgDir, f));
        return { f: f, size: st.size, t: st.mtimeMs };
    }); } catch (e) { return; }
    let total = files.reduce((a, x) => a + x.size, 0);
    files.sort((a, b) => a.t - b.t);
    for (const x of files) {
        if (total <= IMG_MAX_BYTES) break;
        try { fs.unlinkSync(path.join(this.imgDir, x.f)); total -= x.size; } catch (e) { /* gone */ }
    }
};

// TV: the series list (title order): {total, offset, items: [{id, title, originalName, year, seasonCount, episodeCount, posterUrl}]}
Library.prototype.series = function (offset, limit) {
    return this.get('/api/library/series' + pageQ(offset, limit)).then((j) => {
        this.noteArt(j && j.items, 'sr', 'posterUrl');
        return j;
    });
};

// TV: one series' metadata
Library.prototype.seriesDetail = function (id) {
    let n;
    try { n = validId(id); } catch (e) { return Promise.reject(e); }
    return this.get('/api/library/series/' + n);
};

// TV: a series' episodes (season, episode order): [{id, title, season, episode, episodeTitle, episodeDescription, thumbnailUrl, playlistUrl}]
Library.prototype.seriesEpisodes = function (id) {
    let n;
    try { n = validId(id); } catch (e) { return Promise.reject(e); }
    return this.get('/api/library/series/' + n + '/episodes').then((list) => {
        this.noteArt(Array.isArray(list) ? list : list && list.items, 'ep', 'thumbnailUrl');
        return list;
    });
};

// movies (title order): {total, offset, items: [{id, title, year, playlistUrl}]}
Library.prototype.movies = function (offset, limit) {
    return this.get('/api/library/movies' + pageQ(offset, limit));
};

Library.prototype.item = function (id) {
    let n;
    try { n = validId(id); } catch (e) { return Promise.reject(e); }
    return this.get('/api/library/items/' + n);
};

// 0.1.151: the item's subtitle (SRT text) from the server, kept as stateDir/library/<n>/subtitle.srt; null when the
// server has none (404). A failure other than 404 throws; the kept copy stays as it was.
Library.prototype.subtitle = function (id, dir) {
    let n;
    try { n = validId(id); } catch (e) { return Promise.reject(e); }
    const self = this;
    return this.get('/api/library/items/' + n + '/subtitle', 'text/plain').then((t) => {
        const text = String(t);
        // 0.1.163: dir is the RAM folder of the video's chunks (tmpfs), made here: an mp4-only episode has none yet
        // RAM only: with no RAM folder (dir null) nothing is written to flash; the caller gets no cues
        if (dir) {
            mkdirp(dir);
            writeAtomic(path.join(dir, 'subtitle-' + n + '.srt'), text, 0o644);
        }
        return text;
    }, (e) => {
        if (e && e.status === 404) return null;
        throw e;
    });
};

// the m3u8 text, as the server keeps it (segment URLs are absolute and stay so)
Library.prototype.playlist = function (id) {
    let n;
    try { n = validId(id); } catch (e) { return Promise.reject(e); }
    return this.get('/api/library/items/' + n + '/playlist.m3u8', 'application/vnd.apple.mpegurl');
};

Library.prototype.search = function (q, limit) {
    const t = typeof q === 'string' ? q.trim() : '';
    if (!t || t.length > MAX_TITLE) return Promise.reject(fail('bad_request', 'query: 1 to 200 characters'));
    return this.get('/api/library/search?query=' + encodeURIComponent(t) + '&limit=' + intIn(limit, 1, 100, 20));
};

// The picture for the car's screens, as the thumb command makes them: kind 'ep' (an episode's still, 320x180) or
// 'sr' (a series' poster, 160x240). The image is fetched with the token, decoded (JPEG) and cropped to the box:
// {w, h, rgba: Buffer} of w*h*4 bytes. Anything else (a PNG, a broken file) fails with code 'image'.
const THUMB = {
    ep: { path: (n) => '/api/library/items/' + n + '/thumbnail', w: 320, h: 180 },
    sr: { path: (n) => '/api/library/series/' + n + '/poster', w: 160, h: 240 }
};

// A cached picture (the server's JPEG kept in library/img) is decoded and not asked of the server again; a miss is
// fetched, cached when it decodes, and returned. A cache file that no longer decodes is fetched again.
Library.prototype.thumb = function (kind, id) {
    const t = Object.prototype.hasOwnProperty.call(THUMB, kind) ? THUMB[kind] : null;
    if (!t) return Promise.reject(fail('bad_request', 'kind: ep or sr'));
    let n;
    try { n = validId(id); } catch (e) { return Promise.reject(e); }
    const file = this.imgFile(kind, n);
    let cached = null;
    try { cached = fs.readFileSync(file); } catch (e) { cached = null; }
    if (cached) {
        try { return Promise.resolve({ w: t.w, h: t.h, rgba: decodeFit(cached, t.w, t.h) }); } catch (e) { /* broken: fetched again */ }
    }
    const cfg = this.cfg;
    if (!cfg) return Promise.reject(fail('not_configured', 'the server is not set'));
    const headers = { 'X-Api-Token': cfg.token, Accept: 'image/jpeg' };
    return Promise.resolve(this.request('GET', cfg.server + t.path(n), headers, null, { binary: true })).then((r) => {
        check(r);
        const buf = Buffer.isBuffer(r.body) ? r.body : Buffer.from(String(r.body), 'latin1');
        const rgba = decodeFit(buf, t.w, t.h);
        mkdirp(this.imgDir);
        writeAtomic(file, buf);
        this.pruneImgs();
        return { w: t.w, h: t.h, rgba: rgba };
    });
};

// the JPEG as RGBA, cropped to the box w x h (cover: the centre of the picture, box-averaged)
function decodeFit(buf, w, h) {
    if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) throw fail('image', 'image: not a JPEG');
    let img;
    try {
        img = jpegDecode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 4, maxMemoryUsageInMB: 64 });
    } catch (e) {
        throw fail('image', 'image: ' + e.message);
    }
    return fit(img.data, img.width, img.height, w, h);
}

function fit(src, sw, sh, w, h) {
    const out = Buffer.alloc(w * h * 4);
    const scale = Math.max(w / sw, h / sh);
    const cw = w / scale, ch = h / scale;
    const ox = (sw - cw) / 2, oy = (sh - ch) / 2;
    for (let y = 0; y < h; y++) {
        const sy0 = Math.floor(oy + (y * ch) / h);
        const sy1 = Math.max(sy0 + 1, Math.min(sh, Math.ceil(oy + ((y + 1) * ch) / h)));
        for (let x = 0; x < w; x++) {
            const sx0 = Math.floor(ox + (x * cw) / w);
            const sx1 = Math.max(sx0 + 1, Math.min(sw, Math.ceil(ox + ((x + 1) * cw) / w)));
            let r = 0, g = 0, b = 0, a = 0, k = 0;
            for (let sy = sy0; sy < sy1; sy++) {
                for (let sx = sx0; sx < sx1; sx++) {
                    const i = (sy * sw + sx) * 4;
                    r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3]; k++;
                }
            }
            const o = (y * w + x) * 4;
            out[o] = Math.round(r / k); out[o + 1] = Math.round(g / k);
            out[o + 2] = Math.round(b / k); out[o + 3] = Math.round(a / k);
        }
    }
    return out;
}

// Reads a movie or episode and its m3u8, checks the playlist (m3u8.js: VOD only, fMP4 or MPEG-TS) and keeps both under
// stateDir/library/<id>/ for the player (playlist.m3u8, meta.json). Nothing is fetched here; the segments come later.
// 0.2.0: mediaType from the server ("m3u8" | "mp4" | null). An mp4 item keeps no playlist: its video is read by
// anifetch's mp4 job (Range on items/<id>/video) when it plays; only meta.json is kept here.
Library.prototype.prepare = function (id, dir) {
    let n;
    try { n = validId(id); } catch (e) { return Promise.reject(e); }
    const self = this;
    return this.item(n).then((info) => {
        info = info || {};
        // 0.1.164: dir is the RAM folder (tmpfs): nothing is written to flash
        if (!dir) throw new Error('no RAM folder for the playlist');
        if (info.mediaType === 'mp4') {
            const meta = {
                id: n, type: info.type || null, title: String(info.title || ''), mediaType: 'mp4',
                durationMs: null, segments: 0, savedAt: new Date().toISOString()
            };
            writeAtomic(path.join(dir, 'meta-' + n + '.json'), JSON.stringify(meta) + '\n');
            return { id: n, title: meta.title, durationMs: null, segments: 0, mediaType: 'mp4' };
        }
        return self.playlist(n).then((text) => {
            const plist = m3u8.parse(text);   // throws unsupported / encrypted
            writeAtomic(path.join(dir, 'playlist-' + n + '.m3u8'), text, 0o644);   // the player reads it (0.1.6)
            const meta = {
                id: n, type: info.type || null, title: String(info.title || ''), mediaType: 'm3u8',
                durationMs: plist.durationMs, segments: plist.segments.length, savedAt: new Date().toISOString()
            };
            writeAtomic(path.join(dir, 'meta-' + n + '.json'), JSON.stringify(meta) + '\n');
            return { id: n, title: meta.title, durationMs: meta.durationMs, segments: meta.segments, mediaType: 'm3u8' };
        });
    });
};

module.exports = { Library: Library, normalizeServer: normalizeServer, checkToken: checkToken, validId: validId, fit: fit };
