'use strict';
// the signal bridge across a sleep: the child keeps running while the car sleeps; if it dies during the sleep, the
// bridge starts it again and sends the subscriptions again before the wake; calls during the outage fail, nothing
// else breaks. (The real PrepareForSleep comes from D-Bus on the car; this checks the bridge under the same events.)
const path = require('path');
const { createBridge } = require('../signals_bridge.js');
let fails = 0;
function check(name, ok, info) { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(info))); if (!ok) fails++; }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const unhandled = [];
process.on('unhandledRejection', (e) => unhandled.push(String(e && e.message || e)));

(async () => {
    const seen = [];
    const b = createBridge({ node: process.execPath, libPath: path.join(__dirname, 'fake_signals_lib.js'), restartMs: 200, log: (t) => seen.push(String(t)) });
    await wait(300);
    await b.watch('de.x.Vehicle', '1', { speed: (v) => seen.push('speed ' + v.field) });
    const p = await b.proxy('de.x.Lane', '1');
    await b.on(p, 'laneChange', (v) => seen.push('lane ' + v.event));

    // going to sleep: nothing is done to the child; its events still arrive (the daemon ignores them while asleep)
    seen.length = 0;
    await wait(60);
    check('child keeps its subscriptions into the sleep', seen.length >= 2, seen);

    // the child dies during the sleep
    const pidSleep = b._childPid();
    seen.length = 0;
    process.kill(pidSleep);
    await wait(30);
    let down = null;
    try { await b.call(p, 'duringSleep', {}, 500); down = 'answered'; } catch (e) { down = e.message; }
    check('a call during the outage fails with a message, nothing else', down !== 'answered' && unhandled.length === 0, { down, unhandled });
    await wait(700);
    check('child was started again during the sleep', b._childPid() && b._childPid() !== pidSleep, { before: pidSleep, now: b._childPid() });

    // the wake: the subscriptions were sent again during the sleep (their events came after the restart)
    check('after the restart the field and event subscriptions are back', seen.some((s) => s.indexOf('speed') === 0) && seen.some((s) => s.indexOf('lane') === 0), seen);
    const r = await b.call(p, 'afterWake', { k: 2 }, 1000);
    check('a call after the wake works', r.method === 'afterWake' && r.args.k === 2, r);
    check('no unhandled rejections in the bridge', unhandled.length === 0, unhandled);
    b._stop();
    await wait(50);
    console.log(fails ? fails + ' FAILED' : 'all passed');
    process.exit(fails ? 1 : 0);
})();
