#!/usr/bin/env node
'use strict';
// 0.1.26 test stand-in for anidec's chunk-file commands, on the real index files (MGYI, 17-byte records). No pixels:
// a shown record is a frame. Commands: open <id> <video> <index> (ready once; the chunk plays from its first record),
// seek <ms> (the key record at or before ms), clock <elapsed> <mono>, pause, resume, video <0|1>, quit. Sends `ready`,
// and `chunk_done <id>` once the last record of the open chunk is shown. Logs every line to $FAKE_ANIDEC_LOG.
const fs = require('fs');
const log = (s) => { if (process.env.FAKE_ANIDEC_LOG) fs.appendFileSync(process.env.FAKE_ANIDEC_LOG, Date.now() % 1000000 + ' ' + s + '\n'); };
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
let cur = null, next = 0, target = -1, clock = null, paused = false, frozen = 0, readyOnce = false, doneSent = false;
let shown = [];
function loadIndex(p) {
    const b = fs.readFileSync(p);
    const n = b.readUInt32LE(16), recs = [];
    for (let i = 0; i < n; i++) {
        const o = 32 + i * 17;
        recs.push({ pts: b.readUInt32LE(o), key: b[o + 16] === 1 });
    }
    return recs;
}
// CLOCK_MONOTONIC in ms, as the daemon's monoMs() sends it (process.hrtime is that clock)
const monoNow = () => { const t = process.hrtime(); return Math.floor(t[0] * 1000 + t[1] / 1e6); };
function pos(now) { return paused || !clock ? frozen : clock.e + (now - clock.m); }
function step() {
    if (!cur) return;
    const now = monoNow(), p = pos(now);
    while (next < cur.recs.length && cur.recs[next].pts <= p + 8) {
        const r = cur.recs[next];
        if (r.pts >= target) { shown.push(r.pts); }
        next++;
    }
    target = -1;
    if (next >= cur.recs.length && !doneSent) { doneSent = true; out({ ev: 'chunk_done', id: cur.id }); log('chunk_done ' + cur.id); }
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
        if (p[0] === 'open') {
            const id = Number(p[1]);
            cur = { id, recs: loadIndex(p.slice(3).join(' ')) };   // paths: no spaces in the test
            next = 0; doneSent = false; target = -1; shown = [];
            if (!readyOnce) { readyOnce = true; out({ ev: 'ready', w: 1920, h: 1080, fps: 30 }); }
        } else if (p[0] === 'seek' && cur) {
            const ms = Number(p[1]);
            let k = 0;
            for (let j = 0; j < cur.recs.length && cur.recs[j].pts <= ms; j++) if (cur.recs[j].key) k = j;
            next = k; doneSent = false; target = ms; frozen = ms;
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
process.on('SIGTERM', () => process.exit(0));
