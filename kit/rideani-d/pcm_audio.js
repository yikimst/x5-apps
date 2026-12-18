'use strict';
/**
 * pcm_audio.js - the PCM sound backend (0.1.194, phase 2: first build, not yet tested on the car).
 *
 * The daemon plays a file through the BMW MediaPlayer (anid.js `Audio`). This backend does not: it connects the
 * CarLife input (source 287) to the main speakers (sink 1024) through the audio manager, then runs tidal-player
 * (build/tidal-player, the native PCM player of idrive7-tidal, FFmpeg decodes inside it) and feeds it the
 * chunks as one continuous ADTS stream (animp4/adts.py, one child process per chunk). The player writes the PCM to
 * the ALSA device `plug:smartx:CarLifeMedia_CF_48_STEREO`. Only one player runs per playback; a chunk switch
 * (replay of the next chunk in the same folder) is already in the stream, so it is not restarted; a seek starts a
 * new player at the chunk that holds the position.
 *
 * What the daemon sees is the MediaPlayer's shape: its `time` ({elapsed, total} in ms) and `state`
 * ('PLAYER_STATE_PLAY' / 'PLAYER_STATE_STOP') come from the player's ticks and end, so anid.js's chunk switch and
 * end handling run as before. 0.1.219: PCM is the default; MGU_ANI_AUDIO=mediaplayer takes the MediaPlayer backend.
 *
 * The claims of the other apps (tidal's car_audio.js, 0.8.x rules, folder /tmp/aurelm-287): each app that wants
 * the speakers writes <app>.json there with the time it started wanting them. Before connecting, 287 connections
 * that no app claims (the car's own, brought back after a start) are ended, and a 287 connection that another app
 * holds is never ended. The holder that sees a newer claim lets go (its player stops, onYield tells the app), and
 * connects again when 287 is free and no newer claim is there. Not done: the clock across chunk joins is the
 * feed's estimate; the player's priming per chunk; car tests.
 */

const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const SOURCE_ID = 287, SINK_ID = 1024;
const ALSA = 'plug:smartx:CarLifeMedia_CF_48_STEREO';
const CC_INST = '1';            // the CommandControl instance (IFACES in anid.js)
const PLAYER = path.join(__dirname, 'tidal-player');
const ADTS = path.join(__dirname, 'animp4', 'adts.py');
const CLAIM_DIR = '/tmp/aurelm-287';   // the same folder tidal's car_audio.js uses (its claims are read here)
const APP = 'rideani';
const TAKEN_WAIT_MS = 30000;          // how long a play waits for 287 to be free before it gives up

function PcmAudio(opts, base, handlers) {
    this.opts = opts;
    this.base = base;              // the MediaPlayer Audio: its descriptions() (the service descriptions) are used here
    this.h = handlers || {};       // {time, state, error}: the daemon's handlers (MediaPlayer shape)
    this.cc = null;
    this.mp = null;                // no MediaPlayer in this backend: the daemon's MediaPlayer checks read it as "not there"
    this.connId = null;
    this.pending = null;
    this.releasing = null;
    this.diag = [];
    this.unsupported = null;
    this.hudMode = null;
    this.preList = null;
    this.session = null;           // the player run under way: {proc, gen, file, list, base, startMs, ended}
    this.gen = 0;
    this.file = null;
    this.claimAt = 0;              // when we started wanting the speakers (our claim file)
    this.asked = {};               // 287 connections of nobody's we already asked to end
    this.watch = null;             // the timer that looks for a newer claim while we hold 287
    this.yieldedTo = null;
    this.startChain = Promise.resolve();   // 0.1.214: starts run one after another (two players at once was the cause of the busy ALSA device)
}

PcmAudio.prototype.log = function (s) { this.opts.log('pcm: ' + s); };

PcmAudio.prototype.init = async function () {
    if (this.cc) return;
    const someip = typeof this.opts.someip === 'string' ? require(this.opts.someip) : this.opts.someip;
    const d = await this.base.descriptions();
    const cc = await someip.buildProxy(d.CommandControl, CC_INST);
    await cc.init();
    this.cc = cc;
};

