'use strict';
// 0.1.26: a library video plays from its own chunk files (anifetch --chunks; anidec `open <id> <video> <index>`):
// the picture chunk opens with the sound chunk; chunk_done moves both on; a seek opens the chunk that holds it; a seek
// to a chunk not fetched yet waits for that chunk. Stubs (no anidec, no car): the lines sent to anidec are checked.
const assert = require('assert');
const A = require('../anid.js');
const { Daemon, isLib } = A;
const P = Daemon.prototype;
const ID = 'lib-3';
assert.strictEqual(isLib(ID), true);
const DIR = '/c/lib-3';
const pad = (n) => String(n).padStart(6, '0');
const CH = [0, 1, 2].map((n) => ({ n, done: true, file: pad(n) + '.m4a', start_ms: n * 12000, dur_ms: 12000,
    video: 'video/' + pad(n) + '.h264', index: 'video/' + pad(n) + '.idx' }));
const OPTS = { chunkFiles: true, headMarginMs: 3000, libSwitchMs: 300, tickGapMaxMs: 3000 };

function fake(chunks, over) {
    const lines = [];
    const cur = { id: ID, dir: DIR, chunks: chunks || [], durationMs: 36000 };
    const d = Object.assign(Object.create(P), {
        cur, gen: 1, chunkBase: 0, chunkEnd: null, playingFile: null, head: null, headFile: false, chunkRec: 0,
        fullReady: true, headWait: false, elapsed: 0, stoppedAt: null, switching: false, paused: false, ticking: true,
        total: 36000, lastTickAt: Date.now(), tickWaiter: null, boundaryDue: null, doneDue: null, audioIdx: null,
        videoChunk: null, videoSeekPending: null, videoBehind: false, lines, calls: [],
        child: { stdin: { write: (s) => lines.push(s.trim()) } }, opts: OPTS, log: () => {},
        waitChunk(ms) { this.calls.push(['waitChunk', ms]); return Promise.resolve(); },
        switchToChunk() { this.calls.push(['switchToChunk']); return Promise.resolve(); },
        libBoundary: P.libBoundary, audio: { replay() { return Promise.resolve(); }, seek() { return Promise.resolve(); } },
    });
    return Object.assign(d, over || {});
}
const opened = (d) => d.lines.filter((l) => l.startsWith('open '));
const switches = (d) => d.calls.filter((c) => c[0] === 'switchToChunk').length;
const vid = (n) => `open ${n} ${DIR}/video/${pad(n)}.h264 ${DIR}/video/${pad(n)}.idx`;

