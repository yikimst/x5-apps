'use strict';
/**
 * test_pcm_scenario.js (0.1.214): one video ends, the next one plays (PCM backend, no car).
 * The player and the ADTS feeder are fakes (child_process.spawn is replaced): checks that
 *  - only one player is alive at any spawn (the car's ALSA device is busy otherwise),
 *  - a chunk switch inside a video joins the running stream (no player restart),
 *  - the next video's player starts only after the old one has exited,
 *  - the tick position maps to the daemon's elapsed once (no start offset counted twice).
 * Run: node test/test_pcm_scenario.js
 */
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { PassThrough, Writable } = require('stream');
const { PcmAudio } = require('../pcm_audio.js');

const spawns = [];
const alive = () => spawns.filter((x) => x.kind === 'player' && x.proc.exitCode === null && !x.proc.signalCode).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(cond, ms) { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) return false; await sleep(20); } return true; }

function finish(p, code, sig) {
    if (p.exitCode !== null || p.signalCode) return;
    p.exitCode = code; p.signalCode = sig || null;
    setImmediate(() => p.emit('exit', code, sig || null));
}
function fakePlayer() {
    const p = new EventEmitter();
    p.exitCode = null; p.signalCode = null;
    p.stdout = new PassThrough(); p.stderr = new PassThrough();
    p.stdin = new Writable({ write(c, e, cb) { cb(); } });
    p.stdin.on('finish', () => setTimeout(() => { p.emitMGU({ ev: 'end' }); finish(p, 0); }, 1200));   // input ended: plays out, ends
    p.stdio = [null, null, null, new Writable({ write(c, e, cb) { if (String(c).indexOf('quit') >= 0) finish(p, 0); cb(); } })];
    p.kill = (sig) => finish(p, null, sig || 'SIGTERM');
    p.emitMGU = (o) => p.stdout.write('MGU ' + JSON.stringify(o) + '\n');
    return p;
}
function fakeAdts() {
    const c = new EventEmitter();
    c.stdout = new PassThrough(); c.stderr = new PassThrough();
    c.kill = () => { if (!c.done) { c.done = true; setImmediate(() => c.emit('close', null, 'SIGKILL')); } };
    setTimeout(() => { if (!c.done) { c.done = true; c.stdout.write(Buffer.alloc(8)); c.stdout.end(); c.emit('close', 0); } }, 30);
    return c;
}
cp.spawn = function (cmd, args) {
    if (/python3$/.test(cmd)) return fakeAdts();
    const p = fakePlayer();
    spawns.push({ kind: 'player', proc: p, liveAtSpawn: alive(), file: args && args.length ? args : null });
    return p;
};

// two videos: folders of empty chunk files (the feeder only checks that they exist)
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pcmscn-'));
function video(name, n) {
    const dir = path.join(root, name, 'audio'); fs.mkdirSync(dir, { recursive: true });
    const table = [];
    for (let i = 0; i < n; i++) {
        const f = String(i).padStart(6, '0') + '.m4a';
        fs.writeFileSync(path.join(dir, f), Buffer.alloc(16));
        table.push({ file: f, start_ms: i * 20000, dur_ms: 20000, done: true });
    }
    return { dir, table, first: path.join(dir, '000000.m4a'), second: path.join(dir, '000001.m4a'), last: path.join(dir, String(n - 1).padStart(6, '0') + '.m4a') };
}
const A = video('A', 3), B = video('B', 2);

const log = [];
const times = [];
const someip = {
    buildProxy: async () => ({
        init: async () => {}, isAvailable: () => true, subscribeToAvailability() {},
        callMethod: async (m) => (m === 'connect' ? { amError: 'E_OK', mainConnectionID: 7 }
            : m === 'getListMainConnections' ? [] : { amError: 'E_OK' }),
        getValue: async () => [],
    }),
};
const base = { from: {}, descriptions: async () => ({ CommandControl: {}, RoutingControlObserver: {} }) };
const pcm = new PcmAudio({ log: (s) => log.push(s), someip, pcmTakenWaitMs: 2000, availWaitMs: 500 }, base,
    { time: (t) => times.push(t), state: () => {} });

