'use strict';
// Synthetic library: N chunks of 6 s with made-up video/index/audio files (MGYI index, 17-byte records).
// Several skips in a row, each to a chunk that is not fetched yet; the rest of the chunks arrive one by one in the
// background after each skip. Counts the wait episodes (seekWait / nextWait) per skip and how long each one lasted.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Daemon } = require('../anid.js');

const FAKE = path.join(__dirname, 'fake_anidec_chunks.js');
const N = 20, CHUNK_MS = 6000;
const ARRIVE_MS = 50;             // a background chunk arrives this long after the previous one
const SKIPS = [10, 16, 4, 18];    // chunk numbers to skip to, in order (none fetched when skipped to)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skipsynth-'));
process.env.FAKE_ANIDEC_LOG = path.join(tmp, 'fake.log');
fs.writeFileSync(process.env.FAKE_ANIDEC_LOG, '');
const dir = path.join(tmp, 'lib-syn');
fs.mkdirSync(path.join(dir, 'video'), { recursive: true });
fs.mkdirSync(path.join(dir, 'audio'), { recursive: true });
const chunks = [];
for (let i = 0; i < N; i++) {
    const name = String(i).padStart(6, '0');
    const start = i * CHUNK_MS;
    const recs = 10;
    const head = Buffer.alloc(32); head.write('MGYI', 0); head.writeUInt16LE(1, 4); head.writeUInt32LE(recs, 16);
    const rec = Buffer.alloc(17 * recs);
    for (let k = 0; k < recs; k++) {
        rec.writeUInt32LE(start + k * 600, k * 17);
        rec.writeBigUInt64LE(BigInt(k * 100), k * 17 + 4);
        rec.writeUInt32LE(100, k * 17 + 12);
        rec.writeUInt8(k === 0 ? 1 : 0, k * 17 + 16);
    }
    fs.writeFileSync(path.join(dir, 'video', name + '.h264'), Buffer.alloc(1000, i & 0xff));
    fs.writeFileSync(path.join(dir, 'video', name + '.idx'), Buffer.concat([head, rec]));
    fs.writeFileSync(path.join(dir, 'audio', name + '.m4a'), Buffer.alloc(500, i & 0xff));
    chunks.push({ n: i, file: 'video/' + name + '.h264', index: 'video/' + name + '.idx', video: 'video/' + name + '.h264',
        start_ms: start, dur_ms: CHUNK_MS, rec_end: start + CHUNK_MS, done: i < 2 });
}
fs.writeFileSync(path.join(dir, 'chunks.json'), JSON.stringify({ chunks }));

const logs = [];
let gen = 0;
const A = {
    file: null, pos: 0, playing: false, calls: [],
    replay(f) { this.file = f; this.pos = 0; this.playing = true; this.calls.push(['replay', path.basename(f)]); return Promise.resolve(); },
    play(f) { this.file = f; this.pos = 0; this.playing = true; return Promise.resolve(); },
    seek(ms) { this.pos = ms; this.calls.push(['seek', ms]); return Promise.resolve(); },
    button(b) { this.playing = false; return Promise.resolve(); },
    release() { this.playing = false; return Promise.resolve(); },
};
const d = Object.assign(Object.create(Daemon.prototype), {
    opts: { anidec: FAKE, logDir: tmp, stateDir: path.join(tmp, 'state'), cacheDir: path.join(tmp, 'cache'), chunkFiles: true,
        noSetuid: true, log: (m) => logs.push(m), watchdogMs: 1e9 },
    log: (m) => logs.push(Date.now() % 1000000 + ' ' + m), ring: [], emit() {}, setState(s) { this.state = s; }, savePos() {}, ping() {},
    rmTree(p) { fs.rmSync(p, { recursive: true, force: true }); },
    sendPositions() {}, prune() {}, pumpDownload() {}, checkBuffering() {}, catchUp() {}, feedPos() {},
    skipSegments() { return false; }, audio: A, ticking: true, state: 'playing', gen: 1, paused: false,
    seekWait: false, nextWait: false, videoOn: true, child: null, lastProgress: Date.now(), played: 0, eof: false,
    elapsed: 0, total: N * CHUNK_MS, fetchedMs: Infinity, videoBehind: false, lastTickAt: Date.now(),
    chunkBase: 0, chunkEnd: null, playingFile: null, boundaryDue: null, doneDue: null, switching: false,
    fetchSeek(ms) { fetchStarts.push(ms); }, sendFetchPos() {},
    cur: { id: 'lib-3', title: 'syn', dir, vdir: dir, rect: '0,0,1920,1080', fill: false, noUpscale: false, chunks },
});
const fetchStarts = [];
const timer = setInterval(() => {
    if (!A.playing || !d.ticking) return;
    A.pos += 50;
    d.onTime({ elapsed: A.pos, total: d.total });
}, 50);

