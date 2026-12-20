'use strict';
// the bridge with a child on this node (the car's /usr/bin/node is only a setting here): round trips, events,
// and a child that dies and comes back with its subscriptions sent again
const path = require('path');
const { createBridge } = require('../signals_bridge.js');
let fails = 0;
function check(name, ok, info) { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(info))); if (!ok) fails++; }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
    const seen = [];
    const b = createBridge({ node: process.execPath, libPath: path.join(__dirname, 'fake_signals_lib.js'), restartMs: 200, log: (t) => seen.push(String(t)) });
    // subscriptions made before the child is up wait for it (the daemon starts like this)
    const early = await Promise.all([b.watch('de.x.Early', '1', { f: () => {} }), b.proxy('de.x.Early', '1')]);
    check('subscriptions made before the child is up are answered', early[0].error === null && typeof early[1].pid === 'number', early);
    await wait(300);
    const w = await b.watch('de.x.Vehicle', '1', { speed: (v) => seen.push('speed ' + JSON.stringify(v)) });
    check('watch answers with no error', w.error === null, w);
    const p = await b.proxy('de.x.Lane', '1');
    check('proxy returns a handle', typeof p.pid === 'number', p);
    await b.on(p, 'laneChange', (v) => seen.push('lane ' + JSON.stringify(v)));
    const r = await b.call(p, 'getThing', { a: 1 }, 1000);
    check('call round trip', r.method === 'getThing' && r.args.a === 1, r);
    await wait(60);
    check('field event reached the callback', seen.some((s) => s.indexOf('speed {"field":"speed"}') === 0), seen);
    check('event reached the callback', seen.some((s) => s === 'lane {"event":"laneChange"}'), seen);

    const pid1 = b._childPid();
    seen.length = 0;
    process.kill(pid1);
    await wait(800);
    const pid2 = b._childPid();
    check('child was started again', pid2 && pid2 !== pid1, { pid1, pid2 });
    check('subscriptions sent again after the restart', seen.some((s) => s.indexOf('speed') === 0) && seen.some((s) => s.indexOf('lane') === 0), seen);
    const r2 = await b.call(p, 'again', {}, 1000);
    check('call works after the restart', r2.method === 'again', r2);
    b._stop();
    await wait(50);
    console.log(fails ? fails + ' FAILED' : 'all passed');
    process.exit(fails ? 1 : 0);
})();
