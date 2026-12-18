'use strict';
/**
 * sim_play_next.js (stage 1 of the simulation): play video A to its end, then play video B.
 * Everything the car would touch is stubbed; the real Daemon.play() runs.
 * Checks: B starts at chunk/ms 0, no stale clock (elapsed), no stale stop place (stoppedAt), held place cleared.
 * Run: node test/sim_play_next.js [path to anid.js]   (default: ../anid.js)
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const file = process.argv[2] || path.join(__dirname, '..', 'anid.js');
const { Daemon, isLib } = require(file);

let fails = 0;
const check = (name, ok, info) => {
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (info !== undefined ? '  (' + JSON.stringify(info) + ')' : ''));
    if (!ok) fails++;
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-'));
const idA = 'lib-10', idB = 'lib-11';
for (const id of [idA, idB]) {
    const dir = path.join(root, id);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ['audio.m4a', 'index.bin', 'video.h264']) fs.writeFileSync(path.join(dir, f), 'x');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title: id, duration_s: 1500 }));
}

const d = Object.create(Daemon.prototype);
const log = [];
Object.assign(d, {
    opts: { cacheDir: root, chunkFiles: false, fetchRetryMs: [], log: () => {}, leaseFile: '/nonexistent' },
    log: (m) => log.push(String(m)),
    emit: () => {}, setState: () => {}, sendState: () => {},
    prune: () => {}, pruneRam: () => {}, clearChunkRoots: () => {}, stop: async () => {},
    ram: null, gen: 0, restart: null, audioNext: null, extracting: null, scaling: null,
    ready: Promise.resolve(), audio: { release: () => {}, unsupported: null },
    elapsed: 0, stoppedAt: null, heldAt: null, paused: false, deaths: 0,
});
d.resetVideoState = Daemon.prototype.resetVideoState;

const starts = [];
const spawns = [];
d.audioPathFor = function (ms) { starts.push({ id: this.cur && this.cur.id, ms }); return path.join(root, 'none.m4a'); };
d.startAudio = async function () { return undefined; };
d.spawnAnidec = function (ms) { spawns.push(ms === null ? null : ms); };
d.libraryReady = async function () { return undefined; };
d.failPlayback = function (msg) { throw new Error('playback failed: ' + msg); };

(async () => {
    // video A: plays to its end; the clock ends at 1419858 (as in 74Z8N53U)
    await d.play(idA, '1280x720', false, 0, 'auto', null, null, false, null);
    d.elapsed = 1419858; d.stoppedAt = 1419858; d.heldAt = 1419000;   // what A left behind
    starts.length = 0; spawns.length = 0;

    // video B: the second video
    await d.play(idB, '1280x720', false, 0, 'auto', null, null, false, null);

    check('B: the clock starts at 0 (no A value)', d.elapsed === 0, d.elapsed);
    check('B: no stop place kept from A', d.stoppedAt === null, d.stoppedAt);
    check('B: no held place kept from A', d.heldAt === null, d.heldAt);
    check('B: sound starts at 0 ms', starts.length === 1 && starts[0].ms === 0, starts);
    check('B: picture starts at 0 (anidec spawned at null = from the start)', spawns.length === 1 && spawns[0] === null, spawns);
    check('B: the video is B', d.cur && d.cur.id === idB, d.cur && d.cur.id);

    console.log(fails ? fails + ' failed' : 'all passed');
    fs.rmSync(root, { recursive: true, force: true });
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL harness error: ' + (e && e.stack || e)); process.exit(2); });
