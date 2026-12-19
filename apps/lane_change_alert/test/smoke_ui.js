'use strict';
const net = require('net');
const fs = require('fs');
const SOCK = '/tmp/app_smoke/ui.sock';
const texts = [];
const pages = [];
const clicks = {};
let settingsChanged = null;
const settingsVals = { speedThreshold: 15, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false, extra: 1 };
const settings = { get: (k) => settingsVals[k], set: (k, v) => { settingsVals[k] = v; }, onChange: (f) => { settingsChanged = f; } };
function canvas() {
  const cv = { clear() { return cv; }, text(s) { texts.push(String(s)); }, fillRect() {}, roundRect() {}, clip() {},
    quad() {}, line() {}, fill() {} };
  cv.raw = cv;   // the native canvas: quad, line, fill (as the renderer's)
  return cv;
}
const ui = { onClick: (id, f) => { clicks[id] = f; }, image: () => Promise.resolve() };
const ctx = {
  ui, settings,
  dataDir: '/tmp/app_smoke/data', theme: () => ({ bg: '#000', text: '#fff', dim: '#999', track: '#333' }),
  canvas, onTab: (f) => { global.__tab = f; },
  loop: (name, hz, fn) => { global.__loop = fn; },
  log: { info() {}, warn(m) { console.log('warn', m); } },
};
fs.mkdirSync('/tmp/app_smoke/data', { recursive: true });
const received = [];
const server = net.createServer((c) => {
  c.on('data', (d) => received.push(...d.toString().split('\n').filter(Boolean).map((l) => JSON.parse(l))));
  setTimeout(() => {
    c.write(JSON.stringify({ t: 'state', receive: true, side: 'left', speed: 31.5, warn: true, gongOn: true, lever: 'left', lanes: { pl: 0.9, pr: 0.2, ocl: false, ocr: false },
      car: { gongStatus: 2, lastGongStatus: 'ok' }, gong: { sent: 3, ok: 2, fail: 1, last: 'requestGong CWA', lastAt: Date.now(), lastResult: 'accepted', lastMs: 12, reason: 'busy' },
      sidecar: { state: 'run', recv: 1, map: 1, score: 0.8, analysis: 'left clear', decoder: 'GPU', model: 'ov-int8' }, camera: { status: 'err', error: 'bridge refused' } }) + '\n');
    c.write(JSON.stringify({ t: 'log', text: 'hello from daemon' }) + '\n');
    c.write(JSON.stringify({ t: 'hb', seq: 1 }) + '\n');
  }, 50);
});
try { fs.unlinkSync(SOCK); } catch (e) { /* none */ }
server.listen(SOCK, async () => {
  require('./main.js');
  const spec = global.__start;
  await spec(ctx);
  await new Promise((r) => setTimeout(r, 300));
  await new Promise((r) => setTimeout(r, 600));
  await global.__loop();   // the app's own 0.5 s tick draws the Status page with the state
  const all = texts.join(' | ');
  const checks = [
    ['status shows the link as connected', all.includes('connected, last line')],
    ['status shows the AVI link error text', all.includes('error (join refused, retried)') && all.includes('bridge refused')],
    ['status shows the sidecar analysis from the daemon', all.includes('left clear')],
    ['status shows the gong reason', all.includes('busy')],
  ];
  // the daemon got the settings snapshot on connect, without the unknown key
  await new Promise((r) => setTimeout(r, 100));
  const snap = received.find((m) => m.t === 'snapshot');
  checks.push(['snapshot sent on connect with the daemon keys only', !!snap && snap.settings.speedThreshold === 15 && !('extra' in snap.settings)]);
  // a setting change is sent as a set line
  settingsChanged('speedThreshold');
  await new Promise((r) => setTimeout(r, 100));
  checks.push(['a setting change is sent as set', received.some((m) => m.t === 'set' && m.key === 'speedThreshold')]);
  // the Log page and the Lane Warning page draw without error
  texts.length = 0;
  await global.__tab(1);
  checks.push(['Log page shows the daemon log line', texts.some((s) => s.indexOf('hello from daemon') >= 0)]);
  await global.__tab(2); checks.push(['Lane Warning page draws (lever left)', texts.some((s) => s.indexOf('WARNING: vehicle in the LEFT lane') >= 0)]);
  let bad = 0;
  for (const [name, ok] of checks) { if (!ok) bad++; console.log((ok ? 'PASS ' : 'FAIL ') + name); }
  server.close();
  process.exit(bad === 0 ? 0 : 1);
});
