'use strict';
// library.js picture cache: a cached picture is not asked of the server again; a changed server URL (the list's
// posterUrl / thumbnailUrl) drops it; the episode list marks stills the same way. Fake request, as test_library.js.
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../library.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libcache-test-'));
const calls = [];
let reply = { status: 200, body: '{}' };
const fake = (method, url, headers, body, opts) => {
    calls.push(url);
    return Promise.resolve(typeof reply === 'function' ? reply(url) : reply);
};
const lib = new L.Library({ stateDir: path.join(dir, 'state'), request: fake });
lib.configure('https://ani.example.com', 'tok');

const ff = cp.spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=500x750:rate=1',
    '-frames:v', '1', '-f', 'image2', '-c:v', 'mjpeg', '-y', path.join(dir, 'p.jpg')]);
if (ff.status !== 0) { console.log('skip - no ffmpeg for the JPEG check'); process.exit(0); }
const jpg = fs.readFileSync(path.join(dir, 'p.jpg'));
const imgs = () => calls.filter((u) => /\/poster$|\/thumbnail$/.test(u)).length;

(async () => {
    reply = { status: 200, body: JSON.stringify({ total: 1, items: [{ id: 4, title: 'A', posterUrl: 'v1' }] }) };
    await lib.series(0, 10);
    reply = { status: 200, body: jpg };
    const a = await lib.thumb('sr', 4);
    assert.strictEqual(a.rgba.length, 160 * 240 * 4);
    assert.strictEqual(imgs(), 1, 'first ask fetches');
    await lib.thumb('sr', 4);
    assert.strictEqual(imgs(), 1, 'cached: no server ask');
    console.log('ok 1 - a poster is fetched once, then served from the cache');

    // the same URL on a later list: kept
    reply = { status: 200, body: JSON.stringify({ total: 1, items: [{ id: 4, title: 'A', posterUrl: 'v1' }] }) };
    await lib.series(0, 10);
    await lib.thumb('sr', 4);
    assert.strictEqual(imgs(), 1, 'unchanged URL keeps the cache');
    console.log('ok 2 - an unchanged posterUrl keeps the cached poster');

    // a changed URL: dropped, fetched again
    reply = { status: 200, body: JSON.stringify({ total: 1, items: [{ id: 4, title: 'A', posterUrl: 'v2' }] }) };
    await lib.series(0, 10);
    reply = { status: 200, body: jpg };
    await lib.thumb('sr', 4);
    assert.strictEqual(imgs(), 2, 'changed URL fetches again');
    console.log('ok 3 - a changed posterUrl drops the cached poster');

    // episodes: stills marked by thumbnailUrl
    reply = { status: 200, body: JSON.stringify([{ id: 9, title: 'e', thumbnailUrl: 's1' }]) };
    await lib.seriesEpisodes(4);
    reply = { status: 200, body: jpg };
    const s = await lib.thumb('ep', 9);
    assert.strictEqual(s.rgba.length, 320 * 180 * 4);
    await lib.thumb('ep', 9);
    assert.strictEqual(imgs(), 3, 'a still is cached too');
    console.log('ok 4 - episode stills are cached by their thumbnailUrl');

    // a broken cache file is fetched again, not served
    fs.writeFileSync(lib.imgFile('ep', 9), 'not a jpeg');
    reply = { status: 200, body: jpg };
    await lib.thumb('ep', 9);
    assert.strictEqual(imgs(), 4, 'broken cache file: fetched again');
    console.log('ok 5 - a broken cache file is fetched again');
    console.log('all library cache tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