PcmAudio.prototype.waitAvailable = async function () {
    const end = Date.now() + (this.opts.availWaitMs || 5000);
    while (!(await this.cc.isAvailable())) {
        if (Date.now() > end) throw new Error('CommandControl not available');
        await new Promise((r) => setTimeout(r, 100));
    }
};

// our source's leftover connections (a killed daemon, or the car's own) on 287 are ended before we connect
PcmAudio.prototype.dropLeftovers = async function () {
    if (!this.cc) return 0;
    await this.waitAvailable();
    const list = await this.cc.getValue('listOfMainConnections');
    const ours = (Array.isArray(list) ? list : []).filter((c) => c && c.sourceID === SOURCE_ID);
    for (const c of ours) {
        const r = await this.cc.callMethod('disconnect', { mainConnectionID: c.mainConnectionID }, 5000).catch((e) => String(e));
        this.log('leftover connection ' + c.mainConnectionID + ' disconnect ' + JSON.stringify(r));
    }
    return ours.length;
};

PcmAudio.prototype.why = function (e) { return e && e.message ? e.message : String(e); };
PcmAudio.prototype.sources = function () { return 'PCM (tidal-player, source ' + SOURCE_ID + ' -> sink ' + SINK_ID + ')'; };

// ---- the claims of the apps (see the header) ----
const claimPath = () => path.join(CLAIM_DIR, APP + '.json');
PcmAudio.prototype.claim = function (on) {
    try {
        if (!on) { fs.unlinkSync(claimPath()); return; }
        try { fs.mkdirSync(CLAIM_DIR); fs.chmodSync(CLAIM_DIR, 0o1777); } catch (e) { /* there already */ }
        this.claimAt = Date.now();
        fs.writeFileSync(claimPath(), JSON.stringify({ app: APP, at: this.claimAt }));
        try { fs.chmodSync(claimPath(), 0o644); } catch (e) { /* not ours to change */ }
    } catch (e) { this.log('claim: ' + e.message); }
};
// the newest claim of another app, if newer than ours
PcmAudio.prototype.newerClaim = function () {
    let best = null;
    try {
        fs.readdirSync(CLAIM_DIR).forEach((f) => {
            if (!/\.json$/.test(f) || f === APP + '.json') return;
            try { const c = JSON.parse(fs.readFileSync(path.join(CLAIM_DIR, f), 'utf8')); if (c && c.at > this.claimAt && (!best || c.at > best.at)) best = c; } catch (e) { /* half written */ }
        });
    } catch (e) { /* no folder */ }
    return best;
};
// does another app claim the speakers at all (any age, any file we cannot read)?
PcmAudio.prototype.otherClaim = function () {
    try { return fs.readdirSync(CLAIM_DIR).some((f) => /\.json$/.test(f) && f !== APP + '.json'); } catch (e) { return !(e && e.code === 'ENOENT'); }
};
// the 287 connections of nobody's: ended, each asked once (only when no app claims 287)
PcmAudio.prototype.endUnclaimed = async function (other) {
    const fresh = other.filter((c) => !this.asked[c.mainConnectionID]);
    if (!fresh.length || this.otherClaim()) return other;
    this.log('287 in use (' + other.map((c) => c.mainConnectionID).join(', ') + ') and claimed by no app: ending ' + JSON.stringify(fresh));
    for (const c of fresh) {
        this.asked[c.mainConnectionID] = true;
        try { this.log('disconnect ' + c.mainConnectionID + ' (unclaimed) ' + JSON.stringify(await this.cc.callMethod('disconnect', { mainConnectionID: c.mainConnectionID }, 5000))); } catch (e) { this.log('disconnect ' + c.mainConnectionID + ': ' + e); }
    }
    return (await this.on287()).filter((c) => !this.isOurs(c));
};
PcmAudio.prototype.on287 = async function () {
    const r = await this.cc.callMethod('getListMainConnections', {}, 5000).catch(() => null);
    const list = Array.isArray(r) ? r : (r && Object.values(r).find(Array.isArray)) || [];
    return list.filter((x) => x && x.sourceID === SOURCE_ID);
};
PcmAudio.prototype.isOurs = function (c) { return this.connId !== null && c.mainConnectionID === this.connId; };

