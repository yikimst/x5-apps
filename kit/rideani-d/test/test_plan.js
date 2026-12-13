'use strict';
// 0.1.32: the chunk plan. The fetcher's plan (ev plan) lists every chunk before any is cut; a planned chunk is not played
// until it is done (ev chunk). At a chunk's end with the next one not done, the picture waits (waitChunk); when that chunk
// comes, the wait ends and the switch plays it. Stubs only (no anidec, no car).
const assert = require('assert');
const A = require('../anid.js');
const { Daemon, isLib } = A;
const P = Daemon.prototype;
const ID = 'lib-3';
assert.strictEqual(isLib(ID), true);
const pad = (n) => String(n).padStart(6, '0');
const PLAN = [0, 1, 2].map((n) => ({ n, file: pad(n) + '.m4a', video: 'video/' + pad(n) + '.h264',
    index: 'video/' + pad(n) + '.idx', start_ms: n * 12000, dur_ms: 12000, done: false }));

function fake(over) {
    const d = Object.assign(Object.create(P), {
        cur: { id: ID, dir: '/c/lib-3', chunks: [], durationMs: 36000 }, gen: 1, chunkBase: 0, chunkEnd: null,
        playingFile: null, head: null, headFile: false, chunkRec: 0, fullReady: false, headWait: false, elapsed: 0,
        stoppedAt: null, switching: false, paused: false, ticking: true, total: 36000, lastTickAt: Date.now(),
        tickWaiter: null, calls: [], lines: [], child: { stdin: { write: (s) => d.lines.push(s.trim()) } },
        opts: { headMarginMs: 3000, libSwitchMs: 300, tickGapMaxMs: 3000, chunkFiles: true }, log: () => {},
        videoSeekPending: null, videoBehind: false, videoChunk: null, audioIdx: null, doneDue: null, boundaryDue: null,
        waitChunk(ms) { this.calls.push(['waitChunk', ms]); this.headWait = true; return Promise.resolve(); },
        switchToChunk() { this.calls.push(['switchToChunk']); return Promise.resolve(); },
        audio: { replay(f) { this.last = f; return Promise.resolve(); }, seek(ms) { this.seeked = ms; return Promise.resolve(); } },
    });
    return Object.assign(d, over || {});
}
const done = (d, n) => P.onChunk.call(d, d.cur, { n, file: pad(n) + '.m4a', start_ms: n * 12000, dur_ms: 12000,
    rec_end: (n + 1) * 300, video: 'video/' + pad(n) + '.h264', index: 'video/' + pad(n) + '.idx' });

