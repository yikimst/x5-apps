'use strict';
// sim_user_seek.js (0.1.222): the user's seek into another chunk must start a new player at that place, never join the
// running stream (it played the old chunk on). The daemon's natural chunk switch (no flag) still joins.
//  U1 the stream is 9 s into chunk 0; the user seeks to 22.1 s (chunk 1, 2.1 s in): a new player plays from 2148 ms
//  U2 the user seeks to chunk 1's start (20 s) while the stream is 9 s into chunk 0: a new player plays from 0, no join
//  N1 natural switch: the stream is at 19.9 s, chunk 1 starts at 20 s: joined, no new player (unchanged)
// Run: node sim_user_seek.js   (needs ./pcm_audio.js)
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { PassThrough, Writable } = require('stream');
const { PcmAudio } = require('./pcm_audio.js');

const players = [];
const logs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(cond, ms) { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) return false; await sleep(20); } return true; }
function fakePlayer() {
    const p = new EventEmitter();
    p.exitCode = null; p.signalCode = null;
    p.stdout = new PassThrough(); p.stderr = new PassThrough();
    p.stdin = new Writable({ write(c, e, cb) { cb(); } });
    p.controls = [];
    p.stdio = [null, null, null, new Writable({ write(c, e, cb) { const l = String(c).trim(); p.controls.push(l); if (l === 'quit') { p.exitCode = 0; setImmediate(() => p.emit('exit', 0, null)); } cb(); } })];
    p.kill = () => { p.exitCode = null; p.signalCode = 'SIGTERM'; setImmediate(() => p.emit('exit', null, 'SIGTERM')); };
    return p;
}
function fakeAdts() {
    const c = new EventEmitter();
    c.stdout = new PassThrough(); c.stderr = new PassThrough();
    c.kill = () => { if (!c.done) { c.done = true; setImmediate(() => c.emit('close', null, 'SIGKILL')); } };
    setTimeout(() => { if (!c.done) { c.done = true; c.stdout.write(Buffer.alloc(8)); c.stdout.end(); c.emit('close', 0); } }, 30);
    return c;
}
cp.spawn = function (cmd) {
    if (/python3$/.test(cmd)) return fakeAdts();
    const p = fakePlayer(); players.push(p); return p;
};
function makeVideo(name, n) {
    const dir = path.join(os.tmpdir(), 'pcmuseek-' + name + '-' + process.pid, 'audio');
    fs.mkdirSync(dir, { recursive: true });
    const table = [];
    for (let i = 0; i < n; i++) {
        const f = String(i).padStart(6, '0') + '.m4a';
        fs.writeFileSync(path.join(dir, f), Buffer.alloc(16));
        table.push({ file: f, start_ms: i * 20000, dur_ms: 20000, done: true });
    }
    return { table, file: (i) => path.join(dir, String(i).padStart(6, '0') + '.m4a') };
}
const someip = { buildProxy: async () => ({
    init: async () => {}, isAvailable: () => true, subscribeToAvailability() {},
    callMethod: async (m) => (m === 'connect' ? { amError: 'E_OK', mainConnectionID: 7 } : m === 'getListMainConnections' ? [] : { amError: 'E_OK' }),
    getValue: async () => [],
}) };
const base = { from: {}, descriptions: async () => ({ CommandControl: {}, RoutingControlObserver: {} }) };
const newPcm = () => new PcmAudio({ log: (m) => logs.push(String(m)), someip, pcmTakenWaitMs: 2000, availWaitMs: 500 }, base, { time: () => {}, state: () => {} });
const results = [];
const check = (name, ok, info) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info !== undefined ? '  (' + JSON.stringify(info) + ')' : '')); };
const startOf = (from) => { const l = logs.slice(from).filter((x) => /pcm: player start at/.test(x)).pop(); const m = l && l.match(/ (\d+) ms, wall/); return m ? Number(m[1]) : null; };

async function playing(name, lastMs) {
    const v = makeVideo(name, 6);
    const pc = newPcm(); pc.chunkTable = v.table;
    pc.play(v.file(0));
    await waitUntil(() => pc.session && pc.session.chunks && pc.session.chunks.length >= 2, 5000);
    pc.session.sawTick = true; pc.session.lastMs = lastMs;
    return { v, pc };
}

(async () => {
    // U1: the daemon's seek path: replay with userSeek, then seek to the place inside chunk 1
    players.length = 0; logs.length = 0;
    let { v, pc } = await playing('u1', 9024);
    let from = logs.length; let before = players.length;
    pc.replay(v.file(1), { userSeek: true });
    pc.seek(2148);
    await sleep(300);
    check('U1 user seek into chunk 1 starts a new player at 2148 ms', players.length === before + 1 && startOf(from) === 2148, { newPlayers: players.length - before, start: startOf(from) });
    await pc.release();

    // U2: the bug case: seek to chunk 1's start while the stream is still in chunk 0
    players.length = 0; logs.length = 0;
    ({ v, pc } = await playing('u2', 9024));
    from = logs.length; before = players.length;
    pc.replay(v.file(1), { userSeek: true });
    pc.seek(0);
    await sleep(300);
    const joined = logs.slice(from).some((x) => /joined|no restart/.test(x));
    check('U2 user seek to chunk 1 start is not joined to the old chunk', players.length === before + 1 && !joined && startOf(from) === 0, { newPlayers: players.length - before, joined, start: startOf(from) });
    await pc.release();

    // N1: the natural chunk switch (no flag): the stream reaches chunk 1 -> joined, unchanged
    players.length = 0; logs.length = 0;
    ({ v, pc } = await playing('n1', 19900));
    from = logs.length; before = players.length;
    pc.replay(v.file(1));
    pc.seek(0);
    await sleep(300);
    check('N1 natural chunk switch still joins (no new player)', players.length === before, { newPlayers: players.length - before });
    await pc.release();

    const fails = results.filter((x) => !x).length;
    console.log(fails ? fails + ' failed' : 'all passed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL harness error: ' + (e && e.stack || e)); process.exit(2); });
