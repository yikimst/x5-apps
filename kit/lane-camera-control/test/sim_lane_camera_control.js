'use strict';
// Simulation of lane_camera_control.js (event-driven) with a fake clock, fake car signals and a fake native binding.
const path = require('path');
const { LaneControl, decodeSpeed, decodeStalk, decodeLane } = require(path.join(__dirname, '..', 'lane_camera_control.js'));

let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + detail));
}

// ---- decoding (shapes as the app reads them) ----
check('speed raw 1920 -> 30 km/h', decodeSpeed([{ speedVehicleCentreOfGravity: 1920 }]) === 30, '');
check('speed 65535 -> null', decodeSpeed([{ speedVehicleCentreOfGravity: 65535 }]) === null, '');
check('stalk byte 0x08 read', decodeStalk([{ operationColumnStalks: 8 }]) === 8, '');
const lanes = [{ laneLeft: [{ lane_existence_probability: 0.9, laneType: 1 }], laneRight: [{ lane_existence_probability: 0.9, laneType: 3, lane_type_existence_probability: 0.8 }] }];
check('lane left: prob 0.9, not oncoming', JSON.stringify(decodeLane(lanes, 'laneLeft')) === '{"prob":0.9,"oncoming":false,"usable":true}', '');
check('lane right: oncoming type 3 with type prob 0.8', decodeLane(lanes, 'laneRight').oncoming === true, '');
{
  const usableOf = (t) => decodeLane([{ laneLeft: [{ lane_existence_probability: 0.9, laneType: t }], laneRight: [] }], 'laneLeft').usable;
  check('laneType 1 and 4 are usable', usableOf(1) === true && usableOf(4) === true, '');
  check('laneType 0, 2, 3, 255 are not usable', [0, 2, 3, 255].every((t) => usableOf(t) === false), '');
}

