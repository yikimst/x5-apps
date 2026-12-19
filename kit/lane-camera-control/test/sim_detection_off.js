'use strict';
// The detection signal goes off -> the warning sound goes off, for each way it can go off:
//   a long blinker off, a short blink (kept 3 s by the hold: the detection stays on until the hold ends), speed under
//   the threshold, the adjacent lane lost, an oncoming lane on the turn side, the gate setting turned on at low speed.
// Input as the core gives it: the warning reports only on a change; lane frames at 10 Hz; 10 ms clock steps.
const path = require('path');
const { LaneControl } = require(path.join(__dirname, '..', 'lane_camera_control.js'));

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) passed++; else failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + detail));
}
const near = (a, b, tol = 25) => Math.abs(a - b) <= tol;

function fakeClock() {
  let t = 0, seq = 0;
  const timers = [];
  return {
    now: () => t,
    setTimeout: (f, ms) => { const h = { id: ++seq, at: t + ms, f, dead: false }; timers.push(h); return h; },
    clearTimeout: (h) => { if (h) h.dead = true; },
    advance(to) {
      for (;;) {
        const next = timers.filter((x) => !x.dead && x.at <= to).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!next) break;
        next.dead = true;
        t = next.at;
        next.f();
      }
      t = to;
    },
  };
}

const CONFIG = { gong: { location: 0, identifier: 0, handle: 1 } };

async function setup(opts = {}) {
  const clock = fakeClock();
  const out = { gong: [], check: [] };
  const h = {};
  const signals = {
    watch: async (i, n, fields) => { Object.assign(h, fields); },
    proxy: async () => ({}),
    on: async (p, ev, fn) => { h[ev] = fn; },
    call: (p, method, args) => { out.gong.push({ t: clock.now(), method, args }); return Promise.resolve(); },
  };
  const native = {
    setCheck: (recv, side) => out.check.push({ t: clock.now(), recv, side }),
    setSpeed: () => {},
  };
  const lc = new LaneControl({ signals, native, config: CONFIG, gateOn: opts.gateOn === undefined ? true : opts.gateOn,
    speedThreshold: opts.speedThreshold === undefined ? 15 : opts.speedThreshold, warnSound: true, gongSound: 'CWA', clock, log: () => {} });
  await lc.start();
  const env = { clock, out, lc, cur: [0.9, 0.9, false] };
  env.speed = (kmh) => h.statusCarSpeed2([{ speedVehicleCentreOfGravity: Math.round(kmh / 0.015625) }]);
  env.lever = (b) => h.IndicatorSteeringColumn([{ operationColumnStalks: b }]);
  env.frame = () => h.LanesDetection([{
    laneLeft: [{ lane_existence_probability: env.cur[0], laneType: 1 }],
    laneRight: [{ lane_existence_probability: env.cur[1], laneType: env.cur[2] ? 3 : 1, lane_type_existence_probability: env.cur[2] ? 0.8 : 0 }],
  }]);
  env.lanes = (pl, pr, oncoming) => { env.cur = [pl, pr, !!oncoming]; env.frame(); };
  return env;
}

function play(env, end, o = {}) {
  const segs = o.warn || [];
  const at = o.at || {};
  let last = false;
  for (let t = 0; t <= end; t += 10) {
    env.clock.advance(t);
    if (at[t]) at[t](env);
    if (t % 100 === 0) env.frame();
    const w = segs.some(([a, b]) => t >= a && t < b);
    if (w !== last) { last = w; env.lc.onWarn(w); }
  }
}
const reqTimes = (e) => e.out.gong.filter((g) => g.method === 'requestGong').map((g) => g.t);
const stopTimes = (e) => e.out.gong.filter((g) => g.method === 'stopGong').map((g) => g.t);

