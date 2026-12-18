'use strict';
// stage 1b: the app asks B's subtitle while B's play is still waiting (libraryReady/fetch): the clock must be 0 then too
const path = require('path'), fs = require('fs'), os = require('os');
const file = process.argv[2];
const { Daemon } = require(file);
let fails = 0;
const check = (n, ok, i) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (i !== undefined ? '  (' + JSON.stringify(i) + ')' : '')); if (!ok) fails++; };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simsub-'));
for (const id of ['lib-10', 'lib-11']) {
    const dir = path.join(root, id); fs.mkdirSync(dir, { recursive: true });
    for (const f of ['audio.m4a', 'index.bin', 'video.h264']) fs.writeFileSync(path.join(dir, f), 'x');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title: id, duration_s: 1500 }));
}
const d = Object.create(Daemon.prototype);
Object.assign(d, {
    opts: { cacheDir: root, chunkFiles: false, fetchRetryMs: [], log: () => {}, leaseFile: '/nonexistent' },
    log: () => {}, emit: () => {}, setState: () => {}, sendState: () => {}, prune: () => {}, pruneRam: () => {},
    clearChunkRoots: () => {}, stop: async () => {}, ram: null, gen: 0, restart: null, audioNext: null, extracting: null,
    scaling: null, ready: Promise.resolve(), audio: { release: () => {}, unsupported: null },
    elapsed: 0, stoppedAt: null, heldAt: null, paused: false, deaths: 0,
    lib: () => ({ subtitle: async () => null }),
});
d.resetVideoState = Daemon.prototype.resetVideoState;
d.audioPathFor = function () { return path.join(root, 'none.m4a'); };
d.startAudio = async function () {};
d.spawnAnidec = function () {};
d.failPlayback = function (m) { throw new Error(m); };
let clockSeen = null;
d.libraryReady = async function (id) {
    // A ended at 1419858 (stale); B's subtitle request comes during B's wait
    if (id === 'lib-11') { await d.subtitleCmd('lib-11'); clockSeen = d.elapsed; }
};
(async () => {
    await d.play('lib-10', '1280x720', false, 0, 'auto', null, null, false, null);
    d.elapsed = 1419858; d.stoppedAt = 1419858;
    await d.play('lib-11', '1280x720', false, 0, 'auto', null, null, false, null);
    check('subtitle for B during B\'s wait: clock 0', clockSeen === 0, clockSeen);
    check('B: clock 0 after play', d.elapsed === 0, d.elapsed);
    console.log(fails ? fails + ' failed' : 'all passed');
    fs.rmSync(root, { recursive: true, force: true });
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL harness error: ' + (e && e.stack || e)); process.exit(2); });
