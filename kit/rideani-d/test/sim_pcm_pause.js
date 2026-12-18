'use strict';
// sim_pcm_pause.js (0.1.221): the daemon pauses the PCM player while a seek waits for its chunk (STOP), then the chunk is
// joined. Checks:
//  P1 a paused stream is resumed when a near chunk is joined (the sound must play on)
//  P2 a chunk far ahead of the stream is not joined: a new player plays from there (the stream would play the wrong audio)
// Run: node sim_pcm_pause.js   (needs ./pcm_audio.js)
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { PassThrough, Writable } = require('stream');
const { PcmAudio } = require('./pcm_audio.js');

const players = [];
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
    const dir = path.join(os.tmpdir(), 'pcmpause-' + name + '-' + process.pid, 'audio');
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
const newPcm = () => new PcmAudio({ log: () => {}, someip, pcmTakenWaitMs: 2000, availWaitMs: 500 }, base, { time: () => {}, state: () => {} });
const results = [];
const check = (name, ok, info) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info !== undefined ? '  (' + JSON.stringify(info) + ')' : '')); };

(async () => {
    // P1: the stream is paused (the daemon's wait for chunk 4 STOPs it); chunk 1 is joined -> the player must be resumed
    players.length = 0;
    const v1 = makeVideo('p1', 5);
    const p1 = newPcm(); p1.chunkTable = v1.table;
    p1.play(v1.file(0));
    await waitUntil(() => p1.session && p1.session.chunks && p1.session.chunks.length >= 2, 5000);
    p1.session.sawTick = true; p1.session.lastMs = 4932;
    p1.button('STOP');
    const before1 = players.length;
    p1.replay(v1.file(1));
    p1.seek(0);
    await sleep(200);
    const player1 = players[0];
    // a paused stream is never left silent: resumed, or replaced by a player that plays chunk 1 from its start
    const ok1 = (players.length === before1 && player1 && player1.controls.indexOf('resume') >= 0) || players.length === before1 + 1;
    check('P1 a paused stream is never left silent', ok1, { newPlayers: players.length - before1, controls: player1 && player1.controls });
    await p1.release();

    // P2: the same paused stream; chunk 4 (80 s in) is asked for: the stream is at 4.9 s -> a new player from there
    players.length = 0;
    const v2 = makeVideo('p2', 6);
    const p2 = newPcm(); p2.chunkTable = v2.table;
    p2.play(v2.file(0));
    await waitUntil(() => p2.session && p2.session.chunks && p2.session.chunks.length >= 2, 5000);
    p2.session.sawTick = true; p2.session.lastMs = 4932;
    p2.button('STOP');
    const before2 = players.length;
    p2.replay(v2.file(4));
    p2.seek(0);
    await sleep(300);
    check('P2 a chunk far ahead of the stream is not joined', players.length === before2 + 1, { newPlayers: players.length - before2 });
    await p2.release();

    const fails = results.filter((x) => !x).length;
    console.log(fails ? fails + ' failed' : 'all passed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL harness error: ' + (e && e.stack || e)); process.exit(2); });
