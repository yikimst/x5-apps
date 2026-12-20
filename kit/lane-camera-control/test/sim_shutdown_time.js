'use strict';
// The car's daemon (daemon_main.js) with the stub addon: SIGTERM must end the process within the budget.
// The budget: the native stop waits at most 800 ms, the process ends 500 ms after close. The unit allows 3 s (the
// power watchdog counts a longer stop as a failed suspend), so the budget here is 1.5 s with the stop slow.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const store = require(path.join(__dirname, '..', 'settings_store.js'));
const bin = path.join(__dirname, '..', 'native', 'build', 'lane_native.node');
if (!fs.existsSync(bin)) { console.log('SKIP no build: run make build/lane_native.node in native/'); process.exit(0); }

let failed = 0, passed = 0;
function check(name, ok, detail) { if (ok) passed++; else failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const main = path.join(__dirname, '..', 'daemon_main.js');

// one run: start the daemon with a saved setting (so the core starts), wait for it, SIGTERM it, time the exit
async function run(tag, stopBlockMs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lcc-shut-' + tag + '-'));
  const state = path.join(dir, 'state');
  fs.mkdirSync(state);
  store.save(path.join(state, 'settings.json'), { speedThreshold: 40, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false });
  const env = Object.assign({}, process.env, {
    LANE_CAMERA_CONTROL_SOCK: path.join(dir, 'ui.sock'),
    LANE_CAMERA_CONTROL_STATE: state,
    LANE_CAMERA_CONTROL_LOG: path.join(dir, 'daemon.log'),
    LANE_CAMERA_CONTROL_MODEL_ROOT: path.join(dir, 'car'),
  });
  if (stopBlockMs) env.LCS_STUB_STOP_MS = String(stopBlockMs); else delete env.LCS_STUB_STOP_MS;
  const child = spawn(process.execPath, [main], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((r) => child.on('exit', (code, sig) => r({ code, sig })));
  // wait until the core is up (the log line from the start)
  const t0 = Date.now();
  while (Date.now() - t0 < 5000 && out.indexOf('core started') < 0) await sleep(50);
  const started = out.indexOf('core started') >= 0;
  await sleep(200);
  const t1 = Date.now();
  child.kill('SIGTERM');
  const res = await Promise.race([exited, sleep(6000).then(() => null)]);
  const ms = Date.now() - t1;
  if (!res) { try { child.kill('SIGKILL'); } catch (e) { /* gone */ } }
  return { started, res, ms, out };
}

(async () => {
  for (const [tag, block, budget] of [['fast', 0, 1000], ['slow800', 800, 1500], ['slow3000', 3000, 1500]]) {
    const r = await run(tag, block);
    check('T ' + tag + ': the core started (stop blocked ' + block + ' ms)', r.started, r.out.slice(-300));
    check('T ' + tag + ': the process ends by itself after SIGTERM', r.res !== null && r.res !== undefined, 'no exit within 6 s');
    check('T ' + tag + ': exit within ' + budget + ' ms of SIGTERM', r.res !== null && r.ms <= budget, 'exit took ' + r.ms + ' ms');
    check('T ' + tag + ': the log says the daemon closes', r.out.indexOf('closing') >= 0, r.out.slice(-200));
  }
  console.log(failed === 0 ? 'ALL PASS (' + passed + ')' : failed + ' FAILED, ' + passed + ' passed');
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.log('FAIL exception: ' + (e && e.stack || e)); process.exit(1); });
