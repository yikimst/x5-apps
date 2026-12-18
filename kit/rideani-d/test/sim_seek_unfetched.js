'use strict';
// stage 2: a seek into a chunk not fetched yet. The seek's place must hold: a sound tick that still shows the old place
// (the player has not moved yet) must not move the clock back, and the picture must not be restarted at the old place.
const path = require('path');
const file = process.argv[2];
const { Daemon } = require(file);
let fails = 0;
const check = (n, ok, i) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (i !== undefined ? '  (' + JSON.stringify(i) + ')' : '')); if (!ok) fails++; };

// 4 chunks of 300000 ms; fetched through chunk index 1 (up to 600000 ms)
const chunks = [0, 1, 2, 3].map((k) => ({ file: 'chunk' + k, start_ms: k * 300000, dur_ms: 300000 }));
const d = Object.create(Daemon.prototype);
const calls = [];
Object.assign(d, {
    opts: { log: () => {}, fetchRetryMs: [], cacheDir: '/tmp' },
    log: () => {}, emit: () => {}, sendState: () => {}, setState: () => {}, state: 'playing',
    cur: { id: 'lib-12', chunks: chunks, durationMs: 1200000, dir: '/tmp/x', rect: '1280x720' },
    child: { kill: () => {} }, ticking: true, paused: false, seekWait: false, replayingNow: () => false, waiting: () => false,
    elapsed: 0, stoppedAt: null, heldAt: null, total: 1200000, lastTickAt: Date.now(), videoBehind: false,
    videoSeekPending: null, fetchedMs: 600000, anidecKnew: 600000, vidSeek: null, vidAnchor: { ms: 0, wall: Date.now(), run: true },
    chunkBase: 0, played: 0, buffering: false, isBuffering: () => false, chunkEnd: 300000, switching: false, tickWaiter: null,
    doneDue: null, settle: null, restart: null, posSent: 0, lastProgress: Date.now(), total: 1200000,
    chunkMode: () => true,
    chunkIndexAt: (ms) => (ms < 600000 ? Math.floor(ms / 300000) : null),
    openVideo: (at) => calls.push(['openVideo', at]),
    fetchSeek: (ms) => calls.push(['fetchSeek', ms]),
    toYtdec: (m) => calls.push(['toYtdec', m]),
    killYtdec: () => calls.push(['killYtdec']),
    spawnAnidec: (ms) => calls.push(['spawnAnidec', ms]),
    restream: () => {}, outsideRam: () => false, seekAudio: async (ms) => calls.push(['seekAudio', ms]),
    sendFetchPos: () => {}, armLibSwitch: () => {}, dueBoundary: () => {}, heldOn: () => {}, firstTime: () => {},
    killTimer: () => {},
});
d.dropped = Daemon.prototype.dropped; d.videoPos = Daemon.prototype.videoPos; d.vidPause = Daemon.prototype.vidPause;
d.vidRun = Daemon.prototype.vidRun; d.anidecSeek = Daemon.prototype.anidecSeek; d.checkBuffering = Daemon.prototype.checkBuffering;
d.seek = Daemon.prototype.seek; d.onTime = Daemon.prototype.onTime; d.isBuffering = () => false;
d.lib = () => ({});

(async () => {
    await d.seek(950720);
    check('seek to 950720 (not fetched): the seek waits for its chunk', d.videoSeekPending === 950720, d.videoSeekPending);
    check('seek: the clock is the seek place', d.elapsed === 950720, d.elapsed);
    check('seek: no picture restart at the old place', !calls.some((c) => c[0] === 'spawnAnidec'), calls);

    // the sound's tick still shows the old place (the player has not moved yet)
    d.lastTickAt = Date.now();
    d.onTime({ elapsed: 5000, total: 1200000 });
    check('old sound tick does not move the clock back', d.elapsed >= 950000, d.elapsed);

    d.checkBuffering();
    check('no restart at an old place after the tick', !calls.some((c) => c[0] === 'spawnAnidec' && c[1] < 900000), calls.filter((c) => c[0] === 'spawnAnidec'));
    console.log(fails ? fails + ' failed' : 'all passed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL harness error: ' + (e && e.stack || e)); process.exit(2); });
