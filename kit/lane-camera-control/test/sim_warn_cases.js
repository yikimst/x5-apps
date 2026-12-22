'use strict';
// Warning sound cases with input as the car and the camera core give it:
//  - the core reports the warning only when it changes (core_real.cc: on_warn on each change, rise and fall)
//  - lane frames come at 10 Hz, the clock runs in 10 ms steps
//  - the expected times follow the app's rule (apps/lane_change_alert 0.1.104 .. 0.1.140, now in lane_camera_control.js)
//    the gong: asked at the start, then once a second while it lasts; stays on 1 s after the last warn 1; stops at once
//    when the side is gone (no lever, speed, adjacent lane, oncoming lane) or the detection is off.
const path = require('path');
const { LaneControl } = require(path.join(__dirname, '..', 'lane_camera_control.js'));

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) passed++; else failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + detail));
}
const near = (a, b, tol = 25) => Math.abs(a - b) <= tol;
const sameTimes = (arr, exp, tol = 25) => arr.length === exp.length && arr.every((t, i) => near(t, exp[i], tol));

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
  const out = { gong: [], check: [], speed: [] };
  const h = {};
  const signals = {
    watch: async (i, n, fields) => { Object.assign(h, fields); },
    proxy: async () => ({}),
    on: async (p, ev, fn) => { h[ev] = fn; },
    call: (p, method, args) => { out.gong.push({ t: clock.now(), method, args }); return Promise.resolve(); },
  };
  const native = {
    setCheck: (recv, side) => out.check.push({ t: clock.now(), recv, side }),
    setSpeed: (kmh) => out.speed.push({ t: clock.now(), kmh }),
  };
  const lc = new LaneControl({ signals, native, config: CONFIG,
    gateOn: opts.gateOn === undefined ? true : opts.gateOn,
    speedThreshold: opts.speedThreshold === undefined ? 15 : opts.speedThreshold,
    warnSound: opts.warnSound === undefined ? true : opts.warnSound,
    gongSound: 'CWA', clock, log: () => {} });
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

// the clock to 'end' in 10 ms steps; a lane frame every 100 ms; the warning as the core reports it (only on a change).
// o.warn: [from, to) intervals with the warning on; o.mute: [from, to) while asleep (the core is stopped, nothing reported);
// o.at: { ms: fn(env) } events at those times.
function play(env, end, o = {}) {
  const segs = o.warn || [];
  const at = o.at || {};
  let last = false;
  for (let t = 0; t <= end; t += 10) {
    env.clock.advance(t);
    if (at[t]) at[t](env);
    if (t % 100 === 0) env.frame();
    if (o.mute && t >= o.mute[0] && t < o.mute[1]) continue;
    if (o.mute && t === o.mute[1]) last = false;   // the core starts again: it reports from its own state
    const w = segs.some(([a, b]) => t >= a && t < b);
    if (w !== last) { last = w; env.lc.onWarn(w); }
  }
}

const reqTimes = (env) => env.out.gong.filter((g) => g.method === 'requestGong').map((g) => g.t);
const stopTimes = (env) => env.out.gong.filter((g) => g.method === 'stopGong').map((g) => g.t);

