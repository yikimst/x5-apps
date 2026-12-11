#!/usr/bin/env node
'use strict';
// Stand-in for anidec 0.1.24 (the deployed chunk_end path) on the real index.bin of a streamed video: records in display
// order; `chunk <rec_end>` sets a bound; the bound's picture time is the largest pts of its first rec_end records; once a
// shown frame reaches it, `{"ev":"chunk_end","rec_end":N,"pts":P}` once. Commands: clock, seek, pause, resume, video, chunk, quit.
const fs = require('fs');
const log = (s) => { if (process.env.FAKE_ANIDEC_LOG) fs.appendFileSync(process.env.FAKE_ANIDEC_LOG, s + '\n'); };
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const dir = process.argv[process.argv.indexOf('--dir') + 1];
const monoNow = () => { const t = process.hrtime(); return Math.floor(t[0] * 1000 + t[1] / 1e6); };
function readIndex() {
    const b = fs.readFileSync(dir + '/index.bin');
    const n = b.readUInt32LE(16), recs = [];
    for (let i = 0; i < n; i++) recs.push({ pts: b.readUInt32LE(32 + i * 17), key: b[32 + i * 17 + 16] === 1 });
    return recs;
}
let recs = readIndex();
const bounds = [];   // { rec, pts (null until resolved), done }
let clock = null, paused = false, frozen = 0, pidx = 0, shownPts = -1, ready = false;
let sorted = [];
function resolve(b) {
    if (b.pts !== null) return true;
    if (b.rec > recs.length) return false;
    let m = -1;
    for (let i = 0; i < b.rec; i++) m = Math.max(m, recs[i].pts);
    b.pts = m;
    return true;
}
function rebuild() { sorted = recs.map((r) => r.pts).sort((a, b) => a - b); }
rebuild();
function pos(now) { return paused || !clock ? frozen : clock.e + (now - clock.m); }
function step() {
    recs = readIndex();
    rebuild();
    if (!ready && recs.length) { ready = true; out({ ev: 'ready', w: 1920, h: 1080, fps: 30 }); }
    if (!clock && !paused) return;
    const p = pos(monoNow());
    while (pidx < sorted.length && sorted[pidx] <= p + 8) {
        shownPts = sorted[pidx++];
        for (const b of bounds) {
            if (b.done || !resolve(b)) continue;
            if (shownPts >= b.pts) {
                b.done = true;
                const lag = Number(process.env.LEGACY_LAG_MS || 0);   // the picture's own lag (decode, output) behind the clock
                setTimeout(() => out({ ev: 'chunk_end', rec_end: b.rec, pts: shownPts }), lag);
                log('chunk_end ' + b.rec + ' at ' + shownPts + ' (clock ' + Math.round(p) + ')');
            }
        }
    }
}
setInterval(step, 10);
let buf = '';
process.stdin.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        log('in ' + l);
        const p = l.split(' ');
        if (p[0] === 'chunk') {
            const rec = Number(p[1]);
            if (rec > 0 && (!bounds.length || rec > bounds[bounds.length - 1].rec)) bounds.push({ rec, pts: null, done: false });
        } else if (p[0] === 'seek') {
            const ms = Number(p[1]);
            pidx = sorted.findIndex((x) => x >= ms);
            if (pidx < 0) pidx = sorted.length;
            // as Player::seek: the bounds the seek passed are not reported again; the ones ahead are, when reached again
            for (const b of bounds) b.done = b.pts !== null && b.pts <= ms;
            frozen = ms;
            if (clock) clock = { e: ms, m: monoNow() };
        } else if (p[0] === 'clock') {
            clock = { e: Number(p[1]), m: Number(p[2]) };
            if (paused) frozen = clock.e;
        } else if (p[0] === 'pause') { frozen = pos(monoNow()); paused = true; }
        else if (p[0] === 'resume') { paused = false; clock = { e: frozen, m: monoNow() }; }
        else if (p[0] === 'quit') process.exit(0);
    }
});
process.stdin.on('end', () => process.exit(0));
