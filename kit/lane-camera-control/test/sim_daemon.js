'use strict';
// The daemon with the UI app over the socket: settings in, state and log out. Stub addon, fake car signals.
const path = require('path');
const fs = require('fs');
const net = require('net');
const addon = path.join(__dirname, '..', 'native', 'build', 'lane_native.node');
if (!fs.existsSync(addon)) { console.log('SKIP no build'); process.exit(0); }
const { createDaemon } = require(path.join(__dirname, '..', 'daemon.js'));

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const gong = [];
const handlers = {};
const signals = {
  watch: async (i, n, f) => Object.assign(handlers, f),
  proxy: async () => ({}),
  on: async (p, ev, fn) => { handlers[ev] = fn; },
  call: (p, m) => { gong.push(m); return Promise.resolve(); },
};

// the UI app's side: a client that keeps every line it gets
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
const logs = (c) => c.got.filter((m) => m.t === 'log');

(async () => {
  const sock = path.join('/tmp', 'lc-sim-' + process.pid + '.sock');
  const settingsPath = path.join('/tmp', 'lc-sd-' + process.pid + '.json');
  if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  const d = createDaemon({ socketPath: sock, addonPath: addon, signals, modelRoot: '/tmp/car', settingsPath, log: () => {} });
  const ui = client(sock);
  await ui.ready;
  await sleep(50);

  ui.send({ t: 'set', key: 'speedThreshold', value: 30 });
  await sleep(50);
  check('a change before the snapshot is refused (the daemon has no settings yet)', acks(ui).length === 1 && acks(ui)[0].ok === false, J(acks(ui)));

  const snap = { speedThreshold: 40, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false };
  ui.send({ t: 'snapshot', settings: snap });
  await sleep(300);
  check('the snapshot is taken', acks(ui).some((a) => a.what === 'snapshot' && a.ok === true), J(acks(ui)));
  check('the daemon starts after the snapshot (the core and the logic)', d.ctl() !== null, 'not started');

  handlers.statusCarSpeed2([{ speedVehicleCentreOfGravity: Math.round(30 / 0.015625) }]);
  handlers.IndicatorSteeringColumn([{ operationColumnStalks: 8 }]);
  handlers.LanesDetection([{ laneLeft: [{ lane_existence_probability: 0.9, laneType: 1 }], laneRight: [{ lane_existence_probability: 0.9, laneType: 1 }] }]);
  await sleep(300);
  const s1 = states(ui).slice(-1)[0];
  check('state shows speed 30 and receive off (threshold 40)', s1 && s1.speed === 30 && s1.receive === false && s1.side === 'none', J(s1));
  await sleep(2400);
  check('no gong at threshold 40', gong.length === 0, J(gong));

  ui.send({ t: 'set', key: 'speedThreshold', value: 30 });
  await sleep(2600);
  check('change to 30: ack ok', acks(ui).some((a) => a.what === 'set' && a.key === 'speedThreshold' && a.ok === true), J(acks(ui)));
  const s2 = states(ui).slice(-1)[0];
  check('state shows receive on and side left', s2 && s2.receive === true && s2.side === 'left', J(s2));
  check('the gong comes (requestGong) at once', gong.indexOf('requestGong') >= 0, J(gong));
  check('the log reaches the UI app (receive change line)', logs(ui).some((l) => l.text.indexOf('check: receive on') >= 0), J(logs(ui).slice(0, 2)));

  ui.send({ t: 'set', key: 'nope', value: 1 });
  await sleep(50);
  check('an unknown key is refused', acks(ui).slice(-1)[0].ok === false, J(acks(ui).slice(-1)));

  const same = states(ui).every((s, i, a) => i === 0 || J(s) !== J(a[i - 1]));
  check('state is sent only when it changes (no two equal in a row)', same, J(states(ui).map((s) => s.speed + '/' + s.side)));

  const late = client(sock);
  await late.ready;
  await sleep(100);
  check('a UI app that connects later gets the current state first', late.got.length > 0 && late.got[0].t === 'state', J(late.got[0]));

  ui.sock.destroy();
  late.sock.destroy();
  d.close();
  if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + e.stack); process.exit(1); });
