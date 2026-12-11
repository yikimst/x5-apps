'use strict';
// library.js: settings validation, token, status, request paths, error mapping, series / movies / episodes and
// thumbnails (a fake request; the JPEG comes from ffmpeg when it is installed, else that check is skipped)
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../library.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-test-'));
const calls = [];
let reply = { status: 200, body: '{}' };
const fake = (method, url, headers, body, opts) => {
    calls.push({ method, url, headers, body, opts });
    return Promise.resolve(typeof reply === 'function' ? reply(url) : reply);
};
const lib = new L.Library({ stateDir: path.join(dir, 'state'), request: fake });
let n = 0;
const ok = (name) => { n++; console.log('ok ' + n + ' - ' + name); };
const bad = (fn, code) => {
    try { fn(); } catch (e) { assert.strictEqual(e.code, code, 'code for ' + e.message); return; }
    throw new Error('expected ' + code);
};
const failsWith = (p, code) => p.then(() => { throw new Error('expected ' + code); }, (e) => assert.strictEqual(e.code, code, e.message));

// validation
assert.strictEqual(L.normalizeServer('https://ani.example.com/'), 'https://ani.example.com');
assert.strictEqual(L.normalizeServer('https://ani.example.com/prefix/'), 'https://ani.example.com/prefix');
bad(() => L.normalizeServer('http://ani.example.com'), 'bad_settings');
bad(() => L.normalizeServer('https://u:p@ani.example.com'), 'bad_settings');
bad(() => L.normalizeServer('https://ani.example.com/?x=1'), 'bad_settings');
bad(() => L.normalizeServer('not a url'), 'bad_settings');
ok('normalizeServer accepts https only, keeps a path prefix, rejects credentials/query');
bad(() => L.checkToken('a b'), 'bad_settings');
bad(() => L.checkToken(''), 'bad_settings');
bad(() => L.checkToken('x'.repeat(257)), 'bad_settings');
bad(() => L.checkToken(42), 'bad_settings');
ok('checkToken rejects spaces, empty, too long, non-string');

// not configured (the built-in server is the default when library.json is absent: cleared here for this check)
lib.cfg = null;
assert.deepStrictEqual(lib.status(), { configured: false, server: null });
const notConfigured = failsWith(lib.series(0, 10), 'not_configured');
const config = { server: 'https://ani.example.com/prefix/', token: 'tok-123' };

