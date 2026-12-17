'use strict';
// The deployed chunk_end path (anidec 0.1.24: one growing video.h264, `chunk <rec_end>`, `chunk_end` back) on REAL
// streamed output (a fetch of the 60 real segments: video.h264, index.bin, audio/, and the chunk events with rec_end).
// fake_anidec_legacy.js stands in for anidec (records, bounds, chunk_end as the C++ player does). Scenarios: play across
// the boundaries, seek back, pause/resume, stop. Skipped when the streamed output is not here. LEGACY_SRC: the folder
// (default ~/hlsreal/out2, with ~/hlsreal/events2.json).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Daemon } = require('../anid.js');

const SRC = process.env.LEGACY_SRC || path.join(os.homedir(), 'hlsreal', 'out2');
const EV = process.env.LEGACY_EVENTS || path.join(os.homedir(), 'hlsreal', 'events2.json');
if (!fs.existsSync(path.join(SRC, 'index.bin')) || !fs.existsSync(EV)) {
    console.log('test_chunk_legacy: skipped (no streamed output at ' + SRC + ')');
    process.exit(0);
}
const FAKE = path.join(__dirname, 'fake_anidec_legacy.js');
const LOG = path.join(os.tmpdir(), 'fake_anidec_legacy.log');
process.env.FAKE_ANIDEC_LOG = LOG;
fs.writeFileSync(LOG, '');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms, what) {
    const t = Date.now() + ms;
    while (!cond()) {
        if (Date.now() > t) throw new Error('timed out: ' + what);
        await sleep(20);
    }
}
const events = JSON.parse(fs.readFileSync(EV, 'utf8'));
const CHUNKS = events.filter((e) => e.ev === 'chunk').map((e) => ({ file: e.file, start_ms: e.start_ms, dur_ms: e.dur_ms, rec_end: e.rec_end || 0, done: true }));

const LATENCY = Number(process.env.LEGACY_LATENCY_MS || 600);   // the car's playFile: the new file starts this long after the call
function make(dir, logs) {
    const A = {
        file: null, pos: 0, playing: false, calls: [], stops: 0, dur: 0,
        start(f, dur) {
            // the car: the new item plays from its start once playFile is accepted (LATENCY after the call)
            return new Promise((r) => setTimeout(() => { this.file = f; this.dur = dur; this.pos = 0; this.playing = true; d.onPlayerState('PLAYER_STATE_PLAY'); r(); }, LATENCY));
        },
        replay(f) { const dur = durOf(f); this.calls.push(['replay', path.basename(f)]); return this.start(f, dur); },
        play(f) { const dur = durOf(f); this.calls.push(['play', path.basename(f)]); return this.start(f, dur); },
        seek(ms) { this.pos = ms; this.calls.push(['seek', ms]); return Promise.resolve(); },
        button() { this.playing = false; return Promise.resolve(); },
        release() { this.playing = false; return Promise.resolve(); },
    };
    const durOf = (f) => { const c = CHUNKS.find((k) => path.basename(f) === k.file); return c ? c.dur_ms : 127085; };
    const d = Object.assign(Object.create(Daemon.prototype), {
        opts: { anidec: FAKE, logDir: tmp, stateDir: path.join(tmp, 'state'), cacheDir: path.join(tmp, 'cache'), chunkFiles: false,
            noSetuid: true, log: (m) => logs.push(m), watchdogMs: 1e9 },
        log: (m) => logs.push(m), ring: [], emit() {}, setState(s) { this.state = s; }, savePos() {}, ping() {},
        rmTree(p) { fs.rmSync(p, { recursive: true, force: true }); },
        sendPositions() {}, prune() {}, pumpDownload() {}, checkBuffering() {}, catchUp() {}, feedPos() {},
        skipSegments() { return false; }, audio: A, ticking: true, state: 'playing', gen: 1, paused: false, headWait: false,
        videoOn: true, child: null, lastProgress: Date.now(), played: 0, eof: false, elapsed: 0, total: 127085,
        fullReady: true, fetchedMs: Infinity, anidecKnew: Infinity, videoBehind: false, lastTickAt: Date.now(),
        restart: null, settle: null, replaying: null, head: null, headFile: false, chunkBase: 0, chunkEnd: null,
        playingFile: null, boundaryDue: null, doneDue: null, audioIdx: null, videoChunk: null, videoSeekPending: null,
        stoppedAt: null, switching: false, tickWaiter: null, timeSent: false, loop: false, fetcher: null,
        cur: { id: 'lib-3', title: 't', dir: dir, vdir: dir, rect: '0,0,1920,1080', fill: false, noUpscale: false,
            chunks: CHUNKS.map((c) => Object.assign({}, c)) },
    });
    d.sent = [];
    const orig = d.toYtdec;
    d.toYtdec = function (line) { d.sent.push(line); return orig.call(this, line); };
    return { d, A };
}
function driveAudio(d, A) {
    return setInterval(() => {
        if (!A.playing || !d.ticking) return;
        A.pos += 50;
        if (A.pos >= A.dur) {
            // the item ran out with nothing after it: the car reports STOP (what the daemon sees on the car)
            A.playing = false;
            A.stops++;
            d.onPlayerState('PLAYER_STATE_STOP');
            return;
        }
        d.onTime({ elapsed: A.pos, total: d.total });
    }, 50);
}
const fileOf = (A) => (A.file ? path.basename(A.file) : null);
const ce = (logs) => logs.filter((m) => /chunk_end/.test(m));