async function main() {
    // 1. the plan lists all chunks, none is finished: nothing plays, nothing opens
    const d = fake();
    P.onPlan.call(d, d.cur, { chunks: PLAN });
    assert.strictEqual(d.cur.chunks.length, 3);
    assert.strictEqual(P.chunkCovers.call(d, 1000), false, 'a planned chunk covers nothing');
    assert.strictEqual(P.chunkIndexAt.call(d, 1000), null);
    assert.strictEqual(P.openVideo.call(d, 0, true), false, 'a chunk not cut yet is not opened');
    assert.deepStrictEqual(d.lines, []);

    // 2. chunk 0 is cut: it plays, chunk 1 is still planned
    done(d, 0);
    assert.strictEqual(P.chunkCovers.call(d, 5000), true);
    assert.strictEqual(P.chunkCovers.call(d, 13000), false);
    assert.strictEqual(P.chunkIndexAt.call(d, 5000), 0);
    assert.strictEqual(P.openVideo.call(d, 0, true), true);
    assert.deepStrictEqual(d.lines.filter((l) => l.startsWith('open ')), ['open 0 /c/lib-3/video/000000.h264 /c/lib-3/video/000000.idx']);

    // 3. the picture reaches chunk 0's end, chunk 1 not cut: the picture waits (no switch)
    P.audioPathFor.call(d, 5000, false);
    d.calls = [];
    d.elapsed = 11500;
    await P.libBoundary.call(d);
    assert.deepStrictEqual(d.calls, [], '0.1.48: no pause for the chunk (no waitChunk): ' + JSON.stringify(d.calls));
    assert.strictEqual(d.nextWait, true, '0.1.48: the boundary waits for the chunk');
    assert.strictEqual(d.headWait, false, '0.1.48: the video is not paused for the sound');

    // 4. chunk 1 arrives: the wait ends and the switch plays it (its real times replace the plan's)
    d.calls = [];
    done(d, 1);
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(d.calls, [['switchToChunk']], 'the switch after the wait: ' + JSON.stringify(d.calls));
    assert.strictEqual(d.cur.chunks[1].done, true);
    assert.strictEqual(d.cur.chunks[1].rec_end, 600);
    assert.strictEqual(d.cur.chunks[2].done, false, 'chunk 2 still planned');

    // 5. a re-sent plan keeps the finished chunks as they are
    P.onPlan.call(d, d.cur, { chunks: PLAN });
    assert.strictEqual(d.cur.chunks[0].done, true);
    assert.strictEqual(d.cur.chunks[0].rec_end, 300);
    assert.strictEqual(d.cur.chunks[2].done, false);

    // 6. a seek into a chunk not cut yet waits for it: the video is not sent a seek; onChunk opens and seeks it
    const e = fake();
    P.onPlan.call(e, e.cur, { chunks: PLAN });
    done(e, 0);
    e.videoSeekPending = null;
    P.anidecSeek.call(Object.assign(e, { child: e.child }), 25000);
    assert.strictEqual(e.videoSeekPending, 25000, 'the seek waits');
    assert.ok(!e.lines.some((l) => l.startsWith('seek ')), 'no seek sent to anidec before the chunk is there');
    done(e, 2);
    assert.strictEqual(e.videoSeekPending, null, 'the seek is taken when its chunk comes');
    assert.ok(e.lines.some((l) => l === 'seek 25000'), 'then the seek: ' + JSON.stringify(e.lines));

    // 7. the fetch is asked for the chunk the picture needs next, when it is not cut yet
    const f = fake();
    const sent = [];
    f.fetcher = { stdin: { write: (x) => sent.push(x) } };
    P.onPlan.call(f, f.cur, { chunks: PLAN });
    done(f, 0);
    P.audioPathFor.call(f, 5000, false);
    f.elapsed = 11500;
    await P.libBoundary.call(f);
    // 0.1.66: the boundary sends the play position (pos); only a seek line would be the old 0.1.43 fault
    assert.deepStrictEqual(sent.filter((l) => l.startsWith('seek')), [], '0.1.43: no seek at a chunk boundary: ' + JSON.stringify(sent));
    f.fetcher = null;
    sent.length = 0;
    P.fetchSeek.call(f, 30000);
    assert.deepStrictEqual(sent, [], 'no fetch: no line');

    // 8. loading while the video's seek waits for its chunk (0.1.33)
    const g = fake();
    g.state = 'playing'; g.fetcher = null; g.fetchedMs = 999999;
    assert.strictEqual(P.isBuffering.call(g), false, 'no wait: not loading');
    g.videoSeekPending = 25000;
    assert.strictEqual(P.isBuffering.call(g), true, 'seek waits for its chunk: loading');

    // 9. anidec's version: its --version line, asked once; no binary or an old one: null
    const fs = require('fs'), os = require('os'), path = require('path');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'anidecver-'));
    const bin = path.join(tmp, 'anidec');
    fs.writeFileSync(bin, '#!/bin/sh\necho f608259\n', { mode: 0o755 });
    const v = fake(); v.opts = Object.assign({}, v.opts, { anidec: bin });
    assert.strictEqual(P.anidecVersion.call(v), 'f608259');
    fs.writeFileSync(bin, '#!/bin/sh\nexit 2\n', { mode: 0o755 });
    const w = fake(); w.opts = Object.assign({}, w.opts, { anidec: bin });
    assert.strictEqual(P.anidecVersion.call(w), null, 'an old binary: null');
    const x = fake(); x.opts = Object.assign({}, x.opts, { anidec: path.join(tmp, 'missing') });
    assert.strictEqual(P.anidecVersion.call(x), null, 'no binary: null');
    fs.rmSync(tmp, { recursive: true, force: true });

    console.log('test_plan: ALL PASS');
}

main().catch((err) => { console.error(err); process.exit(1); });
