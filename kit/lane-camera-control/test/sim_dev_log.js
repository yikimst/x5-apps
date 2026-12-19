'use strict';
// The daemon's part of the developer log (0.1.29): the UI app asks over the socket, the daemon answers with its recent
// lines and the sidecar status. The daemon sends nothing to the network (the UI app does, sim_report.js in the app).
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const L = path.join(__dirname, '..');
const { createDaemon } = require(path.join(L, 'daemon.js'));

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) passed++; else failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + detail));
}
const J = (x) => JSON.stringify(x);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

(async () => {
  // A. the daemon's code has no network and no relay settings
  const src = fs.readFileSync(path.join(L, 'daemon.js'), 'utf8');
  check('A: daemon.js has no https or relay code', !/require\(['"]https?['"]\)|LANE_REPORT|\/v1\/report|X-Api-Token/.test(src), 'found a network reference');
  const cfg = JSON.parse(fs.readFileSync(path.join(L, 'config.json'), 'utf8'));
  check('A: config.json has no relay token', !('report' in cfg), J(Object.keys(cfg)));

  // B. the UI's request: the daemon answers with its lines and the service version
  const sock = path.join(os.tmpdir(), 'lc-devlog-d-' + process.pid + '.sock');
  const settingsPath = path.join(os.tmpdir(), 'lc-devlog-d-' + process.pid + '.json');
  if (fs.existsSync(sock)) fs.unlinkSync(sock);
  if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
  const signals = { watch: async () => {}, proxy: async () => ({}), on: async () => {}, call: async () => {} };
  const d = createDaemon({ socketPath: sock, native: {}, signals, modelRoot: '/tmp/car', settingsPath, log: () => {}, watchSleep: () => ({ stop() {} }) });
  const c = client(sock);
  await c.ready;
  await sleep(50);
  c.send({ t: 'set', key: 'sendLogs', value: true });
  await sleep(200);
  const lines = c.got.filter((m) => m.t === 'logs');
  check('B: the daemon answers with a logs line of ev lines', lines.length === 1 && lines[0].ev === 'lines', J(lines));
  check('B: the lines are an array with the daemon log in it', lines[0] && Array.isArray(lines[0].lines) && lines[0].lines.some((l) => /the daemon log goes to the UI app/.test(l)), J(lines));
  check('B: the service version is the daemon\'s', lines[0] && /^lane-camera-control 0\.1\.\d+$/.test(lines[0].service), J(lines[0]));
  const ack = c.got.filter((x) => x.t === 'ack' && x.what === 'set' && x.key === 'sendLogs');
  check('B: the request is acked ok, and not kept as a setting', ack.length === 1 && ack[0].ok === true && !fs.existsSync(settingsPath), J(ack));

  // C. the daemon keeps at most 400 lines
  for (let i = 0; i < 500; i++) c.send({ t: 'set', key: 'sendLogs', value: true });
  await sleep(400);
  const big = c.got.filter((m) => m.t === 'logs' && m.ev === 'lines').pop();
  check('C: the lines are capped at 400 (plus the sidecar status line if any)', big && big.lines.length <= 401, 'lines ' + (big && big.lines.length));

  c.sock.destroy();
  d.close();
  if (fs.existsSync(sock)) fs.unlinkSync(sock);
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