// background fetch from `from`: each chunk is marked done and handed to onChunk, one ARRIVE_MS apart; a new skip
// bumps `gen` and cancels the previous chain
function fetchFrom(from) {
    const my = ++gen;
    const step = (i) => {
        if (my !== gen || i >= N) return;
        setTimeout(() => {
            if (my !== gen) return;
            const c = chunks[i];
            if (!d.cur.chunks[i].done) {
                d.cur.chunks[i].done = true;
                d.onChunk(d.cur, { n: c.n, file: c.file, start_ms: c.start_ms, dur_ms: c.dur_ms, rec_end: c.rec_end,
                    video: c.video, index: c.index });
            }
            step(i + 1);
        }, ARRIVE_MS);
    };
    step(from);
}

(async () => {
    d.audioPathFor(0);
    d.spawnAnidec(0);
    await sleep(500);
    A.replay(d.playingFile);
    await sleep(300);

    const results = [];
    let prevTo = 0;
    for (const target of SKIPS) {
        const ms = target * CHUNK_MS + 100;
        // wait episodes during this skip: seekWait/nextWait turning on, and how long each stayed on
        const episodes = [];
        let open = null, lastFlag = false;
        const sampler = setInterval(() => {
            const waiting = d.seekWait || d.nextWait;
            if (waiting && !lastFlag) open = { start: Date.now(), kind: d.seekWait ? 'seek' : 'next' };
            if (!waiting && lastFlag && open) { open.ms = Date.now() - open.start; episodes.push(open); open = null; }
            lastFlag = waiting;
        }, 5);
        const t0 = Date.now();
        await d.seek(ms);
        fetchFrom(target);
        // play until the target chunk is done and the play is past it
        while (Date.now() - t0 < 8000 && !(d.cur.chunks[target].done && !d.seekWait && d.elapsed >= ms)) await sleep(10);
        await sleep(300);
        clearInterval(sampler);
        if (open) { open.ms = Date.now() - open.start; episodes.push(open); }
        const seeks = episodes.filter((e) => e.kind === 'seek');
        results.push({ target, elapsed: d.elapsed, apos: A.pos, file: d.playingFile && path.basename(d.playingFile), chunkEnd: d.chunkEnd, base: d.chunkBase, switching: d.switching, calls: A.calls.slice(-2), state: d.state, seekWaits: seeks.length, seekWaitMs: seeks.reduce((a, e) => a + e.ms, 0), nextWaits: episodes.length - seeks.length, reached: d.elapsed >= ms });
        prevTo = target;
    }
    clearInterval(timer);
    fs.writeFileSync(path.join(tmp, 'results.json'), JSON.stringify(results, null, 1));
    fs.writeFileSync(path.join(tmp, 'logs.txt'), logs.join('\n'));
    console.log('logs: ' + path.join(tmp, 'logs.txt'));
    console.log(JSON.stringify(results));
    console.log('fetch starts: ' + JSON.stringify(fetchStarts));
    console.log('skip log: ' + logs.filter((m) => /^seek |chunk not done|waiting for its chunk|onChunk|chunk_done/.test(m)).slice(0, 20).join(' | '));
    // every wait for a chunk pauses anidec; its end must send resume (the picture plays on)
    const fl = fs.readFileSync(process.env.FAKE_ANIDEC_LOG, 'utf8').split('\n').filter((l) => / in (pause|resume)$/.test(l)).map((l) => l.split(' ').pop());
    const lastPause = fl.lastIndexOf('pause'), lastResume = fl.lastIndexOf('resume');
    assert.ok(lastPause < 0 || lastResume > lastPause, 'anidec was paused after the last skip and never resumed (picture stuck)');
    for (const r of results) {
        assert.ok(r.reached, 'skip to chunk ' + r.target + ' did not reach its point');
        assert.ok(r.seekWaits <= 1, 'skip to chunk ' + r.target + ' showed ' + r.seekWaits + ' seek waits (loading twice)');
        assert.ok(r.seekWaitMs < 1000, 'skip to chunk ' + r.target + ' seek-waited ' + r.seekWaitMs + ' ms (the chunk arrives at ' + ARRIVE_MS + ' ms)');
    }
    console.log('test_skip_synth: ALL PASS');
    process.exit(0);
})().catch((e) => { clearInterval(timer); console.error('FAIL', e.stack || e.message); process.exit(1); });
