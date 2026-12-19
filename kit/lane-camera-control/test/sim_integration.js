'use strict';
// Whole path with the STUB addon and fake car signals: signals -> LaneControl -> addon -> warn -> gong calls.
const path = require('path');
const fs = require('fs');
const addon = path.join(__dirname, '..', 'native', 'build', 'lane_native.node');
if (!fs.existsSync(addon)) { console.log('SKIP no build'); process.exit(0); }
const { start } = require(path.join(__dirname, '..', 'index.js'));

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const gong = [];
const handlers = {};
const signals = {
  watch: async (iface, inst, fields) => Object.assign(handlers, fields),
  proxy: async () => ({}),
  on: async (p, ev, fn) => { handlers[ev] = fn; },
  call: (p, method, args) => { gong.push({ method, t: Date.now() }); return Promise.resolve(); },
};

(async () => {
  const t0 = Date.now();
  const SNAP = { speedThreshold: 15, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false };
  const r = await start({ addonPath: addon, signals, modelRoot: '/tmp/car', settings: SNAP });
  handlers.statusCarSpeed2([{ speedVehicleCentreOfGravity: Math.round(30 / 0.015625) }]);
  handlers.IndicatorSteeringColumn([{ operationColumnStalks: 8 }]);
  handlers.LanesDetection([{ laneLeft: [{ lane_existence_probability: 0.9, laneType: 1 }], laneRight: [{ lane_existence_probability: 0.9, laneType: 1 }] }]);
  await sleep(4500);
  const names = gong.map((g) => g.method);
  check('gong: requestGong first, stopGong last (the warning ended, latch passed)',
    names.length >= 2 && names[0] === 'requestGong' && names[names.length - 1] === 'stopGong', JSON.stringify(names));
  const firstReq = gong[0] ? gong[0].t - t0 : -1;
  check('the request comes within 0.5 s of the check (the warning starts at once)', firstReq >= 0 && firstReq < 500, 'first request at ' + firstReq + ' ms');
  const stopAt = gong.length ? gong[gong.length - 1].t - t0 : -1;
  check('stopGong about 3 s after the check (warning ~2 s, latch 1 s)', stopAt > 2700 && stopAt < 3800, 'stop at ' + stopAt + ' ms');
  const requests = names.filter((n) => n === 'requestGong').length;
  check('requests repeat once a second while the gong is on (3 to 4: 2 s warning + 1 s latch)', requests >= 3 && requests <= 4, 'requests ' + requests);
  r.stop();

  // the threshold is the setting: at 30 km/h with the setting at 40, no gong
  gong.length = 0;
  const r2 = await start({ addonPath: addon, signals, modelRoot: '/tmp/car', settings: Object.assign({}, SNAP, { speedThreshold: 40 }) });
  handlers.statusCarSpeed2([{ speedVehicleCentreOfGravity: Math.round(30 / 0.015625) }]);
  handlers.IndicatorSteeringColumn([{ operationColumnStalks: 8 }]);
  await sleep(2500);
  check('setting speedThreshold 40 at 30 km/h: no gong', gong.length === 0, JSON.stringify(gong.map((g) => g.method)));
  r2.stop();

  // a missing setting is refused, not defaulted
  let refused = '';
  try { await start({ addonPath: addon, signals, modelRoot: '/tmp/car' }); } catch (e) { refused = e.message; }
  check('missing settings are refused', refused.indexOf('settings') >= 0, refused);
  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + e); process.exit(1); });
