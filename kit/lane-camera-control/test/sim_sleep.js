'use strict';
// PrepareForSleep through the daemon: true releases the core and the car side; false starts them again with the saved
// settings. Fake addon (it clears its callbacks on stop, as the real one does) and fake car signals.
const path = require('path');
const fs = require('fs');
const net = require('net');
const { createDaemon } = require(path.join(__dirname, '..', 'daemon.js'));
const store = require(path.join(__dirname, '..', 'settings_store.js'));

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

// the fake addon: init throws when already started, stop clears the callbacks and ignores later calls
const nat = { started: false, warnFn: null, statusFn: null, calls: [] };
const native = {
  init(c) { if (nat.started) throw new Error('init: already started'); nat.started = true; nat.calls.push(['init', c.modelDir, !!c.camera]); return true; },
  onWarn(f) { nat.warnFn = f; nat.calls.push(['onWarn']); },
  onStatus(f) { nat.statusFn = f; nat.calls.push(['onStatus']); },
  setOptions(o) { if (nat.started) nat.calls.push(['setOptions', o.sampleFps]); },
  setCheck(r, s) { if (nat.started) nat.calls.push(['setCheck', r, s]); },
  setSpeed(k) { if (nat.started) nat.calls.push(['setSpeed', k]); },
  setModel(d) { nat.calls.push(['setModel', d]); return nat.started; },
  stop() { nat.started = false; nat.warnFn = null; nat.statusFn = null; nat.calls.push(['stop']); },
};

// the fake car signals: the handlers are kept, and a watch counter shows any second subscription
const handlers = {};
let watchCount = 0;
const gong = [];
const signals = {
  watch: async (i, n, f) => { watchCount++; Object.assign(handlers, f); },
  proxy: async () => ({}),
  on: async (p, ev, fn) => { handlers[ev] = fn; },
  call: (p, m) => { gong.push(m); return Promise.resolve(); },
};

// the sleep watcher: the test calls its handlers
let sleepH = null;
const watchSleep = (h) => { sleepH = h; return { stop() {} }; };

function client(sockPath) {
  const got = [];
  const sock = net.connect(sockPath);
  let buf = '';
  sock.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
  });
  const ready = new Promise((r) => sock.on('connect', r));
  return { got, sock, ready, send: (m) => sock.write(J(m) + '\n') };
}
const acks = (c) => c.got.filter((m) => m.t === 'ack');
const states = (c) => c.got.filter((m) => m.t === 'state');

