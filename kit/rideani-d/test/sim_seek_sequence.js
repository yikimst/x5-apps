'use strict';
// stage 2b: the car's seek sequence (950720, 817701, 891963, with fetched through 600000 ms). After each seek, a stale sound
// tick (old place 5000 ms) must not move the clock or restart the picture at an old place.
const path = require('path');
const file = process.argv[2];
const { Daemon } = require(file);
let fails = 0;
const check = (n, ok, i) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (i !== undefined ? '  (' + JSON.stringify(i) + ')' : '')); if (!ok) fails++; };
const chunks = [0, 1, 2, 3].map((k) => ({ file: 'chunk' + k, start_ms: k * 300000, dur_ms: 300000, done: k < 2, video: 'v' + k, index: 'i' + k }));
const d = Object.create(Daemon.prototype);
const calls = [];
Object.assign(d, {
    opts: { log: () => {}, fetchRetryMs: [], cacheDir: '/tmp' },
    log: () => {}, emit: () => {}, sendState: () => {}, setState: () => {}, state: 'playing',
    cur: { id: 'lib-12', chunks: chunks, durationMs: 1200000, dir: '/tmp/x', rect: '1280x720' },
    child: { kill: () => {} }, ticking: true, paused: false, seekWait: false, replayingNow: () => false, waiting: () => false,
    elapsed: 0, stoppedAt: null, heldAt: null, total: 1200000, lastTickAt: Date.now(), videoBehind: false,
    videoSeekPending: null, fetchedMs: 600000, anidecKnew: 600000, vidSeek: null, vidAnchor: null,
    chunkBase: 0, played: 0, buffering: false, chunkEnd: 300000, switching: false, tickWaiter: null,
    doneDue: null, settle: null, restart: null, posSent: 0, lastProgress: Date.now(),
    isBuffering: () => false, lib: () => ({}), chunkMode: () => true,
    chunkIndexAt: (ms) => { const k = chunks[Math.floor(ms / 300000)]; return k && k.done ? Math.floor(ms / 300000) : null; },
    openVideo: (at) => { calls.push(['openVideo', at]); return true; },
    fetchSeek: (ms) => calls.push(['fetchSeek', ms]),
    toYtdec: (m) => calls.push(['toYtdec', m]), killYtdec: () => {},
    spawnAnidec: (ms) => calls.push(['spawnAnidec', ms]),
    restream: () => {}, outsideRam: () => false, seekAudio: async (ms) => calls.push(['seekAudio', ms]),
    sendFetchPos: () => {}, armLibSwitch: () => {}, dueBoundary: () => {}, heldOn: () => {}, firstTime: () => {},
});
['dropped', 'videoPos', 'vidPause', 'vidRun', 'anidecSeek', 'checkBuffering', 'seek', 'onTime'].forEach((k) => { d[k] = Daemon.prototype[k]; });
(async () => {
    for (const target of [950720, 817701, 891963]) {
        calls.length = 0;
        await d.seek(target);
        d.lastTickAt = Date.now();
        d.onTime({ elapsed: 5000, total: 1200000 });     // the sound still at the old place
        d.checkBuffering();
        check('seek ' + target + ': the clock holds at the seek', d.elapsed >= target - 1000, d.elapsed);
        check('seek ' + target + ': the wait is for its chunk', d.videoSeekPending === target, d.videoSeekPending);
        check('seek ' + target + ': no restart at an old place', !calls.some((c) => c[0] === 'spawnAnidec' && c[1] < target - 1000), calls.filter((c) => c[0] === 'spawnAnidec'));
    }
    console.log(fails ? fails + ' failed' : 'all passed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL harness error: ' + (e && e.stack || e)); process.exit(2); });
