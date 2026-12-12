'use strict';
// 0.1.66: the play position the streaming fetch needs (pos <ms>) follows the player's clock while the video is on AND
// while it is off (setVideo false mid-play). The fetch holds 120 s ahead of pos: pos must keep moving.
const assert = require('assert');
const { Daemon } = require('../anid.js');

const written = [];
const d = Object.assign(Object.create(Daemon.prototype), {
    opts: { log: () => {} }, log: () => {}, emit() {}, sendState() {}, checkBuffering() {}, savePos() {}, ping() {},
    ticking: true, state: 'playing', paused: false, headWait: false, nextWait: false, elapsed: 0, total: 120288,
    chunkBase: 0, lastTickAt: Date.now(), fetchedMs: Infinity, cur: { id: 'lib-3', title: 't', chunks: [] },
    fetcher: { stdin: { write: (s) => { written.push(s.trim()); return true; } } }, audio: {},
});
d.setVideo = function (on) { this.videoOn = on; };   // (the anidec side is not under test here)
d.videoOn = true;

function playTo(from, to, stepMs) {
    for (let t = from; t <= to; t += stepMs) {
        d.elapsed = t; d.lastTickAt = Date.now();
        try { d.onTime({ elapsed: t, total: 120288 }); } catch (e) { /* the rest of onTime is not under test */ }
    }
}
const posOf = () => written.filter((l) => l.startsWith('pos ')).map((l) => Number(l.slice(4)));

// video on: 0 -> 60 s
playTo(0, 60000, 50);
const on = posOf();
assert.ok(on.length >= 10, 'pos sent while the video is on: ' + on.length);
assert.ok(on[on.length - 1] >= 55000, 'pos follows the clock (video on), last ' + on[on.length - 1]);

// video off mid-play (the settings screen): the clock still runs, the sound plays on
d.setVideo(false);
written.length = 0;
playTo(60050, 180000, 50);
const off = posOf();
assert.ok(off.length >= 20, 'pos sent while the video is off: ' + off.length);
assert.ok(off[off.length - 1] >= 175000, 'pos follows the clock (video off), last ' + off[off.length - 1]);
// no gap of more than 6 s between sends
for (let i = 1; i < off.length; i++) assert.ok(off[i] - off[i - 1] <= 6000, 'gap ' + (off[i] - off[i - 1]));
console.log('pos sent with video on: ' + on.length + ', with video off: ' + off.length + ', last ' + off[off.length - 1]);
console.log('test_fetch_pos: ALL PASS');