async function main() {
    // 1. the option is off: not chunk mode
    assert.strictEqual(P.chunkMode.call(fake(CH, { opts: Object.assign({}, OPTS, { chunkFiles: false }) })), false);

    // 2. audio and picture start on the same chunk
    const d = fake(CH);
    assert.strictEqual(P.chunkMode.call(d), true);
    assert.strictEqual(P.chunkIndexAt.call(d, 5000), 0);
    assert.strictEqual(P.chunkIndexAt.call(d, 12000), 1);
    assert.strictEqual(P.chunkIndexAt.call(d, 40000), null);
    P.audioPathFor.call(d, 5000, false);
    assert.strictEqual(d.audioIdx, 0);
    P.openVideo.call(d, 0, true);
    assert.deepStrictEqual(d.lines, [vid(0)]);

    // 3. the picture reaches the end of chunk 0: chunk 1 opens with its sound
    d.lines.length = 0;
    await P.onChunkDone.call(d, 0);
    assert.deepStrictEqual(opened(d), [vid(1)]);
    assert.strictEqual(d.videoChunk, 1);
    assert.strictEqual(switches(d), 1);

    // 4. a stale report for chunk 0 is ignored
    d.lines.length = 0;
    await P.onChunkDone.call(d, 0);
    assert.strictEqual(d.lines.length, 0);
    assert.strictEqual(switches(d), 1);

    // 5. a seek near the end of chunk 1 moved the sound to chunk 2: the picture catches up, the sound stays
    d.audioIdx = 2;
    d.lines.length = 0;
    await P.onChunkDone.call(d, 1);
    assert.deepStrictEqual(opened(d), [vid(2)]);
    assert.strictEqual(switches(d), 1, 'no second sound switch');

    // 6. a seek into chunk 0 opens chunk 0, then seeks
    d.lines.length = 0;
    P.anidecSeek.call(d, 3000);
    assert.deepStrictEqual(d.lines, [vid(0), 'seek 3000']);
    assert.strictEqual(d.videoChunk, 0);

    // 7. a seek past the fetched chunks waits; the chunk's arrival opens it and seeks
    d.lines.length = 0;
    P.anidecSeek.call(d, 40000);
    assert.deepStrictEqual(d.lines, []);
    assert.strictEqual(d.videoSeekPending, 40000);
    P.onChunk.call(d, d.cur, { file: '000003.m4a', start_ms: 36000, dur_ms: 12000, video: 'video/000003.h264', index: 'video/000003.idx', n: 3 });
    assert.strictEqual(d.videoSeekPending, null);
    assert.deepStrictEqual(d.lines, [vid(3), 'seek 40000']);

    // 0.1.80: the seek's sound switch (seekAudio) is async: let it finish before step 8 (it clears `switching`)
    await new Promise((r) => setImmediate(r));
    // 8. chunk_done while the player waits (headWait): kept; taken when the wait ends
    d.lines.length = 0;
    d.videoChunk = 3; d.audioIdx = 3; d.headWait = true; d.chunkEnd = 48000;   // chunk 3 is the last one there
    await P.onChunkDone.call(d, 3);
    assert.strictEqual(d.doneDue, 3);
    assert.strictEqual(d.lines.length, 0);
    d.headWait = false;
    d.fullReady = false;   // chunk 4 may still come: the player waits for it
    await P.dueBoundary.call(d);
    assert.strictEqual(d.doneDue, null);
    assert.strictEqual(d.nextWait, true, 'no chunk 4 yet: the boundary waits (0.1.48)');
    assert.ok(!d.calls.some((c) => c[0] === 'waitChunk'), 'no waitChunk: the video is not paused for the sound');

    console.log('test_chunk_files: ALL PASS');
}
main().catch((e) => { console.error(e); process.exit(1); });

// 9. isReady: a chunk-file video is ready when every chunk's files are there (chunks.json written last)
{
    const fs = require('fs'), os = require('os'), path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunkready-'));
    fs.mkdirSync(path.join(dir, 'video')); fs.mkdirSync(path.join(dir, 'audio'));
    const list = [{ n: 0, file: '000000.m4a', audio: 'audio/000000.m4a', video: 'video/000000.h264', index: 'video/000000.idx' },
        { n: 1, file: '000001.m4a', audio: 'audio/000001.m4a', video: 'video/000001.h264', index: 'video/000001.idx' }];
    fs.writeFileSync(path.join(dir, 'video/000000.h264'), 'x'); fs.writeFileSync(path.join(dir, 'video/000000.idx'), 'x');
    fs.writeFileSync(path.join(dir, 'audio/000000.m4a'), 'x');
    fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify({ complete: false, chunks: list }));
    assert.strictEqual(A.isReady(dir), false, 'still fetching');
    fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify({ complete: true, chunks: list }));
    assert.strictEqual(A.isReady(dir), false, 'chunk 1 missing');
    fs.writeFileSync(path.join(dir, 'video/000001.h264'), 'x'); fs.writeFileSync(path.join(dir, 'video/000001.idx'), 'x');
    fs.writeFileSync(path.join(dir, 'audio/000001.m4a'), 'x');
    assert.strictEqual(A.isReady(dir), true);
    console.log('test_chunk_files: isReady ok');
}
