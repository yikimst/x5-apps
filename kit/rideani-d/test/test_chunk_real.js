'use strict';
// 0.1.26: the daemon's chunk-file play on REAL downloaded segments (chunks.json + video/ + audio/ from a fetch of 60
// real 1920x1080 segments), with fake_anidec_chunks.js (the real index files, no pixels) and a fake audio whose clock
// runs in real time. Scenarios: play across two sound/picture chunk boundaries, seek back into chunk 0, pause, resume,
// stop (the video's folder goes: not saved), play again from the middle. Skipped when the segment files are not here.
// CHUNK_SRC: the fetched folder (default ~/hlsreal/out7).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Daemon } = require('../anid.js');

const SRC = process.env.CHUNK_SRC || path.join(os.homedir(), 'hlsreal', 'out7');
if (!fs.existsSync(path.join(SRC, 'chunks.json'))) {
    console.log('test_chunk_real: skipped (no fetched segments at ' + SRC + ')');
    process.exit(0);
}
const FAKE = path.join(__dirname, 'fake_anidec_chunks.js');
process.env.FAKE_ANIDEC_LOG = process.env.FAKE_ANIDEC_LOG || path.join(os.tmpdir(), 'fake_anidec_chunks.log');
fs.writeFileSync(process.env.FAKE_ANIDEC_LOG, '');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chunkreal-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms, what) {
    const t = Date.now() + ms;
    while (!cond()) {
        if (Date.now() > t) throw new Error('timed out: ' + what);
        await sleep(20);
    }
}
function copyLib(name) {
    const dir = path.join(tmp, name);
    fs.cpSync(SRC, dir, { recursive: true });
    return dir;
}

function make(dir, logs) {
    const A = {
        file: null, pos: 0, playing: false, calls: [],
        replay(f) { this.file = f; this.pos = 0; this.playing = true; this.calls.push(['replay', path.basename(f)]); return Promise.resolve(); },
        play(f) { this.file = f; this.pos = 0; this.playing = true; this.calls.push(['play', path.basename(f)]); return Promise.resolve(); },
        seek(ms) { this.pos = ms; this.calls.push(['seek', ms]); return Promise.resolve(); },
        button() { this.playing = false; return Promise.resolve(); },
        release() { this.playing = false; return Promise.resolve(); },
    };
    const d = Object.assign(Object.create(Daemon.prototype), {
        opts: { anidec: FAKE, logDir: tmp, stateDir: path.join(tmp, 'state'), cacheDir: path.join(tmp, 'cache'), chunkFiles: true, noSetuid: true,
            log: (m) => logs.push(m), watchdogMs: 1e9 },
        log: (m) => logs.push(m), ring: [], emit() {}, setState(s) { this.state = s; }, savePos() {}, ping() {},
        rmTree(p) { fs.rmSync(p, { recursive: true, force: true }); },   // (the real rmTree runs as the fetch uid: not here)
        sendPositions() {}, prune() {}, pumpDownload() {}, checkBuffering() {}, catchUp() {}, feedPos() {},
        skipSegments() { return false; }, audio: A, ticking: true, state: 'playing', gen: 1, paused: false, headWait: false,
        videoOn: true, child: null, lastProgress: Date.now(), played: 0, eof: false, elapsed: 0, total: 120288,
        fullReady: true, fetchedMs: Infinity, anidecKnew: Infinity, videoBehind: false, lastTickAt: Date.now(),
        restart: null, settle: null, replaying: null, head: null, headFile: false, chunkBase: 0, chunkEnd: null,
        playingFile: null, boundaryDue: null, doneDue: null, audioIdx: null, videoChunk: null, videoSeekPending: null,
        stoppedAt: null, switching: false, tickWaiter: null, timeSent: false, loop: false, fetcher: null,
        cur: { id: 'lib-3', title: 't', dir: dir, vdir: dir, rect: '0,0,1920,1080', fill: false, noUpscale: false, chunks: null },
    });
    d.lines = [];
    return { d, A };
}
// the daemon's time from the fake audio: the player's clock is the file's own (onTime adds the chunk's start)
function driveAudio(d, A) {
    return setInterval(() => {
        if (!A.playing || !d.ticking) return;
        A.pos += 50;
        d.onTime({ elapsed: A.pos, total: d.total });
    }, 50);
}
const linesOf = (d) => (d.child && d.child.__lines) || [];
function spyChild(d) {
    // the real anidec process is spawned by spawnAnidec: its stdin lines are captured through the stdin write
    const orig = d.toYtdec;
    d.sent = [];
    d.toYtdec = function (line) { d.sent.push(line); return orig.call(this, line); };
}
const fileOf = (A) => (A.file ? path.basename(A.file) : null);
const opens = (d) => d.sent.filter((l) => l.startsWith('open '));