// connects 287 -> 1024; waits while another app holds 287 (up to TAKEN_WAIT_MS); never ends another app's connection
// 0.1.204: source 287 must be marked available (RoutingControlObserver.hookSourceAvailablityStatusChange, as the tidal app
// does before its connect) or the connect stays CS_CONNECTING with no sound.
// 0.1.205: its description comes from the same resolution as the other services (MainApp src-gen, then the unit's catalog
// /etc/oap/someip/someip-interfaces.json, see Audio.resolve); without one this logs why and changes nothing.
const RCO_ID = 'org.genivi.am.routinginterface.RoutingControlObserver';
PcmAudio.prototype.routing = async function (on) {
    try {
        if (!this.rco) {
            const all = await this.base.descriptions();
            const desc = all && all.RoutingControlObserver;
            if (!desc) { this.log('routing: no description of ' + RCO_ID + ' (MainApp src-gen or catalog): source ' + SOURCE_ID + ' availability not set'); return false; }
            this.log('routing: description of ' + RCO_ID + ' from ' + ((this.base.from || {}).RoutingControlObserver || '?'));
            const someip = typeof this.opts.someip === 'string' ? require(this.opts.someip) : this.opts.someip;
            const rco = await someip.buildProxy(desc, '1');
            await rco.init();
            // tidal's car_audio.js waits up to 5 s for the provider: a fresh proxy answers "Service unavailable" until it is found
            if (!(rco.isAvailable && rco.isAvailable())) {
                await new Promise((res) => {
                    const t = setTimeout(res, 5000);
                    try { rco.subscribeToAvailability((a) => { if (a) { clearTimeout(t); res(); } }); } catch (e) { clearTimeout(t); res(); }
                });
            }
            this.log('routing: provider ' + (rco.isAvailable && rco.isAvailable() ? 'available' : 'not available after 5 s (trying anyway)'));
            this.rco = rco;
        }
        const r = await this.rco.callMethod('hookSourceAvailablityStatusChange',
            { sourceID: SOURCE_ID, availability: { availability: on ? 'A_AVAILABLE' : 'A_UNAVAILABLE', availabilityReason: 0 } }, 5000);
        this.log('routing: source ' + SOURCE_ID + ' ' + (on ? 'available' : 'unavailable') + ' ' + JSON.stringify(r));
        return true;
    } catch (e) {
        this.log('routing: ' + (e && e.message || e));
        return false;
    }
};

PcmAudio.prototype.connect = async function () {
    await this.init();
    await this.waitAvailable();
    const end = Date.now() + (this.opts.pcmTakenWaitMs || TAKEN_WAIT_MS);
    for (;;) {
        let other = (await this.on287()).filter((c) => !this.isOurs(c));
        if (other.length) other = await this.endUnclaimed(other);
        if (!other.length && !(this.yieldedTo && this.newerClaim())) break;
        if (Date.now() > end) throw new Error('287 is taken by another app (' + (this.yieldedTo || 'in use') + ')');
        await new Promise((r) => setTimeout(r, 1000));
    }
    this.yieldedTo = null;
    this.asked = {};
    await this.routing(true);   // 0.1.204: before the connect, as the tidal app does
    const go = () => this.cc.callMethod('connect', { sourceID: SOURCE_ID, sinkID: SINK_ID }, 5000).then((x) => { this.log('connect ' + JSON.stringify(x)); return x; });
    let r = await go();
    if (r && r.amError === 'E_ALREADY_EXISTS') { await this.dropLeftovers(); r = await go(); }
    if (!r || (r.amError !== 'E_OK' && r.amError !== 'E_ALREADY_EXISTS')) throw new Error('audio connect: ' + (r && r.amError));
    this.connId = (r.mainConnectionID === undefined || r.mainConnectionID === null) ? -1 : r.mainConnectionID;
    // 0.1.204: the connection's state (CONNECTING or CONNECTED) is what decides whether there is sound: logged
    const st = await this.cc.getValue('listOfMainConnections').catch((e) => 'read failed: ' + e);
    this.log('connection state ' + JSON.stringify(st).slice(0, 400));
    this.claim(true);
};