async function main() {
    const dir = path.join(tmp, 'lib-a');
    fs.cpSync(SRC, dir, { recursive: true, filter: (p) => !/\.part$/.test(p) });
    const logs = [];
    LOGS = logs;
    const { d, A } = make(dir, logs);
    d.audioPathFor(0, false);
    d.spawnAnidec(0);
    A.replay(d.playingFile);
    const timer = driveAudio(d, A);
    try {
        await until(() => d.sent.some((l) => l.startsWith('chunk 291')), 3000, 'chunk lines sent');
        await until(() => fileOf(A) === '000001.m4a', 20000, 'sound to chunk 1 (chunk_end 291)');
        console.log('  boundary 1 ok (chunk_end at ' + (ce(logs)[0] || '?') + ')');
        await until(() => fileOf(A) === '000002.m4a', 20000, 'sound to chunk 2 (chunk_end 601)');
        console.log('  boundary 2 ok');
        await d.seek(3000);
        await until(() => fileOf(A) === '000000.m4a' && A.pos >= 3000 && A.pos < 3000 + LATENCY + 500, 5000, 'sound back to chunk 0');
        console.log('  seek back ok');
        await until(() => fileOf(A) === '000001.m4a', 20000, 'play on to chunk 1 after seek back');
        console.log('  play on after seek back ok');
        await d.pause();
        const held = A.pos;
        await sleep(300);
        await d.resume();
        await until(() => A.pos > held + 300, 3000, 'resume moves on');
        console.log('  pause and resume ok');
    } finally {
        clearInterval(timer);
    }
    console.log('  chunk_end reports: ' + ce(logs).length);
    // the rule: the sound never controls the video. A sound STOP at a chunk end is logged and ignored, never a pause.
    assert.strictEqual(logs.filter((m) => /held as paused/.test(m)).length, 0, 'the video was paused by a sound stop');
    assert.strictEqual(logs.filter((m) => /audio ended/.test(m)).length, 0, 'the video was stopped by a sound stop');
    assert.ok(logs.filter((m) => /the sound stopped at/.test(m)).length <= A.stops, 'the sound stops logged are sound stops');
    const bad = logs.filter((m) => /anidec error|chunk:|audio switch|timeout|held as paused|audio ended/.test(m));
    console.log('  car STOPs: ' + A.stops + ' (logged and ignored for the video: ' + logs.filter((m) => /the sound stopped at/.test(m)).length + ')');
    if (bad.length) console.log('  log: ' + bad.join(' | '));
    await d.stop('idle');
    d.killYtdec();
    console.log('test_chunk_legacy: DONE');
}
let LOGS = [];
main().catch((e) => { console.error('test_chunk_legacy FAILED: ' + e.message); console.error(LOGS.slice(-25).join('\n')); process.exit(1); });