async function scenarioPlay() {
    const dir = copyLib('lib-a');
    const logs = [];
    const { d, A } = make(dir, logs);
    global.__dbg = () => logs.slice(-40).join('\n') + '\nsent: ' + d.sent.join(' | ');
    spyChild(d);
    // the play: chunk 0 (sound and picture), then the daemon's spawn with its first seek
    d.chunkMode();
    assert.strictEqual(d.cur.chunks.length, 10, 'table read from chunks.json');
    d.audioPathFor(0, false);
    d.spawnAnidec(0);
    await until(() => d.child && d.sent.some((l) => l === 'open 0 ' + path.join(dir, 'video/000000.h264') + ' ' + path.join(dir, 'video/000000.idx')), 3000, 'open 0');
    A.replay(d.playingFile);
    const timer = driveAudio(d, A);
    try {
        // across the first boundary (12305 ms): sound and picture both move to chunk 1
        await until(() => fileOf(A) === '000001.m4a', 20000, 'sound to chunk 1');
        await until(() => opens(d).some((l) => l.startsWith('open 1 ')), 3000, 'picture to chunk 1');
        assert.ok(logs.some((m) => /chunk_done 0/.test(m)), 'chunk 0 reported done');
        // the second boundary (25234 ms): chunk 2
        await until(() => fileOf(A) === '000002.m4a', 20000, 'sound to chunk 2');
        await until(() => opens(d).some((l) => l.startsWith('open 2 ')), 3000, 'picture to chunk 2');
        console.log('  play across two boundaries ok (open 0, 1, 2)');

        // seek back into chunk 0: the picture opens chunk 0 and seeks, the sound moves to chunk 0 at 3000 ms
        d.sent.length = 0;
        await d.seek(3000);
        await until(() => fileOf(A) === '000000.m4a' && A.pos >= 3000 && A.pos < 3400, 3000, 'sound back at 3000');
        await until(() => d.sent.includes('seek 3000'), 3000, 'picture seek 3000');
        assert.ok(d.sent.indexOf('seek 3000') > d.sent.findIndex((l) => l.startsWith('open 0 ')), 'open before seek');
        console.log('  seek back to 3000 ms ok (open 0, seek 3000, sound chunk 0)');

        // play on from there: chunk 0 ends again, chunk 1 follows
        await until(() => fileOf(A) === '000001.m4a', 20000, 'sound to chunk 1 again');
        console.log('  play on after seek back ok');

        // pause and resume: the sound and the picture hold, then move on
        await d.pause();
        const held = A.pos;
        await sleep(400);
        assert.ok(!A.playing || A.pos === held, 'sound held while paused');
        await d.resume();
        await until(() => A.pos > held + 300, 3000, 'resume moves on');
        console.log('  pause and resume ok');
    } finally {
        clearInterval(timer);
    }
    const errs = logs.filter((m) => /anidec error|chunk:|audio switch|open:|not the playing chunk/.test(m));
    assert.deepStrictEqual(errs, [], 'no errors in the log: ' + errs.join(' | '));
    // stop: the video's folder goes (not saved)
    await d.stop('idle');
    assert.strictEqual(fs.existsSync(dir), false, 'the folder of a played video is removed at its stop: ' + logs.filter((m) => /library files|rm |left alone/.test(m)).join(' | '));
    console.log('  stop removes the played video ok');
    d.killYtdec();

    // stop, then play the same video again from its start (the folder is fetched again: copied back here)
    fs.cpSync(SRC, dir, { recursive: true });
    d.cur = { id: 'lib-3', title: 't', dir: dir, vdir: dir, rect: '0,0,1920,1080', fill: false, noUpscale: false, chunks: null, tableRead: false };
    d.ticking = true; d.state = 'playing'; d.gen++; d.lines = []; d.sent = []; d.videoChunk = null; d.audioIdx = null;
    d.boundaryDue = null; d.doneDue = null; d.elapsed = 0; d.total = 120288; d.stoppedAt = null;
    d.audioPathFor(0, false);
    d.spawnAnidec(0);
    await until(() => d.sent.some((l) => l.startsWith('open 0 ')), 3000, 'open 0 after the stop');
    A.replay(d.playingFile);
    const timer2 = driveAudio(d, A);
    try {
        await sleep(1500);
        assert.ok(A.pos > 1000, 'plays again after the stop');
        assert.ok(opens(d).length >= 1 && !opens(d).some((l) => l.startsWith('open 9 ')), 'only the first chunk is open');
        console.log('  stop, then play again from the start ok');
    } finally {
        clearInterval(timer2);
    }
    await d.stop('idle');
    d.killYtdec();
}

async function scenarioReplayMiddle() {
    const dir = copyLib('lib-b');
    const logs = [];
    const { d, A } = make(dir, logs);
    spyChild(d);
    d.chunkMode();
    d.audioPathFor(13000, false);   // chunk 1 (starts 12305): the local position 695
    d.spawnAnidec(13000);
    await until(() => d.sent.some((l) => l.startsWith('open 1 ')), 3000, 'open 1');
    await until(() => d.sent.includes('seek 13000'), 3000, 'seek 13000');
    A.replay(d.playingFile);
    await A.seek(d.localMs(13000));
    const timer = driveAudio(d, A);
    try {
        await sleep(1500);
        assert.ok(A.pos > 1500, 'sound moves on from the middle');
        assert.strictEqual(fileOf(A), '000001.m4a');
        console.log('  play from the middle (13000 ms, chunk 1) ok');
    } finally {
        clearInterval(timer);
    }
    await d.stop('idle');
    d.killYtdec();
    console.log('  replay from the middle ok');
}

(async () => {
    await scenarioPlay();
    await scenarioReplayMiddle();
    console.log('test_chunk_real: ALL PASS');
    process.exit(0);
})().catch((e) => { console.error('test_chunk_real FAILED: ' + e.stack); if (global.__dbg) console.error(global.__dbg()); process.exit(1); });
