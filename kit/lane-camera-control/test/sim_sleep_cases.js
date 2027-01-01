'use strict';
// Sleep and wake cases (0.1.50 review). Each case says what must hold. A case that fails here shows a problem in the
// code as it is now; the fix must make it pass. Fake addon (its stop can block, throw or be slow), fake car signals.
const path = require('path');
const fs = require('fs');
const net = require('net');
const { createDaemon } = require(path.join(__dirname, '..', 'daemon.js'));
const store = require(path.join(__dirname, '..', 'settings_store.js'));

let failed = 0, passed = 0;
function check(name, ok, detail) {
  if (ok) passed++; else failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || '')));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const blockMs = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };   // a synchronous block, like a native join

// fake addon: init throws when started already; stop clears callbacks; stop can block, or throw once
const nat = { started: false, warnFn: null, statusFn: null, calls: [], stopBlockMs: 0, stopThrowOnce: false, initThrow: false };
const native = {
  init(c) {
    if (nat.initThrow) throw new Error('init: model not found');
    if (nat.started) throw new Error('init: already started');
    nat.started = true; nat.calls.push(['init', c.modelDir, c.engine]); return true;
  },
  onWarn(f) { nat.warnFn = f; nat.calls.push(['onWarn']); },
  onStatus(f) { nat.statusFn = f; nat.calls.push(['onStatus']); },
  onLog(f) { nat.logFn = f; },
  setOptions(o) { if (nat.started) nat.calls.push(['setOptions', o.sampleFps]); },
  setCheck(r, s) { if (nat.started) nat.calls.push(['setCheck', r, s]); },
  setSpeed(k) { if (nat.started) nat.calls.push(['setSpeed', k]); },
  setModel(d, e) { nat.calls.push(['setModel', d, e]); return nat.started; },
  stop() {
    nat.calls.push(['stop']);
    if (nat.stopBlockMs) blockMs(nat.stopBlockMs);
    nat.started = false; nat.warnFn = null; nat.statusFn = null;
    if (nat.stopThrowOnce) { nat.stopThrowOnce = false; throw new Error('stop: receiver busy'); }
  },
};
function resetNative() { nat.started = false; nat.warnFn = null; nat.statusFn = null; nat.calls = []; nat.stopBlockMs = 0; nat.stopThrowOnce = false; nat.initThrow = false; }

const handlers = {};
let watchCount = 0;
const signals = {
  watch: async (i, n, f) => { watchCount++; Object.assign(handlers, f); },
  proxy: async () => ({}),
  on: async (p, ev, fn) => { handlers[ev] = fn; },
  call: () => Promise.resolve(),
};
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
const hbs = (c) => c.got.filter((m) => m.t === 'hb').length;
const acks = (c) => c.got.filter((m) => m.t === 'ack');

const SNAP = { speedThreshold: 40, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false };

// a fresh daemon with a saved settings file; the car logic starts from the file
function startDaemon(tag, saved) {
  const sock = path.join('/tmp', 'lc-sc-' + process.pid + '-' + tag + '.sock');
  const settingsPath = path.join('/tmp', 'lc-sc-' + process.pid + '-' + tag + '.json');
  if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  if (saved) store.save(settingsPath, Object.assign({}, SNAP, saved));
  const d = createDaemon({ socketPath: sock, native, signals, modelRoot: '/tmp/car', settingsPath, log: () => {}, watchSleep });
  return { d, sock, settingsPath };
}
const initCalls = () => nat.calls.filter((c) => c[0] === 'init');

