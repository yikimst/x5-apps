'use strict';
// The UI app and the lane-camera-control daemon over a real unix socket, with both real modules: the app's daemon_link.js and
// the daemon's daemon.js. Stub addon, fake car signals, a fake sleep watch. Checks: connect and snapshot, heartbeat,
// a setting in and applied, state out, a daemon restart (the app reconnects and sends the snapshot again, the saved
// settings come back), and no traffic at all while the car sleeps.
const path = require('path');
const fs = require('fs');
const LC = path.join(__dirname, '..', '..', '..', 'kit', 'lane-camera-control');
const addon = path.join(LC, 'native', 'build', 'lane_native.node');
if (!fs.existsSync(addon)) { console.log('SKIP no build'); process.exit(0); }
const { createDaemon } = require(path.join(LC, 'daemon.js'));
const { createLink } = require('../daemon_link.js');

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const handlers = {};
const signals = {
  watch: async (i, n, f) => Object.assign(handlers, f),
  proxy: async () => ({}),
  on: async (p, ev, fn) => { handlers[ev] = fn; },
  call: () => Promise.resolve(),
};
let sleepHooks = null;
const watchSleep = (hooks) => { sleepHooks = hooks; return { stop() {} }; };

const snap = { speedThreshold: 40, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false };
const seen = { up: 0, down: 0, msgs: [] };
let link = null;
const ofType = (t) => seen.msgs.filter((m) => m.t === t);
const acks = (what) => ofType('ack').filter((m) => !what || m.what === what);

function startUi(sock) {
  link = createLink({
    socketPath: sock,
    retryMs: 100,
    onUp: () => { seen.up++; link.send({ t: 'snapshot', settings: snap }); },
    onDown: () => { seen.down++; },
    onMessage: (m) => seen.msgs.push(m),
  });
}
function startDaemon(sock, settingsPath) {
  return createDaemon({ socketPath: sock, addonPath: addon, signals, modelRoot: '/tmp/car', settingsPath, log: () => {}, watchSleep });
}

(async () => {
  const tag = process.pid;
  const sock = path.join('/tmp', 'lc-e2e-' + tag + '.sock');
  const settingsPath = path.join('/tmp', 'lc-e2e-' + tag + '.json');
  if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  if (fs.existsSync(sock)) fs.unlinkSync(sock);

  let d = startDaemon(sock, settingsPath);
  startUi(sock);
  await sleep(400);

  check('the app connects and the daemon takes the snapshot', seen.up >= 1 && acks('snapshot').some((a) => a.ok === true), J(seen.msgs));
  await sleep(1200);
  check('the daemon sends a heartbeat to the connected app', ofType('hb').length >= 1, J(seen.msgs.slice(0, 5)));

  const before = acks('set').length;
  link.send({ t: 'set', key: 'sampleFps', value: 5 });
  await sleep(150);
  check('a setting from the app is acked', acks('set').length === before + 1 && acks('set').slice(-1)[0].ok === true, J(acks('set')));
  check('the setting is applied and saved in the daemon', d.settings().sampleFps === 5 && JSON.parse(fs.readFileSync(settingsPath, 'utf8')).settings.sampleFps === 5, J(d.settings()));

  handlers.statusCarSpeed2([{ speedVehicleCentreOfGravity: Math.round(30 / 0.015625) }]);
  await sleep(600);
  const st = ofType('state');
  check('the daemon sends its state to the app (car speed 30)', st.some((m) => m.speed === 30), J(st.slice(-1)));

  // daemon restart: the app notices, reconnects, sends the snapshot again; the saved setting is back
  d.close();
  await sleep(300);
  check('the app notices the daemon went away', seen.down >= 1, 'no onDown');
  check('a send while the daemon is down is refused (not lost silently)', link.send({ t: 'set', key: 'sampleFps', value: 3 }) === false);
  const snapsBefore = acks('snapshot').length;
  // the daemon alone, with no app connected yet: its own settings file gives back sampleFps 5
  const alone = startDaemon(path.join('/tmp', 'lc-e2e-alone-' + tag + '.sock'), settingsPath);
  await sleep(300);
  check('the daemon starts from its saved file (sampleFps 5) before any app connects', alone.settings().sampleFps === 5, J(alone.settings()));
  alone.close();
  d = startDaemon(sock, settingsPath);
  await sleep(700);
  check('the app reconnects after the daemon restarts', seen.up >= 2, 'up=' + seen.up);
  check('the snapshot is sent again and acked', acks('snapshot').length > snapsBefore, J(acks('snapshot')));
  check('the daemon keeps its saved sampleFps 5 over the app snapshot (3)', d.settings().sampleFps === 5, J(d.settings()));
  check('the daemon sends its settings back to the app (sampleFps 5)', ofType('settings').some((m) => m.settings && m.settings.sampleFps === 5), J(ofType('settings')));

  // car sleep: no traffic to the app at all (no heartbeat, no state, no log) until wake
  const n0 = seen.msgs.length;
  sleepHooks.onSleep();
  await sleep(1500);
  check('no traffic to the app while the car sleeps', seen.msgs.length === n0, 'got ' + (seen.msgs.length - n0) + ' message(s)');
  sleepHooks.onWake();
  await sleep(1500);
  check('the heartbeat resumes after the car wakes', seen.msgs.length > n0 && ofType('hb').length > 0, J(seen.msgs.slice(-3)));

  link.close();
  d.close();
  await sleep(100);
  console.log(failed ? failed + ' FAILED' : 'ALL PASS');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL exception: ' + (e && e.stack || e)); process.exit(1); });
