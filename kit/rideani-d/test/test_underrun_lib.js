'use strict';
// 0.1.30: a library's sound underrun (ITEM_BUFFER_UNDERRUN) is a sound event. The sound starts again at the video's
// current time; the video is never paused, seeked, resumed or failed by it. Stubs only (no anidec, no car).
const assert = require('assert');
const A = require('../anid.js');
const { Daemon } = A;
const P = Daemon.prototype;
const ID = 'lib-3';
const DIR = '/c/lib-3';
const pad = (n) => String(n).padStart(6, '0');
const CH = [0, 1, 2].map((n) => ({ n, file: pad(n) + '.m4a', start_ms: n * 12000, dur_ms: 12000,
    video: 'video/' + pad(n) + '.h264', index: 'video/' + pad(n) + '.idx' }));
const OPTS = { chunkFiles: true, headMarginMs: 3000, libSwitchMs: 300, tickGapMaxMs: 3000, underrunWaitMs: 10 };

function fake(over) {
    const lines = [];
    const calls = [];
    const d = Object.assign(Object.create(P), {
        cur: { id: ID, dir: DIR, chunks: CH, durationMs: 36000 }, gen: 1, state: 'playing', chunkBase: 0, chunkEnd: 12000,
        playingFile: null, head: null, headFile: false, chunkRec: 0, fullReady: true, headWait: false, elapsed: 5000,
        stoppedAt: null, switching: false, paused: false, ticking: true, total: 36000, lastTickAt: Date.now(),
        tickWaiter: null, recovering: false, sawPlay: true, underruns: [], replaying: null, videoChunk: 0,
        lines, calls, child: { stdin: { write: (s) => lines.push(s.trim()) } }, opts: OPTS, log: () => {},
        setState(s) { calls.push(['setState', s]); this.state = s; },
        failPlayback(m) { calls.push(['failPlayback', m]); return Promise.resolve(); },
        recover() { calls.push(['recover']); return Promise.resolve(); },
        waitChunk() { calls.push(['waitChunk']); return Promise.resolve(); },
        audio: {
            release() { calls.push(['release']); return Promise.resolve(); },
            play(file) { calls.push(['play', file]);
                setTimeout(() => { if (d.tickWaiter) { const w = d.tickWaiter; d.tickWaiter = null; w(); } }, 5);
                return Promise.resolve(); },
            seek(ms) { calls.push(['seek', ms]); return Promise.resolve(); },
        },
    });
    return Object.assign(d, over || {});
}
const toVideo = (d) => d.lines.filter((l) => /^(pause|resume|seek|open|chunk)/.test(l));
const count = (d, name) => d.calls.filter((c) => c[0] === name).length;

async function main() {
    // 1. one underrun on a library: the sound starts again at the video's time, the video is not touched
    const d = fake();
    await P.onPlaybackError.call(d, { event: 'ITEM_BUFFER_UNDERRUN' });
    assert.deepStrictEqual(toVideo(d), [], 'the video got a command: ' + JSON.stringify(toVideo(d)));
    assert.strictEqual(count(d, 'failPlayback'), 0);
    assert.strictEqual(count(d, 'recover'), 0);
    assert.strictEqual(count(d, 'waitChunk'), 0);
    assert.strictEqual(d.state, 'playing');
    assert.strictEqual(count(d, 'release'), 1);
    const play = d.calls.find((c) => c[0] === 'play');
    assert.ok(play && play[1].endsWith('000000.m4a'), 'the sound chunk at 5000 ms: ' + (play && play[1]));
    const seek = d.calls.find((c) => c[0] === 'seek');
    assert.ok(seek && seek[1] >= 5000 && seek[1] < 5500, 'sound seeked to the video time: ' + (seek && seek[1]));
    assert.strictEqual(d.recovering, false, 'recovering flag cleared');

    // 2. underruns again and again: never a failure, never a video command
    const e = fake();
    for (let i = 0; i < 5; i++) await P.onPlaybackError.call(e, { event: 'ITEM_BUFFER_UNDERRUN' });
    assert.strictEqual(count(e, 'failPlayback'), 0, 'five underruns failed the play');
    assert.deepStrictEqual(toVideo(e), []);
    assert.strictEqual(count(e, 'play'), 5);

    // 3. paused: ignored (no sound restart, no video command)
    const f = fake({ paused: true });
    await P.onPlaybackError.call(f, { event: 'ITEM_BUFFER_UNDERRUN' });
    assert.strictEqual(count(f, 'play'), 0);
    assert.deepStrictEqual(toVideo(f), []);
    assert.strictEqual(count(f, 'failPlayback'), 0);

    // 4. any other sound error on a library (unplayable, no data): the sound restarts, the video is not failed
    const g = fake();
    await P.onPlaybackError.call(g, { event: 'ITEM_UNPLAYABLE' });
    assert.strictEqual(count(g, 'failPlayback'), 0, 'an unplayable sound failed the video');
    assert.deepStrictEqual(toVideo(g), []);
    assert.strictEqual(count(g, 'play'), 1);

    // 5. sound errors again and again: restarts stop at the cap in a minute; still no video command, no failure
    const h = fake();
    for (let i = 0; i < 15; i++) await P.onPlaybackError.call(h, { event: 'ITEM_NO_DATA' });
    assert.strictEqual(count(h, 'play'), 10, 'restarts capped at 10 a minute: ' + count(h, 'play'));
    assert.strictEqual(count(h, 'failPlayback'), 0);
    assert.deepStrictEqual(toVideo(h), []);

    console.log('test_underrun_lib: ALL PASS');
}

main().catch((err) => { console.error(err); process.exit(1); });