const results = [];
const check = (name, ok, info) => { results.push({ name, ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  (' + info + ')' : '')); };

(async () => {
    // video A: starts, switches chunk 0 -> 1 -> 2 inside the same stream
    pcm.chunkTable = A.table;
    await pcm.play(A.first);
    check('A: one player started', spawns.length === 1, 'players ' + spawns.length);
    const p1 = spawns[0].proc;
    p1.emitMGU({ ev: 'open', duration: null });
    p1.emitMGU({ ev: 'tick', pos: 0.5, state: 'PLAYING' });
    await sleep(60);
    p1.emitMGU({ ev: 'tick', pos: 19.9, state: 'PLAYING' });   // the daemon switches at the boundary: the stream is there
    await sleep(60);
    await pcm.replay(A.second); await pcm.seek(0);
    await sleep(60);
    p1.emitMGU({ ev: 'tick', pos: 20.5, state: 'PLAYING' });
    await sleep(60);
    check('A: chunk switch joins the stream (no new player)', spawns.length === 1, 'players ' + spawns.length);
    const last = times[times.length - 1];
    check('A: tick maps to chunk-relative elapsed once', last && last.elapsed === 500 && last.total === 20000, JSON.stringify(last));
    p1.emitMGU({ ev: 'tick', pos: 39.9, state: 'PLAYING' });
    await sleep(60);
    await pcm.replay(A.last); await pcm.seek(0);
    check('A: last chunk joins too', spawns.length === 1, 'players ' + spawns.length);
    const ended = await waitUntil(() => p1.exitCode !== null, 3000);
    check('A: the stream ends and the player exits', ended);

    // video B starts right after A ended
    pcm.chunkTable = B.table;
    const before = spawns.length;
    const bStartLog = log.length;
    const pb = pcm.play(B.first);   // play() and the seek of the next start come at once (the case of the 0.1.213 log)
    const sb = pcm.seek(0);
    await Promise.all([pb, sb]);
    await sleep(80);
    const bSpawns = spawns.slice(before).filter((x) => x.kind === 'player');
    check('B: a player starts for video B', bSpawns.length >= 1, 'new players ' + bSpawns.length);
    check('B: never started while another player was alive', bSpawns.every((x) => x.liveAtSpawn === 0),
        'liveAtSpawn ' + bSpawns.map((x) => x.liveAtSpawn).join(','));
    check('B: at most one player alive now', alive() <= 1, 'alive ' + alive());
    const pB = bSpawns[bSpawns.length - 1].proc;
    pB.emitMGU({ ev: 'open', duration: null });
    pB.emitMGU({ ev: 'tick', pos: 5.5, state: 'PLAYING' });
    await sleep(60);
    const tb = times[times.length - 1];
    if (process.env.PCM_DEBUG) console.log(log.slice(-25).join('\n'));
    check('B: tick after the seek is the daemon elapsed (not counted twice)', !!(tb && tb.elapsed === 5500 && tb.total === 20000), JSON.stringify(tb));
    const bLog = log.slice(bStartLog);
    const bLens = bLog.filter((l) => /chunk lengths/.test(l));
    check('B: the sound is B\'s own chunks (its table, no A chunk after B started)', bLens.length > 0 && bLens.every((l) => /000002\.m4a/.test(l) === false) && !bLog.some((l) => /file not in the table/.test(l)), bLens.join(' | ').slice(0, 160));

    await pcm.release();
    const busy = log.filter((l) => /busy|killed/.test(l)).length;
    check('no "player did not quit" kills', busy === 0, busy ? log.filter((l) => /busy|killed/.test(l)).join(' | ') : '');
    const failed = results.filter((r) => !r.ok).length;
    console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
    fs.rmSync(root, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(2); });
