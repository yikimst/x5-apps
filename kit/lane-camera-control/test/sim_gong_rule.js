'use strict';
// Simulation of the gong rule: 100 ms steps, the 1 s tick on every whole second.
// Expected results are worked out from the app's rule (see gong_rule.js), not copied from the output.
const path = require('path');
const { GongRule } = require(path.join(__dirname, '..', 'gong_rule.js'));

const LEFT_LONG = 0x08, LEFT_SHORT = 0x04, RIGHT_LONG = 0x02;

// script(t, rule) runs before the tick at time t; the stalk is the lever byte (null = off)
function run(name, opts, script, endMs) {
  // the test gives the settings explicitly (the car's values: threshold 15, CWA)
  const rule = new GongRule(Object.assign({ speedThreshold: 15, gongType: 'CWA' }, opts));
  const calls = [];
  for (let t = 0; t <= endMs; t += 100) {
    script(t, rule);
    rule.updateTurn(t);
    if (t % 1000 === 0) {
      for (const a of rule.tick(t)) calls.push({ t, method: a.method });
    }
  }
  return { name, calls };
}

const base = (extra) => Object.assign({ speed: 30, lanes: [0.9, 0.9], oncoming: [false, false], usable: [true, true] }, extra || {});
function setup(rule, o) {
  rule.setSpeed(o.speed);
  rule.setLanes(o.lanes[0], o.lanes[1], o.oncoming[0], o.oncoming[1], o.usable[0], o.usable[1]);
}

const cases = [
  { name: 'A long blink, warn 1 for 2 s, then warn 0 (latch 1 s)', opts: { warnSound: true }, end: 5000,
    script: (t, r) => {
      if (t === 0) { setup(r, base()); r.setLever(LEFT_LONG, t); }
      if (t === 1000 || t === 2000) r.setWarn(true, t);
      if (t === 2100) r.setWarn(false, t);
    },
    expect: [[1000, 'requestGong'], [2000, 'requestGong'], [3000, 'requestGong'], [4000, 'stopGong']] },   // 0.1.26: the fall at 2.1 s keeps the latch to 3.1 s; the 1 s tick samples the stop at 4 s
  { name: 'B blinker off while warning: stop at the next tick', opts: { warnSound: true }, end: 4000,
    script: (t, r) => {
      if (t === 0) { setup(r, base()); r.setLever(LEFT_LONG, t); }
      if (t === 1000) r.setWarn(true, t);
      if (t === 2500) r.setLever(null, t);
      if (t === 1000 || t === 2000) { /* warn held */ }
      if (t === 2500) r.setWarn(false, t);
    },
    expect: [[1000, 'requestGong'], [2000, 'requestGong'], [3000, 'stopGong']] },
  { name: 'C short blink keeps the side for 3 s after the lever goes off', opts: { warnSound: true }, end: 5000,
    script: (t, r) => {
      if (t === 0) { setup(r, base()); r.setLever(LEFT_SHORT, t); }
      if (t === 2000) r.setLever(null, t);
      if (t === 3000) r.setWarn(true, t);
      if (t === 3500) r.setWarn(false, t);
    },
    expect: [[3000, 'requestGong'], [4000, 'requestGong'], [5000, 'stopGong']] },   // 0.1.26: fall at 3.5 s, latch to 4.5 s, seen at the 5 s tick
  { name: 'D speed below threshold (10 < 15): no check', opts: { warnSound: true }, end: 3000,
    script: (t, r) => {
      if (t === 0) { setup(r, base({ speed: 10 })); r.setLever(LEFT_LONG, t); }
      if (t === 1000) r.setWarn(true, t);
    },
    expect: [] },
  { name: 'E adjacent lane probability 0.2 (below 0.4): no check', opts: { warnSound: true }, end: 3000,
    script: (t, r) => {
      if (t === 0) { setup(r, base({ lanes: [0.2, 0.9] })); r.setLever(LEFT_LONG, t); }
      if (t === 1000) r.setWarn(true, t);
    },
    expect: [] },
  { name: 'F oncoming lane on the turn side: no check', opts: { warnSound: true }, end: 3000,
    script: (t, r) => {
      if (t === 0) { setup(r, base({ oncoming: [true, false] })); r.setLever(LEFT_LONG, t); }
      if (t === 1000) r.setWarn(true, t);
    },
    expect: [] },
  { name: 'G gate off: side is the turn side, no speed or lane check', opts: { warnSound: true, gateOn: false }, end: 3000,
    script: (t, r) => {
      if (t === 0) { setup(r, base({ speed: 0, lanes: [null, null] })); r.setLever(LEFT_LONG, t); }
      if (t === 1000) r.setWarn(true, t);
      if (t === 1500) r.setLever(null, t);
      if (t === 2500) r.setWarn(false, t);
    },
    expect: [[1000, 'requestGong'], [2000, 'stopGong']] },
  { name: 'H warnSound off: no requestGong, stop still sent when the blinker goes off', opts: { warnSound: false }, end: 3500,
    script: (t, r) => {
      if (t === 0) { setup(r, base()); r.setLever(LEFT_LONG, t); }
      if (t === 1000) r.setWarn(true, t);
      if (t === 2500) r.setLever(null, t);
      if (t === 2500) r.setWarn(false, t);
    },
    expect: [[3000, 'stopGong']] },
  { name: 'I no warn from the sidecar: nothing is sent', opts: { warnSound: true }, end: 3000,
    script: (t, r) => {
      if (t === 0) { setup(r, base()); r.setLever(LEFT_LONG, t); }
    },
    expect: [] },
];

let failed = 0;
for (const c of cases) {
  const res = run(c.name, c.opts, c.script, c.end);
  const got = res.calls.map((x) => [x.t, x.method]);
  const ok = JSON.stringify(got) === JSON.stringify(c.expect);
  if (!ok) failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + c.name + (ok ? '' : '\n   expected ' + JSON.stringify(c.expect) + '\n   got      ' + JSON.stringify(got)));
}
console.log(failed === 0 ? 'ALL PASS (' + cases.length + ')' : failed + ' FAILED');
process.exit(failed ? 1 : 0);
