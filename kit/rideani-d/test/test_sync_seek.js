'use strict';
// 0.1.21: seeks forward and back (at chunk boundaries and at random), checked against the video clock: the picture runs
// on its own and the sound must sit at the same place. Uses the simulation world of test_sync_sim.js (not a car).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, 'test_sync_sim.js'), 'utf8');
const cut = src.indexOf('\nasync function main()');
const M = new Function('require', '__dirname', src.slice(0, cut) + '\nreturn { world, run, CH, TOTAL, now: () => now, boundaryEnds };')(require, __dirname);
const { world, run, CH, TOTAL } = M;

let epoch = 0;   // each seek starts a new epoch: a repeat across a seek is the seek's own doing, not a boundary's
async function seekTo(d, ms, playMs) {
    epoch++;
    d.sim.inSeek = true;   // a seek's own replay of its chunk is expected; only the boundaries' restarts count
    const p = d.seek(ms);
    d.sim.truth = ms;
    d.sim.rep = M.boundaryEnds().filter((e) => e <= ms).length;   // the ends past the seek are still to come
    let worst = await run(d, 1000, 0, '  seek ' + ms);
    await p;
    d.sim.inSeek = false;
    worst = Math.max(worst, await run(d, playMs - 1000, 0, '  play after ' + ms));
    return worst;
}

async function main() {
    const first = '/c/lib-3/audio/' + CH[0].file;
    const d = world({});
    const origReplay = d.audio.replay;
    d.audio.replay = function (file) { if (!d.sim.inSeek) (d.sim.boundaryReplays = d.sim.boundaryReplays || []).push({ f: file, epoch }); return origReplay.call(this, file); };
    d.playingFile = first; d.sim.replays = [first];
    d.audioPathFor(0, false); d.sim.file = first; d.sim.idx = 0; d.sim.playing = true; d.sim.p = 0;
    d.elapsed = 0; d.lastTickAt = M.now();
    let worst = 0;
    // 1. to each boundary from just before and just after it, then back from the end of each chunk
    const bounds = []; let acc = 0; for (const c of CH) { bounds.push(acc); acc += c.dur_ms; }
    const targets = [];
    for (const b of bounds.slice(1, -1)) targets.push(b - 150, b + 20, b - 1);
    for (const b of bounds.slice(1, -1).reverse()) targets.push(b + 2000);
    for (const t of targets) worst = Math.max(worst, await seekTo(d, t, 2500));
    // 2. random seeks (fixed seed), each followed by 4 s of play
    let s = 12345; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 40; i++) worst = Math.max(worst, await seekTo(d, Math.floor(rnd() * (TOTAL - 8000)), 4000));
    const br = d.sim.boundaryReplays || [];
    const same = br.filter((r, i, a) => i > 0 && a[i - 1].f === r.f && a[i - 1].epoch === r.epoch).length;
    console.log('seeks:', targets.length + 40, 'worst error', worst, 'ms; same-chunk boundary restarts', same, '; dry stops', d.sim.dry || 0);
    assert.strictEqual(same, 0, same + ' restarts of the chunk already playing');
    assert.strictEqual(d.sim.dry || 0, 0, 'the player ran dry');
    assert.ok(worst <= 300, 'sound drifts from the picture by ' + worst + ' ms');
    console.log('SEEK SYNC PASS');
}
main().catch((e) => { console.error('SEEK SYNC FAIL:', e.message); process.exit(1); });
