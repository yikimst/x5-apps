'use strict';
// library.prepare(id): the item and its m3u8 are fetched (a fake server), checked, and kept under stateDir/library/<id>
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../library.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libprep-test-'));
const state = path.join(dir, 'state');
const M3U8 = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-MAP:URI="https://cdn.example.com/v/init.mp4"',
    '#EXTINF:5.000,', 'https://cdn.example.com/v/s1.m4s',
    '#EXTINF:3.500,', 'https://cdn.example.com/v/s2.m4s', '#EXT-X-ENDLIST', ''].join('\n');
let playlistBody = M3U8;
let itemStatus = 200;
let itemMediaType = 'm3u8';   // 0.2.0: the server's mediaType (m3u8 | mp4)
const request = (method, url) => {
    if (/\/items\/\d+\/playlist\.m3u8$/.test(url)) return Promise.resolve({ status: 200, body: playlistBody });
    if (/\/items\/\d+$/.test(url)) {
        return Promise.resolve({ status: itemStatus, body: JSON.stringify({ id: 42, type: 'episode', title: 'Ep 3', seriesTitle: 'S', mediaType: itemMediaType }) });
    }
    return Promise.resolve({ status: 404, body: '{}' });
};
const lib = new L.Library({ stateDir: state, request: request });
let n = 0;
const ok = (name) => { n++; console.log('ok ' + n + ' - ' + name); };

lib.configure('https://ani.example.com', 'tok');
lib.prepare(42).then((r) => {
    assert.deepStrictEqual(r, { id: 42, title: 'Ep 3', durationMs: 8500, segments: 2, mediaType: 'm3u8' });
    const d = path.join(state, 'library', '42');
    assert.strictEqual(fs.readFileSync(path.join(d, 'playlist.m3u8'), 'utf8'), M3U8);
    const meta = JSON.parse(fs.readFileSync(path.join(d, 'meta.json'), 'utf8'));
    assert.strictEqual(meta.title, 'Ep 3');
    assert.strictEqual(meta.durationMs, 8500);
    assert.ok(!fs.existsSync(path.join(d, 'playlist.m3u8.tmp')));
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(d, 'playlist.m3u8')).mode & 0o777, 0o644);   // 0.1.6: readable by the fetch uid
    ok('prepare saves playlist.m3u8 and meta.json (0644, no tmp left)');
    playlistBody = M3U8.replace('#EXT-X-ENDLIST', '');
    return lib.prepare(42).then(() => { throw new Error('live must fail'); }, (e) => {
        assert.strictEqual(e.code, 'unsupported');
        assert.strictEqual(fs.readFileSync(path.join(state, 'library', '42', 'playlist.m3u8'), 'utf8'), M3U8);
    });
}).then(() => {
    ok('a refused (live) playlist is not saved over the kept one');
    playlistBody = M3U8.replace('#EXT-X-MAP', '#EXT-X-KEY:METHOD=AES-128,URI="https://k.example.com/k"\n#EXT-X-MAP');
    return lib.prepare(42).then(() => { throw new Error('x'); }, (e) => assert.strictEqual(e.code, 'encrypted'));
}).then(() => {
    ok('encrypted playlist -> code encrypted');
    playlistBody = M3U8;
    itemStatus = 404;
    return lib.prepare(42).then(() => { throw new Error('x'); }, (e) => assert.strictEqual(e.code, 'server'));
}).then(() => {
    ok('item not found -> server error');
    return lib.prepare('../x').then(() => { throw new Error('x'); }, (e) => assert.strictEqual(e.code, 'bad_request'));
}).then(() => {
    ok('bad id rejected before any request');
    itemStatus = 200;
    itemMediaType = 'mp4';
    playlistBody = null;   // 0.2.0: an mp4 item asks for no playlist
    return lib.prepare(43).then((r) => {
        assert.deepStrictEqual(r, { id: 43, title: 'Ep 3', durationMs: null, segments: 0, mediaType: 'mp4' });
        const meta = JSON.parse(fs.readFileSync(path.join(state, 'library', '43', 'meta.json'), 'utf8'));
        assert.strictEqual(meta.mediaType, 'mp4');
        assert.ok(!fs.existsSync(path.join(state, 'library', '43', 'playlist.m3u8')));
    });
}).then(() => {
    ok('mp4 item: meta.json with mediaType mp4, no playlist');
    console.log('all ' + n + ' prepare tests passed');
}).catch((e) => { console.error('FAIL', e); process.exitCode = 1; })
.then(() => { if (fs.rmSync) fs.rmSync(dir, { recursive: true, force: true }); });