(async () => {
  // 0. no warning at all: nothing
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3000);
    check('0: no warning, no gong', reqTimes(e).length === 0 && stopTimes(e).length === 0, JSON.stringify(e.out.gong));
  }

  // 1. a long warning: asked at the rise, then once a second; stops 1 s after the fall
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 4500, { warn: [[1000, 3000]] });
    check('1: requests at 1000, 2000, 3000 (once a second)', sameTimes(reqTimes(e), [1000, 2000, 3000]), JSON.stringify(reqTimes(e)));
    check('1: stops 1 s after the fall (4000)', stopTimes(e).length === 1 && near(stopTimes(e)[0], 4000), JSON.stringify(stopTimes(e)));
  }

  // 2. a 0.2 s pulse still rings about 1 s after its fall
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 2500, { warn: [[1000, 1200]] });
    check('2: pulse: requests at 1000 and 2000', sameTimes(reqTimes(e), [1000, 2000]), JSON.stringify(reqTimes(e)));
    check('2: pulse: stops at 2200 (fall + 1 s)', stopTimes(e).length === 1 && near(stopTimes(e)[0], 2200), JSON.stringify(stopTimes(e)));
  }

  // 3. two pulses close together: one gong, stops 1 s after the last fall
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3500, { warn: [[1000, 1300], [1600, 1900]] });
    check('3: close pulses: requests at 1000 and 2000 only', sameTimes(reqTimes(e), [1000, 2000]), JSON.stringify(reqTimes(e)));
    check('3: close pulses: one stop, at 2900', stopTimes(e).length === 1 && near(stopTimes(e)[0], 2900), JSON.stringify(stopTimes(e)));
  }

  // 4. flapping warning (on 100 ms, off 100 ms, 2 s): one continuous gong, one stop at the end
  {
    const segs = [];
    for (let k = 0; k < 10; k++) segs.push([1000 + 200 * k, 1100 + 200 * k]);
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 4500, { warn: segs });
    check('4: flapping: requests at 1000, 2000, 3000', sameTimes(reqTimes(e), [1000, 2000, 3000]), JSON.stringify(reqTimes(e)));
    check('4: flapping: one stop, 1 s after the last fall (3900)', stopTimes(e).length === 1 && near(stopTimes(e)[0], 3900), JSON.stringify(stopTimes(e)));
  }

  // 5. the warning starts before the lever: the gong starts when the side is set
  {
    const e = await setup(); e.speed(30);
    play(e, 3500, { warn: [[1000, 3000]], at: { 1500: (x) => x.lever(8) } });
    // 0.1.58: a warning that was on before the turn side is set is not used for the gong
    check('5: lever after the warning: no request (the warning is not used)', reqTimes(e).length === 0, JSON.stringify(reqTimes(e)));
  }

  // 6. no turn lever: no gong, even with a warning
  {
    const e = await setup(); e.speed(30); e.lever(0);
    play(e, 3000, { warn: [[1000, 3000]] });
    check('6: no turn lever: no gong', reqTimes(e).length === 0 && stopTimes(e).length === 0, JSON.stringify(e.out.gong));
  }

  // 7. speed under the threshold (10 < 15): no gong
  {
    const e = await setup({ speedThreshold: 15 }); e.speed(10); e.lever(8);
    play(e, 3000, { warn: [[1000, 3000]] });
    check('7: speed 10 under threshold 15: no gong', reqTimes(e).length === 0, JSON.stringify(reqTimes(e)));
  }

  // 8. no speed signal yet: no gong
  {
    const e = await setup(); e.lever(8);
    play(e, 3000, { warn: [[1000, 3000]] });
    check('8: speed unknown: no gong', reqTimes(e).length === 0, JSON.stringify(reqTimes(e)));
  }

  // 9. speed drops under the threshold while ringing: stops at once, no more requests
  {
    const e = await setup({ speedThreshold: 15 }); e.speed(30); e.lever(8);
    play(e, 3500, { warn: [[1000, 3000]], at: { 1500: (x) => x.speed(5) } });
    check('9: speed drop: stops at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
    check('9: speed drop: no request after 1500', reqTimes(e).every((t) => t <= 1500), JSON.stringify(reqTimes(e)));
  }

  // 10. adjacent lane missing (probability 0.2) on the turn side: no gong
  {
    const e = await setup(); e.speed(30); e.lever(2); e.lanes(0.9, 0.2, false);
    play(e, 3000, { warn: [[1000, 3000]] });
    check('10: adjacent lane 0.2 on the turn side: no gong', reqTimes(e).length === 0, JSON.stringify(reqTimes(e)));
  }

  // 11. an oncoming lane appears on the turn side while ringing: stops at once
  {
    const e = await setup(); e.speed(30); e.lever(2);
    play(e, 3500, { warn: [[1000, 3000]], at: { 1500: (x) => x.lanes(0.9, 0.9, true) } });
    check('11: oncoming lane appears: stops at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
    check('11: oncoming lane appears: no request after 1500', reqTimes(e).every((t) => t <= 1500), JSON.stringify(reqTimes(e)));
  }

  // 12. warning sound off: no request; the gong state still ends 1 s after the fall (no endless timer)
  {
    const e = await setup({ warnSound: false }); e.speed(30); e.lever(8);
    play(e, 3500, { warn: [[1000, 2000]] });
    check('12: sound off: no requestGong', reqTimes(e).length === 0, JSON.stringify(reqTimes(e)));
    check('12: sound off: state stops at 3000 (fall + 1 s)', stopTimes(e).length === 1 && near(stopTimes(e)[0], 3000), JSON.stringify(stopTimes(e)));
  }

  // 13. gate off: the gong follows the lever at any speed
  {
    const e = await setup({ gateOn: false }); e.speed(0); e.lever(8);
    play(e, 2000, { warn: [[1000, 1500]] });
    check('13: gate off at 0 km/h: gong asked at 1000', reqTimes(e).length >= 1 && near(reqTimes(e)[0], 1000), JSON.stringify(reqTimes(e)));
  }

  // 14. short blink: the side is kept 3 s after the lever goes off; a warning after that gives no gong
  {
    const e = await setup(); e.speed(30); e.lever(4);
    play(e, 4500, { warn: [[1500, 1700], [4000, 4200]], at: { 500: (x) => x.lever(0) } });
    const r = reqTimes(e);
    check('14: blink hold: a warning at 1.5 s rings', r.length >= 1 && r[0] >= 1500 && r[0] < 1600, JSON.stringify(r));
    check('14: after the 3 s hold (3.5 s) a warning gives no gong', r.every((t) => t < 3500), JSON.stringify(r));
  }

  // 15. the lever moves to the other side while ringing: the check moves to the new side; the gong goes on
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 4500, { warn: [[1000, 3000]], at: { 1500: (x) => x.lever(2) } });
    check('15: new side: check on the right from 1500', e.out.check.some((c) => c.side === 'right' && c.recv && near(c.t, 1500)), JSON.stringify(e.out.check));
    // 0.1.58: the warning belongs to the side it came from: the gong stops at the change (1500), and the right side's check
    // does not ring for the left side's warning
    check('15: gong stops at the change (1500)', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
    check('15: no gong after the change (the old warning is ignored)', reqTimes(e).every((t) => t < 1500), JSON.stringify(reqTimes(e)));
  }

  // 16. the lever goes off while ringing: stops at once
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3000, { warn: [[1000, 3000]], at: { 1500: (x) => x.lever(0) } });
    check('16: lever off while ringing: stops at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
    check('16: no request after the lever is off', reqTimes(e).every((t) => t <= 1500), JSON.stringify(reqTimes(e)));
  }

  // 17. sleep while ringing: stops at once; the warning ended during the sleep is not kept after the wake
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3000, { warn: [[1000, 1800]], mute: [1500, 2000],
      at: { 1500: (x) => x.lc.deactivate(), 2000: (x) => x.lc.activate() } });
    check('17: sleep: stops at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
    check('17: after the wake no gong from a stale warning', reqTimes(e).every((t) => t < 1500), JSON.stringify(reqTimes(e)));
  }

  // 18. a warning during the sleep gives no gong
  {
    const e = await setup(); e.speed(30); e.lever(8);
    play(e, 3000, { warn: [[1600, 1800]], mute: [1500, 2000],
      at: { 1500: (x) => x.lc.deactivate(), 2000: (x) => x.lc.activate() } });
    check('18: warning during the sleep: no gong', reqTimes(e).length === 0, JSON.stringify(reqTimes(e)));
  }

  // 19. the threshold is lowered while ringing: the gong starts at once
  {
    const e = await setup({ speedThreshold: 30 }); e.speed(20); e.lever(8);
    play(e, 2500, { warn: [[1000, 2500]], at: { 1500: (x) => x.lc.applySetting('speedThreshold', 15) } });
    // 0.1.58: the warning from before the threshold was met is not used
    check('19: threshold lowered at 1500: no request (the warning is not used)', reqTimes(e).length === 0, JSON.stringify(reqTimes(e)));
  }

  // 20. (0.1.58) the user's case: a right-side warning, the lever moves to the left while it rings, no car on the left:
  //       no gong on the left (the old warning is ignored until it goes off at 2000)
  {
    const e = await setup(); e.speed(30); e.lever(2);
    play(e, 4000, { warn: [[1000, 2000]], at: { 1500: (x) => x.lever(8) } });
    check('20: right warning, lever to the left at 1500: gong stops at 1500', stopTimes(e).length === 1 && near(stopTimes(e)[0], 1500), JSON.stringify(stopTimes(e)));
    check('20: no gong for the left side from the right warning', reqTimes(e).every((t) => t < 1500), JSON.stringify(reqTimes(e)));
  }

  // 21. (0.1.58) after the old warning went off, a new warning on the new side rings again
  {
    const e = await setup(); e.speed(30); e.lever(2);
    play(e, 4000, { warn: [[1000, 2000], [2500, 2800]], at: { 1500: (x) => x.lever(8) } });
    check('21: new left warning at 2500 rings', reqTimes(e).some((t) => near(t, 2500)), JSON.stringify(reqTimes(e)));
    check('21: nothing from the old warning after 1500', reqTimes(e).every((t) => t < 1500 || t >= 2500), JSON.stringify(reqTimes(e)));
  }

  // 22. (0.1.58) the user's case with a gap: right warning, the right signal goes off at 1200 (still ringing), the left signal
  //       is on at 1500 while the old warning is still on: no gong for the left side
  {
    const e = await setup(); e.speed(30); e.lever(2);
    play(e, 3000, { warn: [[1000, 2000]], at: { 1200: (x) => x.lever(0), 1500: (x) => x.lever(8) } });
    check('22: no request for the left side after 1200 (the old warning)', reqTimes(e).every((t) => t < 1200), JSON.stringify(reqTimes(e)));
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
