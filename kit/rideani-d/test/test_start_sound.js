'use strict';
// The start must wait for the first sound chunk (audio/000000.m4a). Regression: the picture reached startVideoMs and the
// start resolved before the sound existed; the car then stopped with ITEM_UNPLAYABLE (log 7XGYZKMX, 0.1.145).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { Daemon } = require('../anid.js');

const FAKE = path.join(__dirname, 'fake_fetch_sound.js');
const SOUND_MS = 1500;
process.env.SOUND_MS = String(SOUND_MS);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'startsound-'));
const dir = path.join(tmp, 'lib-9');
fs.mkdirSync(dir, { recursive: true });

const logs = [];
const d = Object.assign(Object.create(Daemon.prototype), {
    opts: { startVideoMs: 6000, streamAheadMs: 120000, streamBehindMs: 45000, chunkFiles: true, noSetuid: true,
        logDir: tmp, stateDir: path.join(tmp, 'state'), cacheDir: path.join(tmp, 'cache'), log: (m) => logs.push(m), watchdogMs: 1e9 },
    log: (m) => logs.push(m), ring: [], emit() {}, setState() {}, savePos() {}, ping() {}, sendPositions() {},
    prune() {}, pumpDownload() {}, checkBuffering() {}, catchUp() {}, feedPos() {}, sendFetchPos() {},
    libFile: () => path.join(tmp, 'none'), ytc: () => tmp, libToken: () => '', libOrigin: () => '',
    proxySetting() {}, certTime() { return false; }, rmTree(p) { fs.rmSync(p, { recursive: true, force: true }); }, chownFetch() {}, appRanges() { return []; }, scalerArgs() { return []; }, chunkRootFor: () => tmp,
    spare: null, lastProgress: Date.now(), state: 'preparing', gen: 1, pct: 0,
    cur: { id: 'lib-9', title: 't', dir, cdir: dir, rect: '0,0,1920,1080', fill: false, chunks: [] },
});
// the job runs the stand-in (same stdout events as anifetch.py), not the python fetcher
d.spawnJob = function () {
    return spawn(process.execPath, [FAKE], { stdio: ['pipe', 'pipe', 'pipe'] });
};

(async () => {
    const t0 = Date.now();
    let started = null, soundAt = null;
    const origLog = d.log;
    d.log = (m) => { logs.push(m); if (soundAt === null && /chunk 0|chunk: 0|000000\.m4a/.test(m)) soundAt = Date.now() - t0; origLog && 0; };
    // the first sound chunk is seen by the daemon's chunk handler; record when it does
    const onChunk = d.onChunk.bind(d);
    d.onChunk = function (c, m) { if (Number(m.n) === 0 && soundAt === null) soundAt = Date.now() - t0; return onChunk(c, m); };
    const p = d.fetchVideo('lib-9', dir, 'start', 0).then((r) => { started = Date.now() - t0; return r; });
    await Promise.race([p, new Promise((r) => setTimeout(r, 8000))]);
    for (let i = 0; i < 400 && soundAt === null; i++) await new Promise((r) => setTimeout(r, 10));   // the sound may come after the start
    assert.ok(started !== null, 'the start never resolved');
    assert.ok(soundAt !== null, 'the first sound chunk never came');
    console.log('sound chunk at ' + soundAt + ' ms, start at ' + started + ' ms');
    assert.ok(started >= soundAt, 'the start (' + started + ' ms) came before the first sound chunk (' + soundAt + ' ms)');
    console.log('test_start_sound: ALL PASS');
    process.exit(0);
})().catch((e) => { console.error('FAIL', e.stack || e.message); process.exit(1); });
