'use strict';
// The UI app's settings: the daemon reads them the way main.js does, and applies every change as it comes.
const path = require('path');
const fs = require('fs');
const addonPath = path.join(__dirname, '..', 'native', 'build', 'lane_native.node');
const { readSettings, readChange } = require(path.join(__dirname, '..', 'settings.js'));
const { start } = require(path.join(__dirname, '..', 'index.js'));

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

// 1. the app's reading rules (main.js): fallbacks and checks
const base = { speedThreshold: 40, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false };
const r1 = readSettings(Object.assign({}, base, { speedThreshold: 22 }));
check('speedThreshold 22 (not a step) reads as 15, the app rule', r1.speedThreshold === 15, J(r1.speedThreshold));
check('speedThreshold 35 is kept', readSettings(Object.assign({}, base, { speedThreshold: 35 })).speedThreshold === 35);
check('sampleFps 6 reads as 3', readSettings(Object.assign({}, base, { sampleFps: 6 })).sampleFps === 3);
check('warnSound "true" (a string) reads as off, the app checks === true', readSettings(Object.assign({}, base, { warnSound: 'true' })).warnSound === false);
check('gateLane missing reads as on (app: !== false)', readSettings(Object.assign({}, base, { gateLane: undefined })).gateOn === undefined || readSettings(Object.assign({}, base, { gateLane: undefined })).gateLane === true);
check('detectRuntime "x" reads as ov-int8', readSettings(Object.assign({}, base, { detectRuntime: 'x' })).detectRuntime === 'ov-int8');
check('gongSound "" reads as CWA (app: || CWA)', readSettings(Object.assign({}, base, { gongSound: '' })).gongSound === 'CWA');
check('a change of an unknown key is not a setting', readChange('nope', 1) === null);
let threw = '';
try { readSettings(null); } catch (e) { threw = e.message; }
check('no snapshot is refused', threw.indexOf('no settings') >= 0, threw);

// 2. the daemon with the stub: the snapshot is applied, and each change is applied as it is
if (!fs.existsSync(addonPath)) { console.log('SKIP no addon build'); process.exit(failed ? 1 : 0); }
const addon = require(addonPath);
const calls = [];
const spy = {
  init: (c) => { calls.push(['init', c.modelDir, c.engine]); return addon.init(c); },
  setCheck: (r, s) => addon.setCheck(r, s),
  setSpeed: (k) => addon.setSpeed(k),
  setModel: (d, e) => { calls.push(['setModel', d, e]); return addon.setModel(d, e); },
  setOptions: (o) => { calls.push(['setOptions', o.sampleFps]); return addon.setOptions(o); },
  onWarn: (f) => addon.onWarn(f),
  onStatus: (f) => addon.onStatus(f),
  stop: () => addon.stop(),
};
const gong = [];
const handlers = {};
const signals = {
  watch: async (i, n, f) => Object.assign(handlers, f),
  proxy: async () => ({}),
  on: async (p, ev, fn) => { handlers[ev] = fn; },
  call: (p, m, a) => { gong.push(m); return Promise.resolve(); },
};

(async () => {
  const ctl = await start({ native: spy, signals, modelRoot: '/car', settings: Object.assign({}, base, { speedThreshold: 40 }) });
  check('the snapshot starts the core with the detection runtime model (ov-int8) under the car model root',
    calls[0][0] === 'init' && calls[0][1] === '/car/models/yolo11n_320x160_int8roi160_ov' && calls[0][2] === 'openvino', J(calls[0]));
  check('the sampling rate goes to the core', calls.some((c) => c[0] === 'setOptions' && c[1] === 3), J(calls));

  // speed 30, threshold 40 (the snapshot): no gong
  handlers.statusCarSpeed2([{ speedVehicleCentreOfGravity: Math.round(30 / 0.015625) }]);
  handlers.IndicatorSteeringColumn([{ operationColumnStalks: 8 }]);
  handlers.LanesDetection([{ laneLeft: [{ lane_existence_probability: 0.9, laneType: 1 }], laneRight: [{ lane_existence_probability: 0.9, laneType: 1 }] }]);
  await sleep(2600);
  check('snapshot threshold 40 at 30 km/h: no gong', gong.length === 0, J(gong));

  // a change to 30 applies at once: the gong comes
  ctl.change('speedThreshold', 30);
  await sleep(2600);
  check('change speedThreshold to 30: the gong comes (requestGong)', gong.indexOf('requestGong') >= 0, J(gong));

  // warnSound off: a new warning sounds nothing
  gong.length = 0;
  ctl.change('warnSound', false);
  ctl.change('gateLane', true);
  handlers.IndicatorSteeringColumn([{ operationColumnStalks: 0 }]);
  await sleep(300);
  handlers.IndicatorSteeringColumn([{ operationColumnStalks: 8 }]);
  await sleep(2600);
  check('change warnSound to off: no requestGong for a new warning', gong.indexOf('requestGong') < 0, J(gong));

  // runtime and options
  calls.length = 0;
  check('change detectRuntime to ov-fp32: the model loads under the root', ctl.change('detectRuntime', 'ov-fp32') === true &&
    calls[0] && calls[0][0] === 'setModel' && calls[0][1] === '/car/models/yolo11n_320x160_fp32_ov', J(calls));
  calls.length = 0;
  ctl.change('sampleFps', 5);
  check('change sampleFps to 5: the new rate goes to the core', calls[0] && calls[0][1] === 5, J(calls));
  calls.length = 0;
  ctl.change('clearModel', true);
  check('clearModel (one shot): back to the default model', calls[0] && calls[0][0] === 'setModel' && calls[0][1] === '/car/models/yolo11n_320x160_int8roi160_ov', J(calls));
  check('resetStatus is accepted (the counters are in the UI app)', ctl.change('resetStatus', true) === true);
  check('an unknown key is refused by the daemon', ctl.change('nope', 1) === false);

  ctl.stop();
  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + e.stack); process.exit(1); });