(async () => {
  // C1: sleep, then wake with the saved OpenVINO int8 setting: the core starts on the saved model folder and engine
  resetNative();
  let s = startDaemon('c1', { detectRuntime: 'ov-int8', sampleFps: 3 });
  await sleep(150);
  check('C1 start from the saved file starts the core', nat.started === true, J(nat.calls));
  sleepH.onSleep();
  check('C1 sleep stops the core', nat.started === false);
  sleepH.onWake();
  await sleep(100);
  const i1 = initCalls().slice(-1)[0];
  check('C1 wake restarts the core with the saved OpenVINO folder and engine',
    nat.started === true && i1 && i1[1] === '/tmp/car/models/yolo11n_320x160_int8roi160_ov' && i1[2] === 'openvino', J(initCalls()));
  s.d.close();

  // C2: the saved setting is ncnn int8: wake starts with the ncnn folder, not the OpenVINO one
  resetNative();
  s = startDaemon('c2', { detectRuntime: 'ncnn-int8', sampleFps: 3 });
  await sleep(150);
  sleepH.onSleep(); sleepH.onWake();
  await sleep(100);
  const i2 = initCalls().slice(-1)[0];
  check('C2 wake keeps the saved ncnn runtime (folder and engine)',
    i2 && i2[1] === '/tmp/car/models/yolo11n_320x160_int8roi160_ncnn' && i2[2] === 'ncnn', J(initCalls()));
  s.d.close();

  // C3: the saved sampling rate (2 fps) is set again after the wake
  resetNative();
  s = startDaemon('c3', { detectRuntime: 'ov-int8', sampleFps: 2 });
  await sleep(150);
  sleepH.onSleep(); sleepH.onWake();
  await sleep(100);
  check('C3 wake sets the saved 2 fps again', nat.calls.some((c) => c[0] === 'setOptions' && c[1] === 2), J(nat.calls.slice(-4)));
  s.d.close();

  // C4: five sleep and wake cycles: one init per wake, no "already started", no second subscription
  resetNative();
  s = startDaemon('c4', { detectRuntime: 'ov-int8' });
  await sleep(150);
  const w0 = watchCount;
  let threw4 = '';
  for (let k = 0; k < 5; k++) {
    try { sleepH.onSleep(); sleepH.onWake(); } catch (e) { threw4 = e.message; }
    await sleep(30);
  }
  check('C4 five sleep and wake cycles do not throw', threw4 === '', threw4);
  check('C4 five cycles leave the core running once', nat.started === true && initCalls().length === 6, 'inits ' + initCalls().length);
  check('C4 five cycles subscribe the car signals once per wake (speed and lights: +2 each)', watchCount === w0 + 10, watchCount + ' vs ' + w0);
  s.d.close();

  // C5: a wake without a sleep does nothing; a sleep twice in a row stops once
  resetNative();
  s = startDaemon('c5', { detectRuntime: 'ov-int8' });
  await sleep(150);
  sleepH.onWake();
  check('C5 a wake without a sleep does nothing', nat.started === true && initCalls().length === 1, J(nat.calls));
  const s5 = nat.calls.length;   // the count from here: the start's own stop (a module-level flag) is not counted
  sleepH.onSleep(); sleepH.onSleep();
  check('C5 a second sleep does not stop again', nat.calls.slice(s5).filter((c) => c[0] === 'stop').length === 1, J(nat.calls.slice(s5)));
  sleepH.onWake();
  await sleep(100);
  check('C5 wake after the double sleep starts once', nat.started === true, J(nat.calls));
  s.d.close();

  // C6: heartbeats stop during the sleep and come back after the wake
  resetNative();
  s = startDaemon('c6', { detectRuntime: 'ov-int8' });
  const ui6 = client(s.sock);
  await ui6.ready;
  await sleep(1300);
  check('C6 the UI gets heartbeats while awake', hbs(ui6) > 0);
  sleepH.onSleep();
  const h0 = hbs(ui6);
  await sleep(2200);
  check('C6 no heartbeat during the sleep', hbs(ui6) === h0, 'heartbeats ' + (hbs(ui6) - h0));
  sleepH.onWake();
  await sleep(1300);
  check('C6 heartbeats come again after the wake', hbs(ui6) > h0);
  ui6.sock.destroy();
  s.d.close();

  // C7 (a slow native stop must not hold the daemon's thread) is a native case: see sim_native_stop.js (N3).

  // C8: a native stop that throws during the sleep must not end the daemon (the sleep callback must survive it)
  resetNative();
  s = startDaemon('c8', { detectRuntime: 'ov-int8' });
  await sleep(150);
  nat.stopThrowOnce = true;
  let threw8 = '';
  try { sleepH.onSleep(); } catch (e) { threw8 = e.message; }
  check('C8 a stop that throws during the sleep does not reach the caller', threw8 === '', threw8);
  sleepH.onWake();
  await sleep(100);
  check('C8 wake after a failed stop starts the core again', nat.started === true, J(nat.calls.slice(-3)));
  s.d.close();

  // C9: a wake whose init fails (model gone) must not stop the car logic; the daemon stays up and the UI gets state
  resetNative();
  s = startDaemon('c9', { detectRuntime: 'ov-int8' });
  const ui9 = client(s.sock);
  await ui9.ready;
  await sleep(150);
  sleepH.onSleep();
  nat.initThrow = true;
  let threw9 = '';
  try { sleepH.onWake(); } catch (e) { threw9 = e.message; }
  await sleep(100);
  check('C9 a failed init on wake does not throw into the daemon', threw9 === '', threw9);
  check('C9 the daemon still answers the UI after a failed wake init', ui9.got.some((m) => m.t === 'state'));
  nat.initThrow = false;
  s.d.close();

  // C10: the settings changed during the sleep are kept and used after the wake (the file is the truth)
  resetNative();
  s = startDaemon('c10', { detectRuntime: 'ov-int8', speedThreshold: 40 });
  const ui10 = client(s.sock);
  await ui10.ready;
  await sleep(150);
  sleepH.onSleep();
  ui10.send({ t: 'set', key: 'speedThreshold', value: 30 });
  await sleep(200);
  sleepH.onWake();
  await sleep(200);
  check('C10 a change made during the sleep is saved and used after the wake',
    store.load(s.settingsPath).speedThreshold === 30 && acks(ui10).some((a) => a.what === 'set'), J(acks(ui10)));
  ui10.sock.destroy();
  s.d.close();

  // C11: a native stop that throws while the daemon closes: the UI socket still closes (0.1.52)
  resetNative();
  s = startDaemon('c11', { detectRuntime: 'ov-int8' });
  const ui11 = client(s.sock);
  await ui11.ready;
  await sleep(150);
  nat.stopThrowOnce = true;
  let ended11 = false;
  ui11.sock.on('close', () => { ended11 = true; });
  let threw11 = '';
  try { s.d.close(); } catch (e) { threw11 = e.message; }
  await sleep(300);
  check('C11 close does not throw when the native stop throws', threw11 === '', threw11);
  check('C11 the UI socket still closes after a failed native stop', ended11, 'socket open');

  console.log(failed === 0 ? 'ALL PASS (' + passed + ')' : failed + ' FAILED, ' + passed + ' passed');
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.log('FAIL exception: ' + (e && e.stack || e)); process.exit(1); });
