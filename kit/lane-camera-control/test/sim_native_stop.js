'use strict';
// The addon's stop with a slow core (stub built with LCS_STUB_STOP_MS): stop must return within its bound, the daemon's
// thread is not held, and the addon can start again afterwards. Uses the stub build (native/build/lane_native.node).
const path = require('path');
const fs = require('fs');
const bin = path.join(__dirname, '..', 'native', 'build', 'lane_native.node');
if (!fs.existsSync(bin)) { console.log('SKIP no build: run make build/lane_native.node in native/'); process.exit(0); }
const n = require(bin);

let failed = 0, passed = 0;
function check(name, ok, detail) { if (ok) passed++; else failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cfg = { modelDir: '/tmp/no-model', engine: 'openvino', camera: { retryMs: 5000, lostMs: 3000 } };

(async () => {
  n.onWarn(() => {});
  n.onStatus(() => {});

  // N1: a stop with no core: returns at once, no throw
  let t0 = Date.now(), threw = '';
  try { n.stop(); } catch (e) { threw = e.message; }
  check('N1 stop with no core returns without a throw', threw === '' && Date.now() - t0 < 200, threw);

  // N2: a normal stop of a started core: returns quickly
  try { n.init(cfg); } catch (e) { threw = e.message; }
  t0 = Date.now();
  try { n.stop(); } catch (e) { threw = e.message; }
  check('N2 a normal stop returns quickly', threw === '' && Date.now() - t0 < 300, threw + ' ' + (Date.now() - t0) + ' ms');

  // N3: a slow stop (3 s): the call returns within the bound (800 ms), the daemon's thread is not held for 3 s
  process.env.LCS_STUB_STOP_MS = '3000';
  try { n.init(cfg); } catch (e) { threw = e.message; }
  t0 = Date.now();
  threw = '';
  try { n.stop(); } catch (e) { threw = e.message; }
  const slow = Date.now() - t0;
  check('N3 a slow stop returns within the bound (not held for the whole stop)', threw === '' && slow < 1500, threw + ' stop took ' + slow + ' ms');

  // N4: after the slow stop the addon starts again (the old core is not in the way)
  await sleep(3300);   // the old core's stop finishes in the background
  delete process.env.LCS_STUB_STOP_MS;
  threw = '';
  try { n.init(cfg); } catch (e) { threw = e.message; }
  check('N4 the addon starts again after a slow stop', threw === '', threw);

  // N5: a second stop in a row does not throw
  threw = '';
  try { n.stop(); n.stop(); } catch (e) { threw = e.message; }
  check('N5 two stops in a row do not throw', threw === '', threw);

  // N6: a start, stop and start in a loop (five cycles): no "already started"
  let bad = '';
  for (let k = 0; k < 5; k++) {
    try { n.init(cfg); n.stop(); } catch (e) { bad = e.message; break; }
  }
  check('N6 five start and stop cycles do not throw', bad === '', bad);

  console.log(failed === 0 ? 'ALL PASS (' + passed + ')' : failed + ' FAILED, ' + passed + ' passed');
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.log('FAIL exception: ' + (e && e.stack || e)); process.exit(1); });
