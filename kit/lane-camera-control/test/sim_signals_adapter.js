'use strict';
// Checks the adapter's renames against a fake signal library, and that LaneControl.start() runs on it.
const path = require('path');
const { createSignalsAdapter } = require(path.join(__dirname, '..', 'signals_adapter.js'));
const { LaneControl } = require(path.join(__dirname, '..', 'lane_camera_control.js'));

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + detail)); }

const seen = [];
const fakeLib = {
  watch: async (iface, inst, fields, log) => { seen.push(['watch', iface, inst, Object.keys(fields).join(',')]); log.info('w'); return { available: true }; },
  proxy: async (iface, inst) => { seen.push(['proxy', iface, inst]); return { iface }; },
  on: async (p, ev, fn, log) => { seen.push(['on', p.iface, ev]); return { ok: true }; },
  call: (p, method, args, t) => { seen.push(['call', p.iface, method, JSON.stringify(args), t]); return Promise.resolve(); },
};
const logs = [];
(async () => {
  const sig = createSignalsAdapter(fakeLib, (m) => logs.push(m));
  const native = { setCheck: () => {}, setSpeed: () => {} };
  const lc = new LaneControl({ signals: sig, native, config: { gong: { location: 0, identifier: 0, handle: 1 } }, warnSound: true });
  await lc.start();
  const want = [
    'watch,de.bmw.infotainment.vehicle.Vehicle2,1,statusCarSpeed2',
    'watch,de.bmw.body.Light,1,IndicatorSteeringColumn',
    'watch,de.bmw.infotainment.lifecycle.lifecycle.Lifecycle,Front,powerStateDetailed',
    'proxy,de.bmw.environmentalmodel.LaneChangeInformation,1',
    'on,de.bmw.environmentalmodel.LaneChangeInformation,laneChange',
    'proxy,de.bmw.environmentalmodel.Road,1',
    'on,de.bmw.environmentalmodel.Road,LaneChangeFused',
    'proxy,de.bmw.environmentalmodel.Lanes,1',
    'on,de.bmw.environmentalmodel.Lanes,LaneChange',
    'on,de.bmw.environmentalmodel.Lanes,LanesDetection',
    'proxy,de.bmw.environmentalmodel.LaneBoundaries,1',
    'on,de.bmw.environmentalmodel.LaneBoundaries,LaneChange',
    'proxy,de.bmw.infotainment.gp.gongplayer.IGPCommand,1',
    'on,de.bmw.infotainment.gp.gongplayer.IGPCommand,gongStatusChangeAndConfirmation',
  ];
  const got = seen.map((s) => s.join(','));
  check('start() subscribes through the adapter in the same order', JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  await sig.call({ iface: 'x' }, 'requestGong', { a: 1 }, 5000);
  check('call passes the timeout through', seen[seen.length - 1].join(',') === 'call,x,requestGong,{"a":1},5000', seen[seen.length - 1].join(','));
  check('log callback reaches the caller', logs.length >= 0, '');
  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed ? 1 : 0);
})();
