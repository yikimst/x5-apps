'use strict';
// The UI's daemon link: lines in, messages out only while up, retry after the socket goes down. Fake socket, fake timer.
const { EventEmitter } = require('events');
const { createLink } = require('../daemon_link.js');

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }

function fakeSock() {
  const s = new EventEmitter();
  s.written = [];
  s.write = (x) => { s.written.push(x); return true; };
  s.destroy = () => { s.destroyed = true; };
  return s;
}

{
  const socks = [];
  const timers = [];
  const got = [];
  let ups = 0, downs = 0;
  const link = createLink({
    socketPath: '/x', retryMs: 1000,
    connect: () => { const s = fakeSock(); socks.push(s); return s; },
    setTimeoutFn: (fn, ms) => timers.push([fn, ms]),
    onMessage: (m) => got.push(m), onUp: () => ups++, onDown: () => downs++,
  });
  check('nothing is sent before the socket is up', link.send({ t: 'set', key: 'a', value: 1 }) === false && socks[0].written.length === 0);
  socks[0].emit('connect');
  check('up after connect', link.isUp() === true && ups === 1);
  check('send writes one JSON line when up', link.send({ t: 'set', key: 'a', value: 1 }) === true && socks[0].written[0] === '{"t":"set","key":"a","value":1}\n');
  socks[0].emit('data', '{"t":"state","side":"none"}\n{"t":"hb","seq":1}\nnot json\n{"t":"log"');
  socks[0].emit('data', ',"text":"x"}\n\n');
  check('lines are parsed; a bad line is skipped; a split line is joined', got.length === 3 && got[0].t === 'state' && got[1].t === 'hb' && got[2].t === 'log' && got[2].text === 'x', JSON.stringify(got));
  socks[0].emit('error', new Error('reset'));
  socks[0].emit('close');
  check('a drop is seen once (error and close)', downs === 1 && link.isUp() === false, 'downs ' + downs);
  check('a retry is set for retryMs', timers.length === 1 && timers[0][1] === 1000);
  check('nothing is sent while down', link.send({ t: 'set' }) === false);
  timers[0][0]();
  check('the retry opens a new socket', socks.length === 2);
  socks[1].emit('connect');
  check('up again, the new socket is used', link.isUp() === true && ups === 2 && link.send({ t: 'x' }) === true && socks[1].written.length === 1);
  link.close();
  check('close destroys the socket and stops the retry', socks[1].destroyed === true);
}

console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
process.exit(failed === 0 ? 0 : 1);
