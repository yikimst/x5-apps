'use strict';
// A UI app in the background does not read the socket. The daemon must keep running, keep memory bounded,
// keep the newest state, and deliver the rest when the UI reads again. Nothing is blocked or dropped by the daemon.
const path = require('path');
const net = require('net');
const { serve, MAX_PENDING_LOGS, HEARTBEAT_MS } = require(path.join(__dirname, '..', 'ui_link.js'));

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const sockPath = path.join('/tmp', 'lc-bp-' + process.pid + '.sock');
  const link = serve({ socketPath: sockPath, onSnapshot: () => true, onSet: () => true });

  const got = [];
  const ui = net.connect(sockPath);
  let buf = '';
  ui.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  await new Promise((r) => ui.on('connect', r));
  await sleep(50);
  ui.pause();   // the UI app in the background: no reading

  const heapBefore = process.memoryUsage().heapUsed;
  const line = 'x'.repeat(200);
  let sent = 0;
  for (let i = 0; i < 40000; i++) {
    link.send({ t: 'log', text: 'L' + i + ' ' + line });
    if (i % 100 === 0) link.send({ t: 'state', receive: true, side: 'left', speed: i % 50, warn: false, gongOn: false });
    sent++;
  }
  await sleep(200);
  const pendingAway = link.pending();
  const heapGrowMB = (process.memoryUsage().heapUsed - heapBefore) / 1048576;
  check('the daemon keeps running while the UI does not read (' + sent + ' lines sent)', link.clientCount() === 1, 'clients ' + link.clientCount());
  check('memory growth stays small (under 60 MB)', heapGrowMB < 60, heapGrowMB.toFixed(1) + ' MB');

  // the UI reads again: the notice of the dropped lines, the newest state, and the newest log lines
  ui.resume();
  await sleep(1500);
  const logs = got.filter((m) => m.t === 'log');
  const states = got.filter((m) => m.t === 'state');
  const dropNote = logs.find((m) => m.text.indexOf('dropped') >= 0);
  check('the UI gets a count of the dropped lines', !!dropNote, JSON.stringify(logs.slice(0, 2)).slice(0, 200));
  check('the last log line is the newest one sent', logs.length > 0 && logs[logs.length - 1].text.indexOf('L39999 ') === 0, logs.length ? logs[logs.length - 1].text.slice(0, 20) : 'none');
  // every line is either delivered or counted in the notice: nothing is lost without a count
  const droppedN = dropNote ? parseInt(dropNote.text.split(' ')[1], 10) : 0;
  const delivered = logs.filter((m) => m.text.indexOf('dropped') < 0).length;
  check('delivered + counted-as-dropped = sent (' + sent + ')', delivered + droppedN === sent, 'delivered ' + delivered + ' dropped ' + droppedN);
  check('the daemon holds at most the pending limit while the UI is away (limit ' + MAX_PENDING_LOGS + ')', pendingAway <= MAX_PENDING_LOGS + 1, 'pending ' + pendingAway);
  check('the newest state is delivered (not the old ones)', states.length >= 1 && states[states.length - 1].speed === (39900 % 50), JSON.stringify(states.slice(-1)));
  check('the UI is still connected', ui.writable && link.clientCount() === 1);
  check('heartbeat arrives while connected', got.some((m) => m.t === 'hb'), 'no hb in ' + got.length + ' lines');

  // a UI that reads slowly is still served: the daemon writes when the socket can take it
  ui.destroy();
  await sleep(100);
  check('a closed UI is removed, the daemon goes on', link.clientCount() === 0);
  link.send({ t: 'log', text: 'after close' });
  check('sending with no UI does not throw', true);

  link.close();
  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + e.stack); process.exit(1); });
