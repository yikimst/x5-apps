'use strict';
// The daemon's settings file: saved on each UI change, read at start, changed settings applied one by one.
const path = require('path');
const fs = require('fs');
const net = require('net');
const addonPath = path.join(__dirname, '..', 'native', 'build', 'lane_native.node');
if (!fs.existsSync(addonPath)) { console.log('SKIP no build'); process.exit(0); }
const { createDaemon } = require(path.join(__dirname, '..', 'daemon.js'));

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const addon = require(addonPath);
const calls = [];
const spy = {
  init: (c) => addon.init(c), setCheck: (r, s) => addon.setCheck(r, s), setSpeed: (k) => addon.setSpeed(k),
  setModel: (d, e) => { calls.push(['setModel', d]); return addon.setModel(d, e); },
  setOptions: (o) => { calls.push(['setOptions', o.sampleFps]); return addon.setOptions(o); },
  onWarn: (f) => addon.onWarn(f), onStatus: (f) => addon.onStatus(f), stop: () => addon.stop(),
};
const gong = [];
const H = {};
const signals = {
  watch: async (i, n, f) => Object.assign(H, f), proxy: async () => ({}),
  on: async (p, ev, fn) => { H[ev] = fn; }, call: (p, m) => { gong.push(m); return Promise.resolve(); },
};

function client(sockPath) {
  const got = [];
  const sock = net.connect(sockPath);
  let buf = '';
  sock.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  return { got, sock, ready: new Promise((r) => sock.on('connect', r)), send: (m) => sock.write(J(m) + '\n') };
}
const acks = (c) => c.got.filter((m) => m.t === 'ack');
const SNAP = { speedThreshold: 40, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false };

(async () => {
  const tag = process.pid;
  const sock = path.join('/tmp', 'lc-st-' + tag + '.sock');
  const file = path.join('/tmp', 'lc-settings-' + tag + '.json');
  if (fs.existsSync(file)) fs.unlinkSync(file);

  // 1. no file: the daemon waits; the UI snapshot is saved to the file and the logic starts
  let d = createDaemon({ socketPath: sock, native: spy, signals, modelRoot: '/car', settingsPath: file, log: () => {} });
  check('no file: the car logic does not start by itself', d.ctl() === null);
  let ui = client(sock); await ui.ready; await sleep(30);
  ui.send({ t: 'snapshot', settings: Object.assign({}, SNAP, { speedThreshold: 40 }) });
  await sleep(300);
  check('the snapshot is acked', acks(ui).some((a) => a.what === 'snapshot' && a.ok), J(acks(ui)));
  check('the file is written with the normalized settings', fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).settings.speedThreshold === 40);
  check('the car logic starts after the snapshot', d.ctl() !== null);
  ui.sock.destroy(); d.close(); await sleep(50);

  // 2. restart: the file is read and the logic starts without a UI snapshot
  calls.length = 0;
  d = createDaemon({ socketPath: sock, native: spy, signals, modelRoot: '/car', settingsPath: file, log: () => {} });
  await sleep(300);
  check('restart: the logic starts from the file', d.ctl() !== null && d.settings().speedThreshold === 40);
  check('restart: the start sets the options and the runtime from the file (no change applied)', calls.some((c) => c[0] === 'setOptions') && !calls.some((c) => c[0] === 'setModel' && c[1].indexOf('int8roi160_ov') < 0), J(calls));
  ui = client(sock); await ui.ready; await sleep(30);
  // speed 30 under the saved 40: no gong
  H.statusCarSpeed2([{ speedVehicleCentreOfGravity: Math.round(30 / 0.015625) }]);
  H.IndicatorSteeringColumn([{ operationColumnStalks: 8 }]);
  H.LanesDetection([{ laneLeft: [{ lane_existence_probability: 0.9, laneType: 1 }], laneRight: [{ lane_existence_probability: 0.9, laneType: 1 }] }]);
  await sleep(2300);
  check('the saved threshold 40 is in effect after restart: no gong', gong.length === 0, J(gong));

  // 3. the UI changes the threshold to 30 (a set): saved, and the change applies at once
  calls.length = 0;
  ui.send({ t: 'set', key: 'speedThreshold', value: 30 });
  await sleep(2600);
  check('the new setting is saved (threshold 30 in the file)', JSON.parse(fs.readFileSync(file, 'utf8')).settings.speedThreshold === 30);
  check('the threshold change applies: the gong comes', gong.indexOf('requestGong') >= 0, J(gong));

  // 4. the same value again: nothing is applied again (no model load, no option call)
  calls.length = 0;
  ui.send({ t: 'set', key: 'speedThreshold', value: 30 });
  await sleep(100);
  check('an unchanged value applies nothing', calls.length === 0, J(calls));

  // 5. one change of one setting: only that one applies
  calls.length = 0;
  ui.send({ t: 'set', key: 'sampleFps', value: 5 });
  await sleep(100);
  check('sampleFps 5 alone: only the options call', calls.length === 1 && calls[0][0] === 'setOptions' && calls[0][1] === 5, J(calls));

  // 6. a one-shot is applied, and saved back as false
  calls.length = 0;
  ui.send({ t: 'set', key: 'clearModel', value: true });
  await sleep(100);
  check('clearModel applies the default model', calls.some((c) => c[0] === 'setModel' && c[1].indexOf('int8roi160_ov') >= 0), J(calls));
  check('the file keeps clearModel false after the one-shot', JSON.parse(fs.readFileSync(file, 'utf8')).settings.clearModel === false);

  // 7. a single change from the UI is saved too
  ui.send({ t: 'set', key: 'warnSound', value: false });
  await sleep(50);
  check('a single set is saved to the file', JSON.parse(fs.readFileSync(file, 'utf8')).settings.warnSound === false);

  ui.sock.destroy(); d.close(); await sleep(50);

  // 8. a broken file: the daemon does not start from it and waits for the UI
  fs.writeFileSync(file, '{ broken');
  d = createDaemon({ socketPath: sock, native: spy, signals, modelRoot: '/car', settingsPath: file, log: () => {} });
  await sleep(100);
  check('a broken file: the car logic does not start', d.ctl() === null);
  d.close();

  for (const f of [file, file + '.tmp']) if (fs.existsSync(f)) fs.unlinkSync(f);
  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + e.stack); process.exit(1); });
