'use strict';
// 0.1.24: the seek's chunk wait is event-driven: no clock. It ends with that chunk (onChunk) or the fetch's end (end() ->
// seekNoChunk). A stub daemon, no car.
const assert = require('assert');
const { Daemon } = require('../anid.js');
const P = Daemon.prototype;
function fake(over) {
    const calls = [];
    return Object.assign(Object.create(P), {
        cur: { id: 'lib-3', dir: '/c/lib-3' }, gen: 1, seekWait: true, elapsed: 0, calls,
        opts: {}, log: () => {},
        failPlayback(msg) { calls.push(['fail', msg]); return Promise.resolve(); },
        toYtdec() {}, checkBuffering() {}, firstTime() {},
        audio: { button() { calls.push(['STOP']); return Promise.resolve(); } },
    }, over || {});
}
(async () => {
    // 1. waitChunk waits for events only: STOP and buffering, no timer armed
    const realSet = global.setTimeout; let timers = 0;
    global.setTimeout = (...a) => { timers++; return realSet(...a); };
    try {
        const w = fake({ seekWait: false });
        w.waitChunk(5000);
        assert.strictEqual(w.seekWait, true, 'waiting');
        assert.deepStrictEqual(w.calls, [['STOP']], 'stopped, no timer');
        assert.strictEqual(timers, 0, 'no clock in the wait');
    } finally { global.setTimeout = realSet; }
    // 2. the video ended with no sound: the play fails, with a message the car shows
    let d = fake();
    await d.seekNoChunk();
    assert.strictEqual(d.calls[0][0], 'fail');
    assert.match(d.calls[0][1], /no sound/);
    console.log('ALL PASS (seek wait, event-driven)');
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
