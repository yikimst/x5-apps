#!/usr/bin/env node
'use strict';
// Stand-in for anifetch.py's chunk events, for the start test: the picture (8 s) comes first, the first sound chunk
// (n=0) only after SOUND_MS. Prints one JSON event per line, like anifetch.py.
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const SOUND_MS = Number(process.env.SOUND_MS || 1500);
out({ ev: 'meta', duration_s: 120, title: 'fake' });
out({ ev: 'video', ms: 8000, frames: 192, bytes: 1000, pct: 7 });
setTimeout(() => {
    out({ ev: 'chunk', file: '000000.m4a', start_ms: 0, dur_ms: 6000, video: 'video/000000.h264', index: 'video/000000.idx', n: 0 });
    out({ ev: 'done' });
}, SOUND_MS);