(async () => {
  const tag = process.pid;
  const sock = path.join('/tmp', 'lc-sleep-' + tag + '.sock');
  const settingsPath = path.join('/tmp', 'lc-sleep-' + tag + '.json');
  if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);

  // 1. a sleep before any settings: nothing to release, no crash
  const early = createDaemon({ socketPath: sock + '.early', native, signals, modelRoot: '/tmp/car', settingsPath: settingsPath + '.early', log: () => {}, watchSleep });
  let threw = '';
  try { sleepH.onSleep(); sleepH.onWake(); } catch (e) { threw = e.message; }
  check('sleep and wake before the settings do not throw', threw === '', threw);
  early.close();

  const d = createDaemon({ socketPath: sock, native, signals, modelRoot: '/tmp/car', settingsPath, log: () => {}, watchSleep });
  const ui = client(sock);
  await ui.ready;
  await sleep(50);
  const snap = { speedThreshold: 40, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false };
  ui.send({ t: 'snapshot', settings: snap });
  await sleep(200);
  check('the core starts after the snapshot', nat.started === true, J(nat.calls));
  const w0 = watchCount;

  // 2. sleep: the core is stopped, the car handlers do nothing, no heartbeat
  await sleep(1200);
  check('the UI gets heartbeats while awake', ui.got.filter((m) => m.t === 'hb').length > 0);
  const hbBefore = ui.got.filter((m) => m.t === 'hb').length;
  sleepH.onSleep();
  await sleep(2200);
  check('no heartbeat during the sleep (no timer runs)', ui.got.filter((m) => m.t === 'hb').length === hbBefore, 'heartbeats ' + (ui.got.filter((m) => m.t === 'hb').length - hbBefore));
  check('sleep stops the core (stop called, not started)', nat.started === false && nat.calls[nat.calls.length - 1][0] === 'stop', J(nat.calls.slice(-2)));
  const n0 = nat.calls.length;
  handlers.statusCarSpeed2([{ speedVehicleCentreOfGravity: Math.round(30 / 0.015625) }]);
  handlers.IndicatorSteeringColumn([{ operationColumnStalks: 8 }]);
  handlers.LanesDetection([{ laneLeft: [{ lane_existence_probability: 0.9, laneType: 1 }], laneRight: [{ lane_existence_probability: 0.9, laneType: 1 }] }]);
  await sleep(100);
  check('car signals during the sleep reach no native call', nat.calls.length === n0, J(nat.calls.slice(n0)));

  // 3. a setting changed during the sleep is saved, not applied yet
  const gotBefore = ui.got.length;
  ui.send({ t: 'set', key: 'speedThreshold', value: 30 });
  ui.send({ t: 'set', key: 'sampleFps', value: 2 });
  await sleep(300);
  check('during the sleep the UI gets no line from the daemon', ui.got.length === gotBefore, J(ui.got.slice(gotBefore)));
  check('during the sleep the daemon does not read the UI line (no ack, no save)', acks(ui).filter((a) => a.what === 'set').length === 0 && store.load(settingsPath).speedThreshold === 40, J(acks(ui)));
  check('and nothing is applied to the native part during the sleep', nat.calls.length === n0, J(nat.calls.slice(n0)));

  // 4. wake: the core starts again with the saved settings, the callbacks are set again, no second subscription
  sleepH.onWake();
  await sleep(200);
  check('after the wake the UI line is read: ack and saved', acks(ui).filter((a) => a.what === 'set').length === 2 && store.load(settingsPath).speedThreshold === 30, J(acks(ui)));
  check('wake starts the core again (init with the model dir and the camera config)', nat.started === true && nat.calls.some((c) => c[0] === 'init' && c[1] === '/tmp/car/models/yolo11n_320x160_int8roi160_ov' && c[2] === true), J(nat.calls.slice(n0)));
  check('wake sets the warning and status callbacks again', nat.warnFn !== null && nat.statusFn !== null);
  check('wake sets the saved options (sampling 2 fps)', nat.calls.some((c) => c[0] === 'setOptions' && c[1] === 2), J(nat.calls.slice(n0)));
  check('wake subscribes the car signals again (speed and lights; the power mode is kept)', watchCount === w0 + 2, watchCount + ' vs ' + w0);
  await sleep(50);
  const st = states(ui);
  check('the UI gets a state after the wake', st.length > 0, J(st.slice(-1)));

  // 4b. the heartbeat comes back after the wake
  await sleep(1200);
  check('heartbeats come again after the wake', ui.got.filter((m) => m.t === 'hb').length > hbBefore);

  // 5. after the wake the car handlers are used again
  const n1 = nat.calls.length;
  handlers.statusCarSpeed2([{ speedVehicleCentreOfGravity: Math.round(31 / 0.015625) }]);
  await sleep(700);   // the speed gap (500 ms) may defer the send
  check('after the wake a speed reaches the native part', nat.calls.slice(n1).some((c) => c[0] === 'setSpeed'), J(nat.calls.slice(n1)));

  // 6. a second sleep and wake (no duplicate init or subscription)
  sleepH.onSleep(); sleepH.onWake();
  await sleep(200);
  check('a second sleep and wake start the core once more, with the car signals subscribed again', nat.started === true && watchCount === w0 + 4, watchCount + ' vs ' + w0);
  sleepH.onWake();
  check('a wake without a sleep does nothing', nat.started === true);

  d.close();
  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.log('FAIL exception: ' + (e && e.stack || e)); process.exit(1); });
