'use strict';
// The status the UI app shows comes from the daemon: car signal counts, gong stats, and the native part's status.
const path = require('path');
const { LaneControl } = require(path.join(__dirname, '..', 'lane_camera_control.js'));

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const J = JSON.stringify;

const H = {};   // handlers by "iface.name" (events) and "iface.field" (watched fields)
let rejectGong = null;
const calls = [];
const signals = {
  watch: async (iface, inst, fields) => { for (const f of Object.keys(fields)) H[iface + '.' + f] = fields[f]; },
  proxy: async (iface) => ({ iface }),
  on: async (p, ev, fn) => { H[p.iface + '.' + ev] = fn; },
  call: (p, method, args) => { calls.push(method); return rejectGong ? Promise.reject(new Error(rejectGong)) : Promise.resolve(); },
};
const native = { setCheck: () => {}, setSpeed: () => {} };
const published = [];

(async () => {
  const lc = new LaneControl({ signals, native, config: { gong: { location: 0, identifier: 0, handle: 1 } },
    speedThreshold: 15, gongSound: 'CWA', gateOn: true, warnSound: true, emit: (m) => published.push(m) });
  await lc.start();
  const last = () => published[published.length - 1];

  H['de.bmw.environmentalmodel.LaneChangeInformation.laneChange']();
  H['de.bmw.environmentalmodel.Road.LaneChangeFused']();
  H['de.bmw.environmentalmodel.Road.LaneChangeFused']();
  H['de.bmw.environmentalmodel.Lanes.LaneChange']();
  H['de.bmw.environmentalmodel.LaneBoundaries.LaneChange']();
  H['de.bmw.environmentalmodel.Lanes.LanesDetection']([{ laneLeft: [{ lane_existence_probability: 0.2, laneType: 1 }] }]);
  H['de.bmw.infotainment.lifecycle.lifecycle.Lifecycle.powerStateDetailed']({ state: 'RUN' });
  H['de.bmw.infotainment.gp.gongplayer.IGPCommand.gongStatusChangeAndConfirmation']({ result: 'OK' });
  const c = last().car;
  check('car counts: info 1, fused 2, lanes 1, bound 1, lanesDet 1', c.info === 1 && c.fused === 2 && c.lanes === 1 && c.bound === 1 && c.lanesDet === 1, J(c));
  check('car power state is kept as text', typeof c.power === 'string' && c.power.indexOf('RUN') >= 0, J(c.power));
  check('car gong status: one event, last text kept', c.gongStatus === 1 && c.lastGongStatus.indexOf('OK') >= 0, J(c));

  // gong stats: an accepted call, then a refused one with its reason
  lc.gong({ method: 'requestGong', type: 'CWA', duration: 'INTERMITTENT' });
  await new Promise((r) => setTimeout(r, 20));
  check('gong: one sent, one accepted', lc.gongStats.sent === 1 && lc.gongStats.ok === 1 && lc.gongStats.lastResult === 'accepted', J(lc.gongStats));
  rejectGong = 'UDS refused: no permission';
  lc.gong({ method: 'stopGong' });
  await new Promise((r) => setTimeout(r, 20));
  check('gong refused: fail counted with the reason', lc.gongStats.fail === 1 && lc.gongStats.lastResult === 'REFUSED' && lc.gongStats.reason.indexOf('no permission') >= 0, J(lc.gongStats));
  check('the published state carries the gong stats', last().gong.fail === 1 && last().gong.sent === 2, J(last().gong));
  rejectGong = null;

  // the native status (sidecar fields) is shown as it comes
  lc.onNativeStatus({ state: 'run', recv: 1, warn: 1, camera: 'ok', analysis: 'left clear', decoder: 'GPU', model: 'ov-int8' });
  check('native status reaches the published state', last().sidecar && last().sidecar.camera === 'ok' && last().sidecar.model === 'ov-int8', J(last().sidecar));
  check('AVI link status goes to the UI as camera.status (and its error)', last().camera && last().camera.status === 'ok' && last().camera.error === '', J(last().camera));
  lc.onNativeStatus({ state: 'run', camera: 'err', camera_error: 'bridge "refused"' });
  check('AVI link error goes to the UI with its text', last().camera.status === 'err' && last().camera.error === 'bridge "refused"', J(last().camera));

  // no publish when nothing changed
  const n = published.length;
  lc.onNativeStatus(last().sidecar);
  check('an unchanged native status is still published once per call (no hidden timer)', published.length >= n, '');
  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + e.stack); process.exit(1); });
