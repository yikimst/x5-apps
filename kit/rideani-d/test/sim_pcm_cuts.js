'use strict';
// sim_pcm_cuts.js: the three PCM sound cuts seen on the car (58EQGU5Y, RV4XFS2J), with fake player and ADTS feeder.
//  A  start: the first chunk plays, the next chunk's file is not there yet. Silence = the next chunk is piped after the
//     player's 1.5 s prebuffer has run out.
//  B  resume: the daemon starts the file at 0 and seeks to the resume place at once. One player must do it.
//  C  chunk switch: the stream is 4.7 s behind the daemon's chunk switch. The switch (replay + seek to 3 ms) must not restart it.
// Run: node sim_pcm_cuts.js   (needs ./pcm_audio.js)
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { PassThrough, Writable } = require('stream');
const { PcmAudio } = require('./pcm_audio.js');

const PREBUFFER_MS = 1500;
const t0 = Date.now();
const now = () => Date.now() - t0;
const players = [];   // { startAt, file }
const adtsAt = {};    // chunk name -> time its feeder started (its data reaches the player)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(cond, ms) { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) return false; await sleep(20); } return true; }
const alivePlayers = () => players.filter((p) => !p.proc.exitCode && p.proc.signalCode == null && !p.ended).length;

function finish(p, code, sig) {
    if (p.exitCode !== null && p.exitCode !== undefined || p.signalCode) return;
    p.exitCode = code; p.signalCode = sig || null;
    setImmediate(() => p.emit('exit', code, sig || null));
}
function fakePlayer() {
    const p = new EventEmitter();
    p.exitCode = null; p.signalCode = null;
    p.stdout = new PassThrough(); p.stderr = new PassThrough();
    p.stdin = new Writable({ write(c, e, cb) { cb(); } });
    // the player stays up until it is quit or killed (a real player plays on after its input ends)
    p.stdio = [null, null, null, new Writable({ write(c, e, cb) { if (String(c).indexOf('quit') >= 0) finish(p, 0); cb(); } })];
    p.kill = (sig) => finish(p, null, sig || 'SIGTERM');
    return p;
}
function fakeAdts(chunk) {
    const c = new EventEmitter();
    c.stdout = new PassThrough(); c.stderr = new PassThrough();
    c.kill = () => { if (!c.done) { c.done = true; setImmediate(() => c.emit('close', null, 'SIGKILL')); } };
    adtsAt[path.basename(chunk)] = adtsAt[path.basename(chunk)] || now();
    setTimeout(() => { if (!c.done) { c.done = true; c.stdout.write(Buffer.alloc(8)); c.stdout.end(); c.emit('close', 0); } }, 30);
    return c;
}
cp.spawn = function (cmd, args) {
    if (/python3$/.test(cmd)) return fakeAdts(args[args.length - 1]);
    const p = fakePlayer();
    players.push({ proc: p, startAt: now(), file: args });
    return p;
};

function makeVideo(name, n, present) {
    const dir = path.join(os.tmpdir(), 'pcmcut-' + name + '-' + process.pid, 'audio');
    fs.mkdirSync(dir, { recursive: true });
    const table = [];
    for (let i = 0; i < n; i++) {
        const f = String(i).padStart(6, '0') + '.m4a';
        const has = i < present;
        if (has) fs.writeFileSync(path.join(dir, f), Buffer.alloc(16));
        table.push({ file: f, start_ms: i * 20000, dur_ms: 20000, done: has });
    }
    return { dir, table, file: (i) => path.join(dir, String(i).padStart(6, '0') + '.m4a') };
}
const someip = { buildProxy: async () => ({
    init: async () => {}, isAvailable: () => true, subscribeToAvailability() {},
    callMethod: async (m) => (m === 'connect' ? { amError: 'E_OK', mainConnectionID: 7 } : m === 'getListMainConnections' ? [] : { amError: 'E_OK' }),
    getValue: async () => [],
}) };
const base = { from: {}, descriptions: async () => ({ CommandControl: {}, RoutingControlObserver: {} }) };
function newPcm() {
    return new PcmAudio({ log: () => {}, someip, pcmTakenWaitMs: 2000, availWaitMs: 500 }, base, { time: () => {}, state: () => {} });
}
const results = [];
const check = (name, ok, info) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info !== undefined ? '  (' + JSON.stringify(info) + ')' : '')); };

(async () => {
    // A: the second chunk is fetched 4 s after the first one
    players.length = 0; for (const k of Object.keys(adtsAt)) delete adtsAt[k];
    const va = makeVideo('a', 3, 1);
    const pa = newPcm(); pa.chunkTable = va.table;
    const t1 = now();
    pa.play(va.file(0));
    await sleep(50);
    setTimeout(() => { fs.writeFileSync(va.file(1), Buffer.alloc(16)); va.table[1].done = true; }, 4000 - (now() - t1));
    await waitUntil(() => adtsAt['000001.m4a'] !== undefined, 8000);
    const playerStart = players[0] ? players[0].startAt : 0;
    const silenceMs = (adtsAt['000001.m4a'] || 0) - (playerStart + PREBUFFER_MS);
    check('A start: the next chunk arrives before the 1.5 s prebuffer runs out', silenceMs <= 0, { silenceMs: Math.round(silenceMs) });
    await pa.release();

    // B: resume at 4124 ms: the daemon starts the file at 0 and seeks to the resume place at once
    players.length = 0;
    const vb = makeVideo('b', 3, 3);
    const pb = newPcm(); pb.chunkTable = vb.table;
    pb.play(vb.file(0));
    pb.seek(4124);
    await sleep(1500);
    check('B resume: one player for the resume place', players.length === 1, { players: players.length });
    await pb.release();

    // C: the stream is 15.3 s into chunk 0 when the daemon switches to chunk 1 (at 3 ms of it)
    players.length = 0;
    const vc = makeVideo('c', 3, 3);
    const pc = newPcm(); pc.chunkTable = vc.table;
    pc.play(vc.file(0));
    await waitUntil(() => pc.session && pc.session.chunks && pc.session.chunks.length >= 2, 5000);
    if (pc.session) { pc.session.sawTick = true; pc.session.lastMs = 15352; }   // the player's own position, behind the daemon's switch
    const before = players.length;
    pc.replay(vc.file(1));
    pc.seek(3);
    await sleep(500);
    check('C chunk switch: no new player for chunk 1 (joined)', players.length === before, { newPlayers: players.length - before });
    await pc.release();

    const fails = results.filter((x) => !x).length;
    console.log(fails ? fails + ' failed' : 'all passed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL harness error: ' + (e && e.stack || e)); process.exit(2); });
