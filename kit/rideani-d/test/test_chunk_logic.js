'use strict';
// 0.1.15: the library's sound chunks in the daemon (audioPathFor, chunkCovers, onChunk, libBoundary, seekAudio, onTime clock); stubs, no car
const assert = require('assert');
const A = require('../anid.js');
const { Daemon, isLib } = A;
const ID = 'lib-3';
assert.strictEqual(isLib(ID), true, 'lib-3 must be a library id');
const CH = [
    { done: true, file: '000000.m4a', start_ms: 0, dur_ms: 11925, rec_end: 100 },
    { done: true, file: '000001.m4a', start_ms: 11925, dur_ms: 11989, rec_end: 200 },
    { done: true, file: '000002.m4a', start_ms: 23914, dur_ms: 6122, rec_end: 300 },
];
function fake(chunks, over) {
    const cur = { id: ID, dir: '/c/lib-3', chunks: chunks || [], durationMs: 30036 };
    const d = Object.assign(Object.create(Daemon.prototype), {
        cur, gen: 1, chunkBase: 0, chunkEnd: null, playingFile: null, head: null, headFile: false,
        fullReady: false, headWait: false, elapsed: 0, stoppedAt: null, switching: false,
        paused: false, ticking: true, total: 30036, lastTickAt: Date.now(), tickWaiter: null,
        opts: { headMarginMs: 3000, libSwitchMs: 300, tickGapMaxMs: 3000 }, log: () => {}, calls: [],
        waitChunk(ms) { this.calls.push(['waitChunk', ms]); return Promise.resolve(); },
        switchToChunk() { this.calls.push(['switchToChunk']); return Promise.resolve(); },
        libBoundary: Daemon.prototype.libBoundary,
        audio: { replay(f) { this.last = f; this.calls = this.calls || []; return Promise.resolve(); }, seek(ms) { this.seeked = ms; return Promise.resolve(); } },
    }, over || {});
    d.audio.calls = [];
    return d;
}
const P = Daemon.prototype;
// 1. audioPathFor picks the chunk and sets the clock fields
let d = fake(CH);
let f = P.audioPathFor.call(d, 0, false);
assert.ok(f.endsWith('audio/000000.m4a'), f);
assert.strictEqual(d.chunkBase, 0); assert.strictEqual(d.chunkEnd, 11925);
assert.strictEqual(d.headFile, true); assert.strictEqual(d.head, null);
f = P.audioPathFor.call(d, 12000, false);
assert.ok(f.endsWith('audio/000001.m4a'), f);
assert.strictEqual(d.chunkBase, 11925); assert.strictEqual(d.chunkEnd, 23914);
assert.strictEqual(P.localMs.call(d, 12000), 75);
f = P.audioPathFor.call(d, 30000, false);
assert.ok(f.endsWith('audio/000002.m4a'), f);
assert.strictEqual(P.localMs.call(d, 30000), 6086);
// past the last chunk: clamps to the last one (seekAudio guards it)
f = P.audioPathFor.call(d, 40000, false);
assert.ok(f.endsWith('audio/000002.m4a'));
// no chunks: a placeholder path, not a crash
d = fake([]);
assert.ok(P.audioPathFor.call(d, 0, false).endsWith('none.m4a'));
// non-library keeps the old names
d = fake(CH, { cur: { id: 'abc', dir: '/c/abc' } });
assert.ok(P.audioPathFor.call(d, 0, true).endsWith('audio.head.m4a'));
assert.ok(P.audioPathFor.call(d, 0, false).endsWith('audio.m4a'));
// 2. chunkCovers
d = fake(CH);
assert.strictEqual(P.chunkCovers.call(d, 29999), true);
assert.strictEqual(P.chunkCovers.call(d, 30036), false);
assert.strictEqual(P.chunkCovers.call(fake([]), 0), false);
// 3. onChunk: switches when the picture waits at a covered point
// 0.1.18: waiting at chunk 0's tail (chunkEnd 11925): the next chunk's arrival switches, at its start
d = fake(CH.slice(0, 1), { headWait: true, elapsed: 11000, chunkEnd: 11925 });
P.onChunk.call(d, d.cur, { done: true, file: '000001.m4a', start_ms: 11925, dur_ms: 11925 });
assert.strictEqual(d.cur.chunks.length, 2);
assert.deepStrictEqual(d.calls, [['switchToChunk']]);
// 0.1.21: no forced elapsed jump: the switch carries the next chunk's start (libNext), not the early clock
assert.strictEqual(d.libNext, 11925, 'the next chunk starts the play');
assert.strictEqual(d.elapsed, 11000, 'the clock is not moved by the boundary itself');
// not covered yet (the chunk that came ends before chunkEnd): no switch
d = fake([], { headWait: true, elapsed: 11000, chunkEnd: 11925 });
P.onChunk.call(d, d.cur, { done: true, file: '000000.m4a', start_ms: 0, dur_ms: 11925 });
assert.deepStrictEqual(d.calls, []);
// 0.1.18: the video's last chunk ended and all chunks are there: nothing to wait for or switch to
d = fake(CH.slice(0, 1), { chunkEnd: 11925, elapsed: 11000, fullReady: true });
P.libBoundary.call(d);
assert.deepStrictEqual(d.calls, []);
// not waiting: no switch
d = fake([], { headWait: false, elapsed: 0 });
P.onChunk.call(d, d.cur, { done: true, file: '000000.m4a', start_ms: 0, dur_ms: 11925 });
assert.deepStrictEqual(d.calls, []);
// 4. libBoundary: next chunk missing -> wait at elapsed; present -> switch
d = fake(CH.slice(0, 1), { chunkEnd: 11925, elapsed: 11000 });
return_(P.libBoundary.call(d)).then(() => {
    assert.deepStrictEqual(d.calls, [['waitChunk', 11000]]);
    const d2 = fake(CH.slice(0, 2), { chunkEnd: 11925, elapsed: 11000 });
    return P.libBoundary.call(d2).then(() => {
        assert.deepStrictEqual(d2.calls, [['switchToChunk']]);
        // 5. seekAudio: not fetched there -> waits
        const d3 = fake(CH.slice(0, 1), { elapsed: 0 });
        return P.seekAudio.call(d3, 20000).then(() => {
            assert.deepStrictEqual(d3.calls, [['waitChunk', 20000]]);
            // covered -> replays the other chunk and seeks inside it
            const d4 = fake(CH.slice(0, 2), { elapsed: 0 });
            return P.seekAudio.call(d4, 15000).then(() => {
                assert.ok(d4.audio.last.endsWith('audio/000001.m4a'), d4.audio.last);
                assert.ok(Math.abs(d4.audio.seeked - 3075) <= 5, 'seek ' + d4.audio.seeked); // (wall clock between the calls)
                // same chunk: no replay, seek only
                d4.audio.last = null;
                return P.seekAudio.call(d4, 16000).then(() => {
                    assert.strictEqual(d4.audio.last, null);
                    assert.strictEqual(d4.audio.seeked, 4075);
                    // 6. onTime maps the chunk's own clock to the video's
                    const d5 = fake(CH.slice(0, 2), { elapsed: 0, chunkBase: 11925, chunkEnd: 23914 });
                    d5.total = 11989; // (the chunk player's own total)
                    P.onTime.call(d5, { elapsed: 1000, total: 11989 });
                    assert.strictEqual(d5.elapsed, 12925, 'chunk clock + base');
                    // 0.1.24: the boundary is anidec's chunk_end report (onChunkEnd), not the clock: a clock near the end does nothing
                    const d5b = fake(CH, { elapsed: 0, chunkBase: 11925, chunkEnd: 23914 }); d5b.total = 11989;
                    P.onTime.call(d5b, { elapsed: 11700, total: 11989 });
                    assert.deepStrictEqual(d5b.calls, [], 'no switch from the clock');
                    // the report of the chunk's end: the next chunk is there, so the switch
                    const d6 = fake(CH, { elapsed: 0, chunkBase: 11925, chunkEnd: 23914, chunkRec: 200 });
                    d6.total = 11989;
                    P.onChunkEnd.call(d6, 200);
                    assert.deepStrictEqual(d6.calls, [['switchToChunk']]);
                    // the report of the chunk's end, the next one not there yet: the picture waits for it at that point
                    const d7 = fake(CH.slice(0, 2), { elapsed: 23914, chunkBase: 11925, chunkEnd: 23914, chunkRec: 200 }); d7.total = 11989;
                    P.onChunkEnd.call(d7, 200); assert.deepStrictEqual(d7.calls, [['waitChunk', 23914]]);
                    // an old or other chunk's end: nothing
                    const d8 = fake(CH, { elapsed: 0, chunkBase: 11925, chunkEnd: 23914, chunkRec: 200 }); d8.total = 11989;
                    P.onChunkEnd.call(d8, 100); assert.deepStrictEqual(d8.calls, []);
                    // 0.1.25: a report during a switch is kept and taken when the switch ends (not dropped)
                    const d9 = fake(CH, { elapsed: 0, chunkBase: 11925, chunkEnd: 23914, chunkRec: 200, switching: true });
                    d9.total = 11989;
                    P.onChunkEnd.call(d9, 200);
                    assert.deepStrictEqual(d9.calls, [], 'kept, not acted on, during a switch');
                    assert.strictEqual(d9.boundaryDue, 200);
                    d9.switching = false;
                    P.dueBoundary.call(d9);
                    assert.deepStrictEqual(d9.calls, [['switchToChunk']], 'taken when the switch ends');
                    assert.strictEqual(d9.boundaryDue, null);
                    console.log('ALL PASS (logic)');
                });
            });
        });
    });
}).catch((e) => { console.error('FAIL', e.message); process.exit(1); });
function return_(p) { return Promise.resolve(p); }
