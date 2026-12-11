'use strict';
// m3u8.js: VOD fMP4 playlists are read; live, encrypted, relative and plain-http ones are refused; no EXT-X-MAP means MPEG-TS segments
const assert = require('assert');
const { parse } = require('../m3u8.js');

const good = [
    '#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:6', '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-MAP:URI="https://cdn.example.com/v/init.mp4"',
    '#EXTINF:5.005,', 'https://cdn.example.com/v/s1.m4s',
    '#EXTINF:4.004,', 'https://cdn.example.com/v/s2.m4s',
    '#EXT-X-ENDLIST', ''
].join('\n');

let n = 0;
const ok = (name) => { n++; console.log('ok ' + n + ' - ' + name); };
const refused = (text, code) => {
    try { parse(text); } catch (e) { assert.strictEqual(e.code, code, e.message); return; }
    throw new Error('expected ' + code);
};

const p = parse(good);
assert.strictEqual(p.init, 'https://cdn.example.com/v/init.mp4');
assert.strictEqual(p.segments.length, 2);
assert.strictEqual(p.segments[1].url, 'https://cdn.example.com/v/s2.m4s');
assert.strictEqual(p.durationMs, 5005 + 4004);
ok('VOD fMP4 playlist: init, segments, duration');

parse(good.replace(/\n/g, '\r\n'));
ok('CRLF line endings accepted');

parse(good.replace('#EXT-X-MAP', '#EXT-X-KEY:METHOD=NONE\n#EXT-X-MAP'));
ok('EXT-X-KEY METHOD=NONE is not encryption');

refused(good.replace('#EXT-X-ENDLIST', ''), 'unsupported');
ok('no ENDLIST (live) refused');
refused(good.replace('#EXT-X-MAP', '#EXT-X-KEY:METHOD=AES-128,URI="https://k.example.com/k"\n#EXT-X-MAP'), 'encrypted');
ok('encrypted refused');
refused(good.replace('https://cdn.example.com/v/s1.m4s', 'http://cdn.example.com/v/s1.m4s'), 'unsupported');
ok('plain http segment refused');
refused(good.replace('https://cdn.example.com/v/s1.m4s', 's1.m4s'), 'unsupported');
ok('relative segment refused');
const ts = parse(good.replace(/#EXT-X-MAP:.*\n/, ''));
assert.strictEqual(ts.init, null);
ok('no EXT-X-MAP: MPEG-TS segments accepted (init null)');
refused(good.replace('#EXTM3U', '#EXTX'), 'unsupported');
ok('not a playlist refused');
refused('#EXTM3U\n#EXT-X-MAP:URI="https://a.example.com/i.mp4"\n#EXT-X-ENDLIST\n', 'unsupported');
ok('no segments refused');
refused('', 'unsupported');
ok('empty refused');
refused(good.replace('#EXTINF:4.004,', ''), 'unsupported');
ok('segment without EXTINF refused');

console.log('all ' + n + ' m3u8 tests passed');
