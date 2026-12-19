'use strict';
// Simulation of the native addon with the STUB core (built by native/Makefile). Real timers: about 4 s.
const path = require('path');
const fs = require('fs');
const bin = path.join(__dirname, '..', 'native', 'build', 'lane_native.node');
if (!fs.existsSync(bin)) { console.log('SKIP no build: run make in native/'); process.exit(0); }
const n = require(bin);

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  check('exports init, setCheck, setSpeed, setModel, onWarn, stop',
    ['init', 'setCheck', 'setSpeed', 'setModel', 'onWarn', 'stop'].every((k) => typeof n[k] === 'function'));

  let threw = '';
  try { n.init({}); } catch (e) { threw = e.message; }
  check('init without modelDir throws', threw.indexOf('modelDir') >= 0, threw);

  const warns = [];
  n.onWarn((w) => warns.push({ w, at: Date.now() }));
  const statuses = [];
  n.onStatus((t) => statuses.push(t));
  threw = '';
  try { n.init({ modelDir: '/tmp/model', engine: 'openvino' }); } catch (e) { threw = e.message; }
  check('init without camera throws', threw.indexOf('camera') >= 0, threw);
  check('init with a model dir and camera starts', n.init({ modelDir: '/tmp/model', engine: 'openvino', camera: { retryMs: 5000, lostMs: 3000 } }) === true);
  threw = '';
  try { n.init({ modelDir: '/tmp/model', camera: { retryMs: 5000, lostMs: 3000 } }); } catch (e) { threw = e.message; }
  await sleep(300);
  check('status carries the AVI link status (stub join: ok)', statuses.some((t) => JSON.parse(t).camera === 'ok' && JSON.parse(t).camera_error === ''), statuses.join(' | '));
  check('second init throws (already started)', threw.indexOf('already') >= 0, threw);

  // no warning without a check
  n.setSpeed(30);
  await sleep(300);
  check('no check: no warning', warns.length === 0, JSON.stringify(warns));

  // check on the left with speed 30: a warning, then the end after 2 s
  n.setCheck(true, 'left');
  const t0 = Date.now();
  await sleep(400);
  check('check left at 30 km/h: warning true', warns.length === 1 && warns[0].w === true, JSON.stringify(warns.map((x) => x.w)));
  await sleep(2400);
  check('warning ends after 2 s: false', warns.length === 2 && warns[1].w === false, JSON.stringify(warns.map((x) => x.w)));
  check('the callback comes on the Node thread (no crash, values in order)', warns.map((x) => x.w).join(',') === 'true,false');
  const span = warns[1].at - warns[0].at;
  check('the 2 s window is about 2 s (1.5 to 2.5 s)', span > 1500 && span < 2500, 'span ' + span + ' ms, started ' + (warns[0].at - t0) + ' ms after the check');

  check('setModel with a directory returns true', n.setModel('/tmp/model2', 'ncnn') === true);
  check('setModel without a directory returns false', n.setModel('', 'ncnn') === false);

  n.stop();
  check('stop then stop again does not crash', (n.stop(), true));
  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed ? 1 : 0);
})();
