'use strict';
// 0.1.73/0.1.76: after a seek the fetch's play position (pos <ms>) is the seek's target while the seek waits for its
// chunk. The player's clock still shows the old place for a while: it must not be sent (the fetch waited forever).
const assert = require('assert');
const { Daemon } = require('../anid.js');

const written = [];
const d = Object.assign(Object.create(Daemon.prototype), {
    opts: { log: () => {} }, log: () => {}, emit() {}, sendState() {}, checkBuffering() {}, savePos() {}, ping() {},
    ticking: true, state: 'playing', paused: false, headWait: false, nextWait: false, elapsed: 26799, total: 120288,
    chunkBase: 0, lastTickAt: Date.now(), fetchedMs: Infinity, cur: { id: 'lib-3', title: 't', chunks: [] },
    fetcher: { stdin: { write: (s) => { written.push(s.trim()); return true; } } }, audio: {}, videoSeekPending: null,
});
d.setVideo = function () {};
const posOf = () => written.filter((l) => l.startsWith('pos ')).map((l) => Number(l.slice(4)));

// the seek: target 903828 ms, the player's clock still at 26799 ms
d.videoSeekPending = 903828;
d.fetchSeek(903828);
assert.strictEqual(posOf()[0], 903828, 'first pos after seek is the target, got ' + posOf()[0]);

// the player's clock keeps reporting the old place: no pos may follow it
for (let t = 26799; t <= 60000; t += 1000) {
    d.elapsed = t; d.lastTickAt = Date.now();
    try { d.onTime({ elapsed: t, total: 120288 }); } catch (e) { /* not under test */ }
}
assert.ok(posOf().every((p) => p === 903828), 'stale clock leaked into pos: ' + JSON.stringify(posOf()));

// the seek is done: pos follows the player's clock again
d.videoSeekPending = null;
for (let t = 903828; t <= 920000; t += 1000) {
    d.elapsed = t; d.lastTickAt = Date.now();
    try { d.onTime({ elapsed: t, total: 120288 }); } catch (e) { /* not under test */ }
}
assert.ok(posOf()[posOf().length - 1] >= 915000, 'pos does not follow the clock after the seek, last ' + posOf()[posOf().length - 1]);
console.log('test_seek_pos: ALL PASS');