return notConfigured.then(() => {
    ok('series before configure -> not_configured');
    lib.configure(config.server, config.token);
    assert.deepStrictEqual(lib.status(), { configured: true, server: 'https://ani.example.com/prefix' });
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state', 'library.json'), 'utf8'));
    assert.deepStrictEqual(saved, { server: 'https://ani.example.com/prefix', token: 'tok-123' });
    assert.strictEqual(fs.statSync(path.join(dir, 'state', 'library.json')).mode & 0o777, 0o600);
    ok('configure keeps the server and token (mode 0600); status never shows the token');

    // series list
    reply = { status: 200, body: JSON.stringify({ total: 1, offset: 0, items: [{ id: 3, title: 'A' }] }) };
    return lib.series(0, 500);
}).then((d) => {
    assert.deepStrictEqual(d.items, [{ id: 3, title: 'A' }]);
    const c = calls[calls.length - 1];
    assert.strictEqual(c.method, 'GET');
    assert.strictEqual(c.url, 'https://ani.example.com/prefix/api/library/series?offset=0&limit=200');
    assert.strictEqual(c.headers['X-Api-Token'], 'tok-123');
    ok('series: GET with X-Api-Token, limit clamped to 200');

    return lib.movies(1000, 0);
}).then(() => {
    const c = calls[calls.length - 1];
    assert.strictEqual(c.url, 'https://ani.example.com/prefix/api/library/movies?offset=1000&limit=1');
    ok('movies: offset kept, limit clamped to at least 1');

    reply = { status: 200, body: JSON.stringify({ id: 3, title: 'A', tmdbId: 65844 }) };
    return lib.seriesDetail(3);
}).then((d) => {
    assert.strictEqual(d.tmdbId, 65844);
    assert.strictEqual(calls[calls.length - 1].url, 'https://ani.example.com/prefix/api/library/series/3');
    return failsWith(lib.seriesDetail('x'), 'bad_request');
}).then(() => {
    ok('seriesDetail: GET by id; bad ids refused');

    reply = { status: 200, body: JSON.stringify([{ id: 5, season: 1, episode: 2 }]) };
    return lib.seriesEpisodes(3);
}).then((d) => {
    assert.strictEqual(d[0].episode, 2);
    assert.strictEqual(calls[calls.length - 1].url, 'https://ani.example.com/prefix/api/library/series/3/episodes');
    ok('seriesEpisodes: GET by series id');

    reply = { status: 404, body: JSON.stringify({ error: 'series_not_found', message: '시리즈를 찾을 수 없습니다.' }) };
    return failsWith(lib.seriesEpisodes(9), 'server').then(() => {
        return lib.seriesEpisodes(9).catch((e) => assert.strictEqual(e.message, '시리즈를 찾을 수 없습니다.'));
    });
}).then(() => {
    ok('a 404 from the server keeps its message');

    reply = { status: 200, body: JSON.stringify({ items: [] }) };
    return lib.search('  Show&x ', 500);
}).then(() => {
    assert.strictEqual(calls[calls.length - 1].url,
        'https://ani.example.com/prefix/api/library/search?query=Show%26x&limit=100');
    return null;
}).then(() => {
    ok('search trims, encodes and clamps');

    reply = { status: 401, body: '{"error":"unauthorized","message":"x"}' };
    return failsWith(lib.movies(0, 1), 'unauthorized');
}).then(() => {
    reply = { status: 500, body: 'oops' };
    return failsWith(lib.movies(0, 1), 'server');
}).then(() => {
    reply = { status: 200, body: 'not json' };
    return failsWith(lib.movies(0, 1), 'server');
}).then(() => {
    ok('401 -> unauthorized, 5xx -> server, bad json -> server');

    // thumbnails: the request asks for the binary body and the server's paths
    reply = { status: 200, body: Buffer.from([0xFF, 0xD8, 0xFF]) };
    return failsWith(lib.thumb('zz', 1), 'bad_request').then(() => {
        return failsWith(lib.thumb('ep', 'nope'), 'bad_request');
    });
}).then(() => {
    reply = { status: 404, body: '' };
    return failsWith(lib.thumb('sr', 4), 'server');
}).then(() => {
    ok('thumb: bad kind or id refused; a server error passes through');

    const png = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
    reply = { status: 200, body: png };
    return lib.thumb('ep', 7).then(() => { throw new Error('png accepted'); }, (e) => {
        assert.strictEqual(e.code, 'image');
    });
}).then(() => {
    const c = calls[calls.length - 1];
    assert.strictEqual(c.url, 'https://ani.example.com/prefix/api/library/items/7/thumbnail');
    assert.deepStrictEqual(c.opts, { binary: true });
    ok('thumb: episode still path, binary request; a PNG is refused (image)');

    // crop-and-average: a 4x2 picture (left red, right blue) fitted to 2x2 keeps the centre (cover crop)
    const src = Buffer.alloc(4 * 2 * 4);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) {
        const i = (y * 4 + x) * 4;
        if (x < 2) { src[i] = 255; } else { src[i + 2] = 255; }
        src[i + 3] = 255;
    }
    const out = L.fit(src, 4, 2, 2, 2);
    assert.strictEqual(out.length, 16);
    assert.deepStrictEqual([...out.slice(0, 4)], [255, 0, 0, 255]);
    assert.deepStrictEqual([...out.slice(4, 8)], [0, 0, 255, 255]);
    ok('fit: cover crop from the centre, box-averaged');

    const ffmpeg = cp.spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=500x750:rate=1',
        '-frames:v', '1', '-f', 'image2', '-c:v', 'mjpeg', '-y', path.join(dir, 'p.jpg')]);
    if (ffmpeg.status !== 0) { console.log('skip - no ffmpeg for the JPEG check'); return; }
    const jpg = fs.readFileSync(path.join(dir, 'p.jpg'));
    reply = { status: 200, body: jpg };
    return lib.thumb('sr', 4).then((t) => {
        assert.strictEqual(t.w, 160);
        assert.strictEqual(t.h, 240);
        assert.strictEqual(t.rgba.length, 160 * 240 * 4);
        assert.strictEqual(calls[calls.length - 1].url, 'https://ani.example.com/prefix/api/library/series/4/poster');
        ok('thumb: a JPEG poster -> 160x240 RGBA');
    });
}).then(() => {
    console.log('all library tests passed');
}).catch((e) => { console.error(e); process.exit(1); });