// while we hold 287: a newer claim of another app means we let go (player stopped, connection ended, onYield)
PcmAudio.prototype.startWatch = function () {
    this.stopWatch();
    this.watch = setInterval(() => {
        if (this.connId === null || !this.session) return;
        const c = this.newerClaim();
        if (!c) return;
        this.log(c.app + ' wants the speakers (since ' + new Date(c.at).toISOString() + '): letting go');
        this.yieldedTo = c.app;
        this.release().catch((e) => this.log('yield: ' + (e && e.message || e)));
        if (typeof this.opts.onYield === 'function') { try { this.opts.onYield(c.app); } catch (e) { this.log('onYield: ' + e); } }
    }, 2000);
};
PcmAudio.prototype.stopWatch = function () { if (this.watch) { clearInterval(this.watch); this.watch = null; } };

// the chunk list to feed: the folder's index.json from the file on (a chunk), else the file alone
// 0.1.210: the chunk lengths come from the daemon's own table (the library's chunks, passed in as table: file, start_ms,
// dur_ms) first, then from audio/index.json; a chunk with no length is logged (its clock would never reach the daemon).
function feedList(file, startMs, table) {
    const dir = path.dirname(file), base = path.basename(file);
    let ix = null;
    try { ix = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')); } catch (e) { ix = null; }
    const tab = Array.isArray(table) && table.length ? table : (Array.isArray(ix) ? ix : null);
    if (!tab) return { list: [{ path: file, start: 0, dur: 0 }], first: 0, note: 'no index' };
    const at = tab.findIndex((c) => c && c.file === base);
    if (at < 0) return { list: [{ path: file, start: 0, dur: 0 }], first: 0, note: 'file not in the table (' + tab.length + ' entries)' };
    const list = tab.slice(at).map((c) => {
        const own = Array.isArray(ix) ? ix.find((x) => x && x.file === c.file) : null;
        const d = Number(c.dur_ms) || (own && Number(own.dur_ms)) || 0;
        return { path: path.join(dir, c.file), start: Number(c.start_ms) || 0, dur: d };
    });
    return { list, first: at, startMs: startMs, note: 'table ' + (table && table.length ? 'daemon' : 'index.json') };
}

// starts the player at file (from startMs into it), the chunks after it fed in order
// 0.1.214: the starts run one after another: a second start (seek + replay at once) no longer spawns a second player
PcmAudio.prototype.startSession = function (file, startMs) {
    const q = { file: file, startMs: startMs || 0, promise: null, started: false };
    this.joined = null;   // 0.1.220: a chunk joined by replay() (seek() checks it)
    const run = this.startChain.then(() => { q.started = true; if (this.queued === q) this.queued = null; return this.startSessionNow(file, q.startMs, q); });
    q.promise = run;
    this.queued = q;   // 0.1.214: the start that is waiting (seek() joins it when it is the same place)
    this.startChain = run.catch(() => {});
    return run;
};
// 0.1.220: the player waits for the next chunk too (its file, done): with only one chunk queued (1.5 s) the sound stopped
// at the chunk's end until the next one was fed (58EQGU5Y, RV4XFS2J). q.startMs is read after the wait: a seek may have moved it.
PcmAudio.prototype.chunkReady = function (p) {
    const name = path.basename(p);
    const row = Array.isArray(this.chunkTable) ? this.chunkTable.find((k) => k && k.file === name) : null;
    return fs.existsSync(p) && (!row || row.done !== false);
};
PcmAudio.prototype.waitFirstChunks = async function (file, n, maxMs) {
    const need = feedList(file, 0, this.chunkTable).list.slice(0, n);
    const end = Date.now() + maxMs;
    while (!need.every((c) => this.chunkReady(c.path)) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    if (!need.every((c) => this.chunkReady(c.path))) this.log('pcm: start anyway: the next chunk is not there after ' + maxMs + ' ms');
};
PcmAudio.prototype.startSessionNow = async function (file, startMs, q) {
    await this.waitFirstChunks(file, 2, 8000);
    if (q) startMs = q.startMs;
    await this.stopSession();   // one player at a time
    if (this.connId === null) await this.connect();
    const gen = ++this.gen;
    const { list, note } = feedList(file, startMs, this.chunkTable);
    this.log('pcm: player start at ' + path.basename(file) + ' ' + Math.round(startMs || 0) + ' ms, wall ' + Date.now() + ' ms, gen ' + gen);
    this.log('pcm: chunk lengths from ' + (note || '?') + ': ' + list.slice(0, 3).map((c) => path.basename(c.path) + ' ' + c.dur + ' ms').join(', '));
    const env = Object.assign({}, process.env, {
        MGU_AUDIO: 'alsa:' + ALSA,
        MGU_RUN_AS: this.opts.pcmRunAs || 'nobody',
        MGU_GROUPS: 'mgu_alsa,audio',
        MGU_PREBUFFER_MS: '1500'
    });
    if (startMs > 0) env.MGU_START_MS = String(Math.round(startMs));
    const proc = cp.spawn(PLAYER, [], { env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    const s = { proc, gen, file, list, base: 0, startMs: startMs || 0, ended: false, sawTick: false, pos: 0 };
    this.session = s;
    this.file = file;
    this.startWatch();
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => { if (this.session === s) this.onLine(s, line); });
    proc.stderr.on('data', (d) => this.log('player: ' + String(d).trim().slice(0, 300)));
    // 0.1.222: every exit with its code, signal, wall time and how long it ran; a stop of ours is marked as one
    const spawnedAt = Date.now();
    proc.on('exit', (code, signal) => {
        const wasOurs = this.session !== s;
        if (this.session === s) this.session = null;
        this.log('pcm: player exit code ' + code + ' signal ' + (signal || '-') + ' at ' + Date.now() + ' ms, ran ' + (Date.now() - spawnedAt) + ' ms, gen ' + gen + ', ' + (s.ended ? 'the end' : (wasOurs ? 'stopped by the daemon' : 'NOT stopped by the daemon')));
        if (!s.ended && code !== 0) this.log('player exit ' + code);
    });
    proc.on('error', (e) => this.log('player: ' + e.message));
    proc.stdin.on('error', (e) => this.log('pcm: player input error at ' + Date.now() + ' ms: ' + e.message));
    this.feed(s).catch((e) => this.log('feed: ' + (e && e.message || e)));
    return s;
};

// one ADTS child per chunk, its output piped to the player's stdin (end of the last chunk ends the input)
PcmAudio.prototype.feed = async function (s) {
    // 0.1.200: the car's PATH has no python3 ("spawn python3 ENOENT"); the mgu-python one is the car's own (anid.js fetcher uses it)
    const py = this.opts.pythonCmd || '/var/opt/mgu-python/current/bin/python3';
    let t = 0;   // the chunks' start on the session clock (ms), estimated from index dur_ms
    for (const c of s.list) {
        if (this.session !== s || s.proc.stdin.destroyed) return;
        // 0.1.211: the list runs on into chunks not fetched yet: a missing file made adts fail and the player's input end
        // (a gap at each boundary, the player restarted there). The chunk is waited for: its file, and done in the daemon's table.
        const waitStart = Date.now();
        for (;;) {
            if (this.session !== s || s.proc.stdin.destroyed) return;
            const name = path.basename(c.path);
            const row = Array.isArray(this.chunkTable) ? this.chunkTable.find((k) => k && k.file === name) : null;
            const ready = fs.existsSync(c.path) && (!row || row.done !== false);
            if (ready) break;
            if (Date.now() - waitStart > 180000) { this.log('pcm: ' + name + ' not ready after 180 s: the sound ends here'); return; }
            if (Date.now() - waitStart > 0 && (Date.now() - waitStart) % 5000 < 250) this.log('pcm: waiting for ' + name + ' (' + (row ? (row.done ? 'done' : 'not done') : 'not in the table') + ', file ' + (fs.existsSync(c.path) ? 'there' : 'missing') + ')');
            await new Promise((r) => setTimeout(r, 250));
        }
        s.chunks = s.chunks || [];
        s.chunks.push({ file: path.basename(c.path), at: t, dur: c.dur });
        t += c.dur;
        await new Promise((resolve, reject) => {
            const child = cp.spawn(py, ['-I', ADTS, c.path], { stdio: ['ignore', 'pipe', 'pipe'] });
            // 0.1.222: how fast this chunk went into the player (bytes, time), and when the player's input was full (drain)
            const feedT0 = Date.now();
            let feedBytes = 0;
            this.log('pcm: feed ' + path.basename(c.path) + ' start at ' + feedT0 + ' ms (session ' + Math.round(t - c.dur) + ' ms, ' + c.dur + ' ms long)');
            child.stdout.on('data', (d) => { feedBytes += d.length; });
            child.stderr.on('data', (d) => this.log('pcm: feed ' + path.basename(c.path) + ' stderr at ' + Date.now() + ' ms: ' + String(d).trim().slice(0, 200)));
            child.on('error', (e) => this.log('pcm: feed ' + path.basename(c.path) + ' error at ' + Date.now() + ' ms: ' + e.message));
            s.proc.stdin.once('drain', () => this.log('pcm: player input drained at ' + Date.now() + ' ms'));
            s.child = child;   // 0.1.214: killed when the session stops (it wrote into a player that was gone)
            child.stderr.on('data', (d) => this.log('adts: ' + String(d).trim().slice(0, 200)));
            child.stdout.pipe(s.proc.stdin, { end: false });
            child.on('error', reject);
            // 0.1.214: a feeder killed on purpose (its session stopped) is not an error
            child.on('close', (code) => {
                this.log('pcm: feed ' + path.basename(c.path) + ' end at ' + Date.now() + ' ms: ' + feedBytes + ' B in ' + (Date.now() - feedT0) + ' ms, exit ' + code);
                if (code === 0 || this.session !== s) resolve(); else reject(new Error('adts exit ' + code + ' for ' + path.basename(c.path)));
            });
        });
    }
    if (this.session === s && !s.proc.stdin.destroyed) s.proc.stdin.end();
};

PcmAudio.prototype.onLine = function (s, line) {
    if (line.indexOf('MGU ') !== 0) return;
    let ev;
    try { ev = JSON.parse(line.slice(4)); } catch (e) { return; }
    if (ev.ev === 'open') {
        s.duration = typeof ev.duration === 'number' ? ev.duration : null;
        this.log('pcm: open event, duration ' + s.duration + ' ms');
    } else if (ev.ev === 'tick') {
        // 0.1.214: the player's pos is already the file's own position (the start skip included): the start is not added again
        const sessionMs = (ev.pos || 0) * 1000;
        s.lastMs = sessionMs;
        if (!s.sawTick) { s.sawTick = true; this.log('pcm: first tick pos ' + ev.pos + ' s, session ' + sessionMs + ' ms: PLAYER_STATE_PLAY'); this.emitState('PLAYER_STATE_PLAY'); }
        // the chunk the clock is in: its own clock (from 0) is what the daemon reads as elapsed
        let cur = s.chunks && s.chunks.length ? s.chunks[0] : null;
        if (s.chunks) for (const c of s.chunks) if (c.at <= sessionMs) cur = c;
        s.ticks = (s.ticks || 0) + 1;
        // 0.1.222: every tick, with the wall clock: the player's pos against the time between its ticks shows whether
        // the sound runs slow (pos grows less than the wall) or the ticks come late (the player or the pipe stalled)
        const nowMs = Date.now();
        const dWall = s.lastTickWall ? nowMs - s.lastTickWall : 0;
        const dPos = s.lastTickPos != null ? sessionMs - s.lastTickPos : 0;
        this.log('pcm: tick #' + s.ticks + ' wall ' + nowMs + ' pos ' + ev.pos + ' s (+' + Math.round(dPos) + ' ms in +' + dWall + ' ms wall), state ' + ev.state + ', buffered ' + ev.buffered + ' s, dropped ' + ev.dropped + ', chunk at ' + (cur && cur.at) + ' dur ' + (cur && cur.dur));
        s.lastTickWall = nowMs;
        s.lastTickPos = sessionMs;
        if (cur && cur.dur > 1) this.emitTime({ elapsed: Math.max(0, sessionMs - cur.at), total: cur.dur });
        else this.log('pcm: tick not sent to the daemon: no chunk (or dur <= 1)');
    } else if (ev.ev === 'end') {
        s.ended = true;
        this.emitState('PLAYER_STATE_STOP');
    } else if (ev.ev === 'error') {
        s.ended = true;
        this.log('player error ' + ev.code + ': ' + ev.message);
    }
};

PcmAudio.prototype.emitState = function (v) { if (typeof this.h.state === 'function') { try { this.h.state(v); } catch (e) { this.log('state: ' + e); } } };
PcmAudio.prototype.emitTime = function (v) { if (typeof this.h.time === 'function') { try { this.h.time(v); } catch (e) { this.log('time: ' + e); } } };

PcmAudio.prototype.control = function (s, line) {
    if (line === 'pause') s.paused = true;   // 0.1.221: the daemon's STOP (a seek waiting for its chunk) leaves the stream paused
    if (line === 'resume') s.paused = false;
    try { s.proc.stdio[3].write(line + '\n'); } catch (e) { this.log('control: ' + e.message); }
};

// 0.1.214: the player is gone (exit) before this returns: the ALSA device is free only then (a new player found it busy)
PcmAudio.prototype.stopSession = async function () {
    const s = this.session;
    this.session = null;
    if (!s) return;
    this.log('pcm: stop at ' + Date.now() + ' ms: player ' + (s.proc.exitCode === null && !s.proc.signalCode ? 'running' : 'already gone') + ', feed ' + (s.child ? 'stopped' : 'none') + ', stream at ' + (typeof s.lastMs === 'number' ? Math.round(s.lastMs) : '?') + ' ms');
    if (s.child) { try { s.child.kill('SIGKILL'); } catch (e) { /* already done */ } }
    const gone = new Promise((res) => {
        if (s.proc.exitCode !== null || s.proc.signalCode) return res();
        s.proc.once('exit', () => res());
        setTimeout(res, 3000);
    });
    this.control(s, 'quit');
    try { s.proc.stdin.destroy(); } catch (e) { /* already closed */ }
    await gone;
    if (s.proc.exitCode === null && !s.proc.signalCode) { try { s.proc.kill('SIGKILL'); } catch (e) { /* gone */ } this.log('pcm: player did not quit in 3 s: killed'); }
};

PcmAudio.prototype.disconnect = async function (id) {
    try {
        if (id === -1) throw new Error('no connection id');
        this.log('disconnect ' + JSON.stringify(await this.cc.callMethod('disconnect', { mainConnectionID: id }, 5000)));
    } catch (e) {
        this.log('disconnect failed: ' + e + '; sweeping source ' + SOURCE_ID);
        await this.dropLeftovers().catch((e2) => this.log('sweep failed: ' + e2));
    }
    await this.routing(false);   // 0.1.204: the source is unavailable again once we let go
};

// 0.1.214: play() and replay() set the file at once (not when the start has run): a seek that comes next uses the new file
PcmAudio.prototype.play = function (file) {
    this.file = file;
    const p = this.startSession(file, 0);
    this.pending = p.catch(() => {});
    return p;
};

// 0.1.221: a join needs a running stream that reaches the chunk soon. A paused stream never does, and a chunk more than one
// chunk ahead of the stream's place comes after audio the stream would play first (ZKL9LKWV: paused at 4.9 s, chunk 4 at 80 s).
PcmAudio.prototype.joinable = function (s, name) {
    if (s.paused) return false;
    const i = s.list.findIndex((c) => path.basename(c.path) === name);
    if (i < 0) return false;
    let at = 0;
    for (let k = 0; k < i; k++) at += s.list[k].dur || 0;
    const ahead = at - (typeof s.lastMs === 'number' ? s.lastMs : 0);
    return ahead >= -JOIN_TOLERANCE_MS && ahead <= 25000;
};
PcmAudio.prototype.resumeIfPaused = function () {
    const s = this.session;
    if (s && s.paused) { this.log('pcm: the stream was paused at the wait: resumed'); this.control(s, 'resume'); }
};

// the next chunk of the playing session is in its list: the stream goes on, nothing restarts. Else a new player, with the reason logged.
PcmAudio.prototype.replay = function (file, opts) {
    const s = this.session;
    const name = path.basename(file);
    const inList = !!(s && s.list && s.list.some((c) => path.basename(c.path) === name));
    const sameDir = !!(s && path.dirname(file) === path.dirname(s.file));
    const userSeek = !!(opts && opts.userSeek);   // 0.1.222: the user's seek, not the daemon's chunk switch: never a join
    this.file = file;
    if (userSeek) {
        this.log('pcm: user seek into ' + name + ': new player (no join)');
        const p0 = this.startSession(file, 0);
        this.pending = p0.catch(() => {});
        return p0;
    }
    if (inList && sameDir && this.joinable(s, name)) {
        this.log('pcm: chunk ' + name + ' is in the running stream: joined, no restart');
        this.joined = { file: name };   // 0.1.220: seek() to this chunk's start does not restart the stream
        return Promise.resolve();
    }
    this.log('pcm: new player for ' + name + ': ' + (!s ? 'no session' : !sameDir ? 'other folder' : !inList ? 'not in the stream' : 'paused, or too far ahead of the stream'));
    const p = this.startSession(file, 0);
    this.pending = p.catch(() => {});
    return p;
};

PcmAudio.prototype.button = function (b) {
    const s = this.session;
    if (!s) return Promise.resolve();
    if (b === 'STOP') this.control(s, 'pause');
    else if (b === 'PLAY') this.control(s, 'resume');
    return Promise.resolve();
};

// a seek inside the playing file: a new player at that place (the chunk that holds it is found by the daemon's ms)
// 0.1.213: the daemon's chunk switch calls replay() and then seek() to the chunk's start. When the running stream is
// already at that place (within 1.5 s: the chunk is joined in the stream), seek() changes nothing: no player restart.
// A real seek (another place) still starts a new player.
const JOIN_TOLERANCE_MS = 1500;
PcmAudio.prototype.seek = function (ms) {
    const file = this.file;
    if (!file) return Promise.resolve();
    const want0 = Math.max(0, ms);
    const q = this.queued;
    const jn = this.joined;
    this.joined = null;
    if (q && !q.started && q.file === file) {   // 0.1.220: the start not begun yet takes this place: no second player
        q.startMs = want0;
        this.log('pcm: seek to ' + path.basename(file) + ' ' + Math.round(want0) + ' ms: the start not begun yet takes it: no second player');
        return q.promise;
    }
    if (jn && jn.file === path.basename(file) && want0 <= JOIN_TOLERANCE_MS && this.session) {   // 0.1.220: a joined chunk's start
        this.log('pcm: seek to ' + path.basename(file) + ' ' + Math.round(want0) + ' ms: the joined chunk start is in the stream (stream ' + Math.round(this.session.lastMs || 0) + ' ms): no restart');
        this.resumeIfPaused();
        return Promise.resolve();
    }
    if (q && q.file === file && Math.abs(q.startMs - want0) < JOIN_TOLERANCE_MS) {
        this.log('pcm: seek to ' + path.basename(file) + ' ' + Math.round(want0) + ' ms: the same start is already queued: no second player');
        return q.promise;
    }
    const s = this.session;
    if (s && s.sawTick && s.chunks && typeof s.lastMs === 'number' && path.dirname(file) === path.dirname(s.file)) {
        const c = s.chunks.find((x) => x.file === path.basename(file));
        if (c) {
            const want = c.at + want0;
            if (Math.abs(want - s.lastMs) < JOIN_TOLERANCE_MS) {
                this.log('pcm: seek to ' + path.basename(file) + ' ' + Math.round(ms) + ' ms: the stream is there (stream ' + Math.round(s.lastMs) + ' ms, want ' + Math.round(want) + ' ms): no restart');
                this.resumeIfPaused();
                return Promise.resolve();
            }
            this.log('pcm: seek to ' + path.basename(file) + ' ' + Math.round(ms) + ' ms: stream ' + Math.round(s.lastMs) + ' ms, want ' + Math.round(want) + ' ms: new player');
        }
    }
    const p = this.startSession(file, want0).then(() => {});
    this.pending = p.catch(() => {});
    return p;
};

PcmAudio.prototype.release = async function () {
    this.stopWatch();
    if (this.pending) await this.pending;
    if (this.releasing) await this.releasing;
    await this.stopSession();
    if (this.connId === null) return;
    const id = this.connId;
    this.connId = null;
    this.claim(false);
    const p = this.releasing = this.disconnect(id);
    try { await p; } finally { if (this.releasing === p) this.releasing = null; }
};

module.exports = { PcmAudio: PcmAudio, SOURCE_ID: SOURCE_ID, SINK_ID: SINK_ID };