// ---- fake clock: timers run in time order when advance() passes them ----
function fakeClock() {
  let t = 0, seq = 0;
  const timers = [];
  return {
    now: () => t,
    setTimeout: (f, ms) => { const h = { id: ++seq, at: t + ms, f, dead: false }; timers.push(h); return h; },
    clearTimeout: (h) => { if (h) h.dead = true; },
    pending: () => timers.filter((x) => !x.dead).length,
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

function fakeSignals(clock, out) {
  const handlers = {};
  return {
    handlers,
    watch: async (iface, inst, fields) => { Object.assign(handlers, fields); },
    proxy: async () => ({}),
    on: async (p, ev, fn) => { handlers[ev] = fn; },
    call: (p, method, args) => { out.gong.push({ t: clock.now(), method, args }); return Promise.resolve(); },
  };
}

const CONFIG = { gong: { location: 0, identifier: 0, handle: 1 } };
const LEFT_LONG = 8, LEFT_SHORT = 4;

// runs a scenario: events are [time, fn(lc)], ends at end; returns what the car and the native part got, with times
async function scenario(opts, events, end) {
  const clock = fakeClock();
  const out = { gong: [], check: [], speed: [] };
  const sig = fakeSignals(clock, out);
  const native = {
    setCheck: (recv, side) => out.check.push({ t: clock.now(), recv, side }),
    setSpeed: (kmh) => out.speed.push({ t: clock.now(), kmh }),
  };
  const lc = new LaneControl(Object.assign({ signals: sig, native, config: CONFIG, clock, speedThreshold: 15, gongSound: 'CWA',
    gateOn: true, log: () => {} }, opts));
  await lc.start();
  // the signal calls go through the subscriptions, as the car makes them
  const at = (t, fn) => events.push([t, fn]);
  for (const [t, fn] of events.sort((a, b) => a[0] - b[0])) {
    clock.advance(t);
    fn(lc, sig);
  }
  clock.advance(end);
  return { out, lc, clock };
}

const GOOD = (lc) => { lc.onLanes(lanes); };
const speedRaw = (kmh) => [{ speedVehicleCentreOfGravity: Math.round(kmh / 0.015625) }];
const gongIs = (x, method) => x.method === method;
const gongList = (r) => r.out.gong.map((x) => [x.t, x.method]);

(async () => {
  // 1. left long blink, speed 30, warn 1 at 1 s and 2 s, warn 0 at 2.2 s
  {
    const r = await scenario({ warnSound: true, gongSound: 'CWA' }, [
      [0, (lc, sig) => { lc.onSpeed(speedRaw(30)); lc.onStalk([{ operationColumnStalks: LEFT_LONG }]); GOOD(lc); }],
      [1000, (lc) => lc.onWarn(true)],
      [2000, (lc) => lc.onWarn(true)],
      [2200, (lc) => lc.onWarn(false)],
    ], 5000);
    check('1 gong: requestGong at 1, 2 and 3 s, stopGong at 3.2 s (the fall at 2.2 s + 1 s latch)',
      JSON.stringify(gongList(r)) === JSON.stringify([[1000, 'requestGong'], [2000, 'requestGong'], [3000, 'requestGong'], [3200, 'stopGong']]),
      JSON.stringify(gongList(r)));
    check('1 gong args: CWA INTERMITTENT, stop with identifier and handle only',
      JSON.stringify(r.out.gong[0].args) === JSON.stringify({ location: 0, identifier: 0, handle: 1, duration: 'INTERMITTENT', type: 'CWA', distance: 0, angle: 0 }) &&
      JSON.stringify(r.out.gong[3].args) === JSON.stringify({ identifier: 0, handle: 1 }), '');
    check('1 native: set ends at 1 left (0 none first: the lever comes after the speed), speed 30 once', r.out.check[r.out.check.length - 1].side === 'left' && r.out.check.length === 2 &&
      JSON.stringify(r.out.speed) === JSON.stringify([{ t: 0, kmh: 30 }]), JSON.stringify(r.out));
    check('1 native: speed 30 once at 0 s', JSON.stringify(r.out.speed) === JSON.stringify([{ t: 0, kmh: 30 }]), JSON.stringify(r.out.speed));
    check('1 wakeups: the gong repeats (2 s, 3 s) and the latch end (3.2 s), nothing else', r.lc.wakeups === 3, 'wakeups ' + r.lc.wakeups);
  }
  // 2. blinker off while warning: the stop comes at once, not at the next second
  {
    const r = await scenario({ warnSound: true }, [
      [0, (lc) => { lc.onSpeed(speedRaw(30)); lc.onStalk([{ operationColumnStalks: LEFT_LONG }]); GOOD(lc); }],
      [1000, (lc) => lc.onWarn(true)],
      [2500, (lc) => lc.onStalk([{ operationColumnStalks: 0 }])],
    ], 4000);
    check('2 blinker off at 2.5 s: stopGong at 2.5 s (not 3 s)',
      JSON.stringify(gongList(r)) === JSON.stringify([[1000, 'requestGong'], [2000, 'requestGong'], [2500, 'stopGong']]),
      JSON.stringify(gongList(r)));
  }
  // 3. short blink: the side is held 3 s after the lever goes off; warn at 3 s, 3.5 s off
  {
    const r = await scenario({ warnSound: true }, [
      [0, (lc) => { lc.onSpeed(speedRaw(30)); lc.onStalk([{ operationColumnStalks: LEFT_SHORT }]); GOOD(lc); }],
      [2000, (lc) => lc.onStalk([{ operationColumnStalks: 0 }])],
      [3000, (lc) => lc.onWarn(true)],
      [3500, (lc) => lc.onWarn(false)],
    ], 6000);
    check('3 short blink hold: requestGong at 3 and 4 s, stopGong at 4.5 s (fall at 3.5 s + 1 s latch; hold still on)',
      JSON.stringify(gongList(r)) === JSON.stringify([[3000, 'requestGong'], [4000, 'requestGong'], [4500, 'stopGong']]), JSON.stringify(gongList(r)));
  }
  // 4. speed below 15: no check
  {
    const r = await scenario({ warnSound: true }, [
      [0, (lc) => { lc.onSpeed(speedRaw(10)); lc.onStalk([{ operationColumnStalks: LEFT_LONG }]); GOOD(lc); }],
      [1000, (lc) => lc.onWarn(true)],
    ], 3000);
    check('4 speed 10 km/h: nothing sent to the car', r.out.gong.length === 0, JSON.stringify(r.out.gong));
    check('4 speed 10 km/h: native set 0 left', JSON.stringify(r.out.check) === JSON.stringify([{ t: 0, recv: false, side: 'none' }]), JSON.stringify(r.out.check));
  }
  // 5. adjacent lane 0.2 and oncoming: no check
  {
    const low = [{ laneLeft: [{ lane_existence_probability: 0.2, laneType: 1 }], laneRight: [{ lane_existence_probability: 0.9, laneType: 1 }] }];
    const onc = [{ laneLeft: [{ lane_existence_probability: 0.9, laneType: 3 }], laneRight: [{ lane_existence_probability: 0.9, laneType: 1 }] }];
    const r1 = await scenario({ warnSound: true }, [
      [0, (lc) => { lc.onSpeed(speedRaw(30)); lc.onStalk([{ operationColumnStalks: LEFT_LONG }]); lc.onLanes(low); }],
      [1000, (lc) => lc.onWarn(true)],
    ], 3000);
    const r2 = await scenario({ warnSound: true }, [
      [0, (lc) => { lc.onSpeed(speedRaw(30)); lc.onStalk([{ operationColumnStalks: LEFT_LONG }]); lc.onLanes(onc); }],
      [1000, (lc) => lc.onWarn(true)],
    ], 3000);
    check('5 lane 0.2 on the turn side: no gong', r1.out.gong.length === 0, JSON.stringify(r1.out.gong));
    check('5 oncoming on the turn side: no gong', r2.out.gong.length === 0, JSON.stringify(r2.out.gong));
  }
  // 6. warnSound off: no requestGong; the stop still comes at the blinker end
  {
    const r = await scenario({ warnSound: false }, [
      [0, (lc) => { lc.onSpeed(speedRaw(30)); lc.onStalk([{ operationColumnStalks: LEFT_LONG }]); GOOD(lc); }],
      [1000, (lc) => lc.onWarn(true)],
      [2500, (lc) => lc.onStalk([{ operationColumnStalks: 0 }])],
    ], 4000);
    check('6 warnSound off: only the stop, at 2.5 s', JSON.stringify(gongList(r)) === JSON.stringify([[2500, 'stopGong']]), JSON.stringify(gongList(r)));
  }
  // 7. idle: no signal changes for 60 s, no timers, no wakeups
  {
    const r = await scenario({ warnSound: true }, [], 60000);
    check('7 idle 60 s: no calls, no wakeups', r.out.gong.length === 0 && r.out.check.length === 0 && r.out.speed.length === 0 && r.lc.wakeups === 0 && r.clock.pending() === 0,
      'wakeups ' + r.lc.wakeups + ' pending ' + r.clock.pending());
  }
  // 8. speed changes faster than 0.5 s: sent at once, then the latest value at 0.5 s
  {
    const ev = [];
    ev.push([0, (lc) => lc.onSpeed(speedRaw(30))]);
    for (let t = 100; t <= 400; t += 100) ev.push([t, (lc) => lc.onSpeed(speedRaw(t / 100 * 2 + 32))]);
    const r = await scenario({ warnSound: true }, ev, 1000);
    check('8 speed throttle: 30 at 0 s, latest (40) at 0.5 s',
      JSON.stringify(r.out.speed) === JSON.stringify([{ t: 0, kmh: 30 }, { t: 500, kmh: 40 }]), JSON.stringify(r.out.speed));
  }

  console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
  process.exit(failed ? 1 : 0);
})();