(async () => {
  // 1. long blinker off while the warning is on: the gong stops at the lever-off time
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3000, { warn: [[1000, 4000]], at: { 1500: (x) => x.lever(0) } });
    check('1: blinker off at 1.5 s: stopGong at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
    check('1: no request after the blinker is off', reqTimes(e).every((t) => t <= 1500), JSON.stringify(reqTimes(e)));
  }

  // 2. blinker off just after the warning ended (the 1 s latch is running): stops at once, the latch is not kept
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3000, { warn: [[1000, 1500]], at: { 1800: (x) => x.lever(0) } });
    check('2: blinker off during the latch: stopGong at 1800, not at 2500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1800), JSON.stringify(stopTimes(e)));
  }

  // 3. short blink with the warning on through the hold: the gong runs until the hold ends (500 + 3 s = 3500)
  {
    const e = await setup(); e.speed(30); e.lever(4);
    play(e, 5000, { warn: [[1000, 5000]], at: { 500: (x) => x.lever(0) } });
    check('3: short blink: the hold keeps the gong to 3500 (hold end)', stopTimes(e).length === 1 && near(stopTimes(e)[0], 3500), JSON.stringify(stopTimes(e)));
    check('3: short blink: requests during the hold (1000, 2000, 3000)', reqTimes(e).length === 3 && near(reqTimes(e)[2], 3000), JSON.stringify(reqTimes(e)));
  }

  // 4. short blink, the warning ends inside the hold: the gong stops 1 s after the warning (3000), not later
  {
    const e = await setup(); e.speed(30); e.lever(4);
    play(e, 5000, { warn: [[1000, 2000]], at: { 500: (x) => x.lever(0) } });
    check('4: short blink, warning ends at 2 s: stop at 3000', stopTimes(e).length === 1 && near(stopTimes(e)[0], 3000), JSON.stringify(stopTimes(e)));
  }

  // 5. short blink, then a long blinker before the hold ends: the hold is cancelled; the long blinker off at 2 s stops at once
  {
    const e = await setup(); e.speed(30); e.lever(4);
    play(e, 4000, { warn: [[1000, 4000]], at: { 500: (x) => x.lever(0), 1000: (x) => x.lever(8), 2000: (x) => x.lever(0) } });
    check('5: long blinker after a short one: stop at 2000 (no hold)', stopTimes(e).length === 1 && near(stopTimes(e)[0], 2000), JSON.stringify(stopTimes(e)));
  }

  // 6. speed drops under the threshold while the warning is on: stops at once
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3000, { warn: [[1000, 3000]], at: { 1500: (x) => x.speed(5) } });
    check('6: speed under the threshold: stopGong at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
  }

  // 7. the adjacent lane is lost (probability 0.2) while the warning is on: stops at once
  {
    const e = await setup(); e.speed(30); e.lever(2);
    play(e, 3000, { warn: [[1000, 3000]], at: { 1500: (x) => x.lanes(0.9, 0.2, false) } });
    check('7: adjacent lane lost: stopGong at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
  }

  // 8. an oncoming lane on the turn side appears while the warning is on: stops at once
  {
    const e = await setup(); e.speed(30); e.lever(2);
    play(e, 3000, { warn: [[1000, 3000]], at: { 1500: (x) => x.lanes(0.9, 0.9, true) } });
    check('8: oncoming lane on the turn side: stopGong at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
  }

  // 9. the gate setting turned on at 10 km/h while the warning is on: stops at once
  {
    const e = await setup({ gateOn: false }); e.speed(10); e.lever(8);
    play(e, 3000, { warn: [[1000, 3000]], at: { 1500: (x) => x.lc.applySetting('gateLane', true) } });
    check('9: gate on at 10 km/h (under 15): stopGong at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
  }

  // 10. after the detection went off, nothing is asked until it is on again; then the gong comes back while the warning is on
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 5000, { warn: [[1000, 4000]], at: { 1500: (x) => x.lever(0), 3000: (x) => x.lever(8) } });
    const st = stopTimes(e);
    check('10: off at 1500: the gong stops; the second stop is when the warning ends (4 s + 1 s = 5 s)', st.length === 2 && near(st[0], 1500) && near(st[1], 5000), JSON.stringify(st));
    check('10: nothing asked while off (1500 to 3000)', reqTimes(e).every((t) => t <= 1500 || t >= 3000), JSON.stringify(reqTimes(e)));
    check('10: back on at 3000 with the warning on: asked at 3000', reqTimes(e).some((t) => near(t, 3000)), JSON.stringify(reqTimes(e)));
  }

  // 11. a detection that goes off and on within the same second: one stop and one new request, no duplicate stop
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3000, { warn: [[1000, 3000]], at: { 1500: (x) => x.lever(0), 1550: (x) => x.lever(8) } });
    check('11: off and on again: exactly one stop, at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
    check('11: the gong is asked again at 1550', reqTimes(e).some((t) => near(t, 1550)), JSON.stringify(reqTimes(e)));
  }

  // 12. the warning ends while the detection is already off: no gong at all
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3000, { warn: [[1000, 2000]], at: { 500: (x) => x.lever(0) } });
    check('12: detection off before the warning: no gong, no stop', reqTimes(e).length === 0 && stopTimes(e).length === 0, JSON.stringify(e.out.gong));
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
