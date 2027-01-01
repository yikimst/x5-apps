'use strict';
// 0.1.63: the car signals are released at a sleep and subscribed again at a wake; the power mode is kept.
const path = require('path');
const { LaneControl } = require(path.join(__dirname, '..', 'lane_camera_control.js'));
const { createBridge } = require(path.join(__dirname, '..', 'signals_bridge.js'));
const fakeLib = path.join(__dirname, 'fake_signals_lib.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL ' + m); } };

// A: LaneControl over a recording stand-in for the bridge
function recorder() {
  const log = [];
  let n = 0;
  const cbs = {};
  const rel = [];
  return {
    log, cbs, rel,
    watch(iface, inst, fields) { const h = { kind: 'watch', id: ++n, iface, cids: [], fields }; log.push(h); return Promise.resolve(h); },
    proxy(iface) { const h = { kind: 'proxy', id: ++n, pid: n, iface }; log.push(h); return Promise.resolve(h); },
    on(p, name, fn) { const h = { kind: 'on', cid: ++n, pid: p.pid, name, fn }; log.push(h); return Promise.resolve(h); },
    call() { return Promise.resolve({}); },
    release(h) { rel.push(h); h.released = true; return Promise.resolve(true); },
  };
}
(async () => {
  const sig = recorder();
  const lc = new LaneControl({ signals: sig, native: { setCheck() {}, setSpeed() {} }, config: { gong: { location: 0, identifier: 0, handle: 1 } }, warnSound: true });
  await lc.start();
  ok(lc.subs && lc.subs.length > 5, 'start subscribes the car signals');
  const made = sig.log.length;
  lc.deactivate();
  lc.releaseCar();
  await new Promise((r) => setTimeout(r, 5));
  ok(sig.rel.length === made - 1, 'sleep releases every car handle but the power mode (' + sig.rel.length + ' of ' + (made - 1) + ')');
  ok(!sig.rel.some((h) => h.kind === 'watch' && h.iface.endsWith('Lifecycle')), 'power mode is not released');
  ok(lc.subs === null && lc.gongP === null, 'no subscriptions kept while asleep');
  // the on-handles are released before their proxies
  const firstProxy = sig.rel.findIndex((h) => h.kind === 'proxy');
  const lastOn = sig.rel.map((h) => h.kind).lastIndexOf('on');
  ok(lastOn < firstProxy, 'on-callbacks stop before the proxies are shut down');
  // the gong while asleep is refused, not sent
  const r = lc.gong({ method: 'requestGong', duration: 1, type: 'CWA' });
  ok(lc.gongStats.lastResult === 'REFUSED', 'gong refused with no proxy');
  await r;
  // wake: subscribed again, and a new set is kept
  await lc.subscribeCar();
  ok(lc.subs && lc.subs.length > 5 && lc.gongP, 'wake subscribes again');
  // a sleep during a subscribe releases what it made
  const sig2 = recorder();
  const lc2 = new LaneControl({ signals: sig2, native: { setCheck() {}, setSpeed() {} }, config: { gong: { location: 0, identifier: 0, handle: 1 } }, warnSound: true });
  const p = lc2.subscribeCar();
  lc2.releaseCar();
  await p;
  await new Promise((r2) => setTimeout(r2, 5));
  ok(lc2.subs === null, 'a sleep during the subscribe leaves nothing subscribed');
  ok(sig2.rel.length === sig2.log.length, 'a sleep during the subscribe releases what it made (' + sig2.rel.length + ' of ' + sig2.log.length + ')');
  // a release that fails is kept and tried again
  const sig3 = recorder();
  let fails = 1;
  sig3.release = (h) => { sig3.rel.push(h); if (fails-- > 0) return Promise.resolve(false); h.released = true; return Promise.resolve(true); };
  const lc3 = new LaneControl({ signals: sig3, native: { setCheck() {}, setSpeed() {} }, config: { gong: { location: 0, identifier: 0, handle: 1 } }, warnSound: true });
  await lc3.start();
  lc3.releaseCar();
  await new Promise((r3) => setTimeout(r3, 5));
  ok(lc3.unreleased.length === 1, 'a failed release is kept');
  await lc3.subscribeCar();
  ok(lc3.unreleased.length === 0, 'a failed release is tried again at the next subscribe');

  // B: the real bridge and child, over the fake library
  const logs = [];
  const b = createBridge({ libPath: fakeLib, node: process.execPath, log: (m) => logs.push(m), waitMs: 3000 });
  await new Promise((r) => setTimeout(r, 400));
  const wh = await b.watch('x', '1', { a: () => {} });
  ok(wh.kind === 'watch' && wh.id !== undefined, 'watch gives a handle with a sid');
  const ph = await b.proxy('x', '1');
  ok(ph.kind === 'proxy' && ph.pid !== undefined, 'proxy gives a handle');
  const oh = await b.on(ph, 'ev', () => {});
  ok(oh.kind === 'on', 'on gives a handle');
  ok((await b.release(oh)) === true, 'release of an on-handle');
  ok((await b.release(wh)) === true, 'release of a watch (child shuts it down)');
  ok((await b.release(ph)) === true, 'release of a proxy (child shuts it down)');
  ok((await b.release(ph)) === true, 'a second release is a no-op');
  b._stop();
  setTimeout(() => {
    console.log('sim_car_release: ' + pass + ' passed, ' + fail + ' failed');
    if (fail) process.exit(1);
  }, 200);
})();
