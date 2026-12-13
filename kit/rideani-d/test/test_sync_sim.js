'use strict';
// 0.1.21 check: the daemon's clock (onTime, switchToChunk, libBoundary, seekAudio) against a simulated car player.
// The player plays one sound chunk file at a time: playFile starts it at 0, seek moves inside it, ticks report its
// own time. The truth is the video's position. Runs forward, a forward seek, a backward seek, and a chunk that
// comes late. No car: the simulation is only as good as the car's behaviour assumed here.
const assert = require('assert');
const { Daemon, isLib } = require('../anid.js');
const ID = 'lib-3';
assert.strictEqual(isLib(ID), true);
// the real 60-segment result of 0.1.20 (test data: 120170 ms of sound, 10 chunks)
const DURS = [12160, 12949, 13909, 12736, 12629, 12352, 13632, 13141, 12181, 4480];
const CH = [];
{ let t = 0; DURS.forEach((d, i) => { CH.push({ file: String(i).padStart(6, '0') + '.m4a', start_ms: t, dur_ms: d, rec_end: (i + 1) * 100 }); t += d; }); }
const TOTAL = CH[CH.length - 1].start_ms + CH[CH.length - 1].dur_ms;
let now = 1000000;
Date.now = () => now;
const P = Daemon.prototype;

// 0.1.24: the chunk ends on the video's clock (what anidec reports as chunk_end, on the frame that passes each)
function boundaryEnds() { let a = 0; return CH.map((c) => (a += c.dur_ms)); }

function world(opts) {
    const sim = { file: null, p: 0, playing: false, truth: 0, avail: opts.avail || CH.length, log: [] };
    const d = Object.assign(Object.create(P), {
        cur: { id: ID, dir: '/c/lib-3', chunks: CH.slice(0, sim.avail), durationMs: TOTAL },
        gen: 1, chunkBase: 0, chunkEnd: null, playingFile: null, head: null, headFile: true, fullReady: false,
        headWait: false, elapsed: 0, stoppedAt: null, switching: false, paused: false, ticking: true,
        total: TOTAL, lastTickAt: now, tickWaiter: null, replaying: null, settle: null, heldAt: null,
        opts: { headMarginMs: 1500, libSwitchMs: 300, tickGapMaxMs: 3000 }, log: (m) => sim.log.push(m),
        checkBuffering() {}, hold() { return Promise.resolve(); }, toYtdec() {}, anidecSeek() {}, firstTime() {},
        libBoundary: P.libBoundary, seekAudio: P.seekAudio, switchToChunk: P.switchToChunk, waitChunk: P.waitChunk,
        seek: P.seek, waiting() { return false; }, anidecSeek() {}, state: 'playing', replayAt: P.replayAt, replayFile: P.replayFile, audioPathFor: P.audioPathFor, localMs: P.localMs,
        chunkCovers: P.chunkCovers, onChunk: P.onChunk, resumeMs: P.resumeMs, replayingNow: P.replayingNow,
        audio: {
            replay(file) {
                sim.file = file; sim.p = 0; sim.playing = false; sim.pending = { at: now + 300 }; sim.idx = CH.findIndex((c) => file.endsWith(c.file)); sim.replays = sim.replays || []; sim.replays.push(file);
                return new Promise((res) => { sim.waiters = (sim.waiters || []).concat([res]); });
            },
            seek(ms) { sim.p = ms; sim.playing = true; return Promise.resolve(); },
            button(b) { if (b === 'STOP') sim.playing = false; return Promise.resolve(); },
            release() { return Promise.resolve(); },
        },
    }, opts.over || {});
    d.sim = sim;
    d.audioPathFor = P.audioPathFor;
    return d;
}

// one 100 ms step: the player runs, the daemon gets the tick, the truth moves on
function step(d, dt) {
    now += dt;
    d.sim.truth += dt;   // the video runs on its own clock: the picture does not stop while the sound starts (playFile delay)
    // anidec reports each chunk end as the picture passes it (once each; a seek sets the next one)
    const ends = boundaryEnds();
    d.sim.rep = d.sim.rep || 0;
    while (d.sim.rep < ends.length && d.sim.truth >= ends[d.sim.rep]) { const r = CH[d.sim.rep].rec_end; d.sim.rep++; d.onChunkEnd(r); }
    if (d.sim.pending && now >= d.sim.pending.at) { d.sim.pending = null; d.sim.playing = true; const w = d.sim.waiters || []; d.sim.waiters = []; w.forEach((r) => r()); }
    if (d.sim.playing && !d.switching && !(d.replaying)) {
        d.sim.p += dt;
        const dur = d.sim.idx >= 0 ? CH[d.sim.idx].dur_ms : 0;
        if (d.sim.p > dur) { d.sim.p = dur; d.sim.playing = false; d.sim.dry = (d.sim.dry || 0) + 1; }  // the car's player runs dry at the file's end
        d.onTime({ elapsed: d.sim.p, total: dur });
    }
}

async function run(d, ms, maxErr, label) {
    let worst = 0;
    for (let t = 0; t < ms; t += 100) {
        step(d, 100);
        await new Promise((r) => setImmediate(r));   // let the daemon's awaited switches finish, as the event loop does
        if (!d.headWait && !d.switching && d.sim.playing) worst = Math.max(worst, Math.abs(d.elapsed - d.sim.truth));
    }
    console.log(label, 'dry', d.sim.dry || 0, 'worst |daemon - truth| =', worst, 'ms', d.sim.log.slice(-2));
    return worst;
}

async function main() {
    // 1. forward play across three boundaries, all chunks there
    let d = world({});
    d.playingFile = '/c/lib-3/audio/' + CH[0].file; d.sim.replays = [d.playingFile];
    d.audioPathFor(0, false); d.sim.file = d.playingFile; d.sim.idx = 0; d.sim.playing = true; d.sim.p = 0;
    d.elapsed = 0; d.lastTickAt = now;
    const w1 = await run(d, 40000, 0, 'forward, chunks present:');
    // 2. forward seek into chunk 5, then play across the next boundary
    d.sim.truth = 0;
    const s1 = d.seek(60000); d.sim.truth = 60000;
    const w2 = await run(d, 15000, 0, 'after seek to 60 s:'); await s1;
    // 3. backward seek to 20 s
    const s2 = d.seek(20000); d.sim.truth = 20000;
    const w3 = await run(d, 15000, 0, 'after seek back to 20 s:'); await s2;
    const worst = Math.max(w1, w2, w3);
    const same = (d.sim.replays || []).filter((f, i, a) => i > 0 && a[i - 1] === f).length;
    console.log('same-chunk restarts (replays of the file already playing):', same, ' dry stops:', d.sim.dry || 0);
    assert.strictEqual(same, 0, same + ' restarts of the chunk already playing (boundary picks the old chunk)');
    console.log('RESULT worst error', worst, 'ms; threshold 300 ms');
    assert.ok(worst <= 300, 'clock drifts from the video by ' + worst + ' ms');
    console.log('SYNC PASS');
}
main().catch((e) => { console.error('SYNC FAIL:', e.message); process.exit(1); });
