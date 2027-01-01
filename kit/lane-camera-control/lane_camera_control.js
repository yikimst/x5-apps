'use strict';
// lane-camera-control: the sidecar main thread in Node. Car signals come in; setCheck and setSpeed go to the native part;
// the warning gong goes to the car. Event-driven: nothing runs while no signal changes. Timers exist only while
// needed: the 1 s gong repeat (while the gong is on), the latch end, the turn hold end, and the 0.5 s speed limit.
// The native part (AVB input, decode, inference) is called through the native binding passed in; the same code runs in the simulation.

const { GongRule } = require('./gong_rule.js');

const SIG_VEH = 'de.bmw.infotainment.vehicle.Vehicle2';
const SIG_LIGHT = 'de.bmw.body.Light';
const SIG_LANES = 'de.bmw.environmentalmodel.Lanes';
const SIG_GONG = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';
const SIG_LIFECYCLE = 'de.bmw.infotainment.lifecycle.lifecycle.Lifecycle';
const SIG_LCI = 'de.bmw.environmentalmodel.LaneChangeInformation';
const SIG_ROAD = 'de.bmw.environmentalmodel.Road';
const SIG_LB = 'de.bmw.environmentalmodel.LaneBoundaries';
const EV_GONG = 'gongStatusChangeAndConfirmation';
const INST = '1';
const CAR_SPEED_KMH_PER_RAW = 0.015625;   // statusCarSpeed2 raw value -> km/h (as the app)
const SPEED_MIN_GAP_MS = 500;             // speed to the native part at most every 0.5 s (the latest value is sent)
const LANE_TYPE_MIN = 0.4;                // the app's ADJ_TYPE_MIN (lane type probability, not a setting)
const REPEAT_MS = 1000;                   // the gong request is sent again every second while it is on

// 0.1.62: the head unit's power mode (de.bmw.infotainment.lifecycle.lifecycle.Lifecycle powerStateDetailed). The table and
// powerState() are copied from idrive7-apps kit/runtime/condition.js (the same values, the same grouping).
const POWER = { SLEEP_MODE_ALL_OFF: 0, POWERDOWN_MODE_USER_OFF: 7, FLASH_MODE_USER_OFF: 8, SLEEPDELAY_MODE_USER_OFF: 9,
  RESET_MODE_USER_OFF: 15, SHUTDOWN_MODE_USER_OFF: 34, TEMPSHUTDOWN_USER_OFF: 47, COMMUNICATION_MODE_USER_OFF: 50,
  ICONIC_EXPERIENCE_MODE: 60, FETRAWE_USER_OFF: 70, FOND_LOCK: 80, WELCOME_SCREEN: 90, GOODBYE_SCREEN: 92,
  FULL_ON_USER_ON: 99, ENTERTAINMENT_MODE_USER_ON: 100 };
const POWER_ON = [60, 80, 90, 92, 99, 100];
const POWER_SLEEP = [POWER.SLEEPDELAY_MODE_USER_OFF, POWER.SLEEP_MODE_ALL_OFF, POWER.POWERDOWN_MODE_USER_OFF,
  POWER.SHUTDOWN_MODE_USER_OFF, POWER.TEMPSHUTDOWN_USER_OFF];
// a powerStateDetailed value -> 'on' (in use), 'sleep' (going to sleep), 'off' (other user-off modes), undefined (invalid)
function powerState(v) {
  const x = v && typeof v === 'object' ? (v.powerStateDetailed !== undefined ? v.powerStateDetailed : v.value) : v;
  const n = typeof x === 'number' ? x : POWER[x];
  if (typeof n !== 'number' || n === 255) return undefined;
  if (POWER_ON.includes(n)) return 'on';
  if (POWER_SLEEP.includes(n)) return 'sleep';
  return Object.keys(POWER).some((k) => POWER[k] === n) ? 'off' : undefined;
}

const defaultClock = {
  now: () => Date.now(),
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: (h) => clearTimeout(h),
};

// a field of a decoded struct by its catalog name (exact, else the key that ends with it); the same as the app's pk()
function pk(o, name) {
  if (!o || typeof o !== 'object') return undefined;
  if (name in o) return o[name];
  const k = Object.keys(o).find((key) => key.endsWith(name));
  return k ? o[k] : undefined;
}
const one = (v) => (Array.isArray(v) ? v[0] : v) || null;

function decodeSpeed(v) {
  const s = one(v) || {};
  const c = pk(s, 'speedVehicleCentreOfGravity');
  return typeof c === 'number' && c !== 65535 ? c * CAR_SPEED_KMH_PER_RAW : null;
}

function decodeStalk(v) {
  const o = one(v);
  const b = pk(o, 'operationColumnStalks');
  return typeof b === 'number' ? b : null;
}

// lane existence and oncoming flag of one side (laneLeft / laneRight), as the app's laneProb and laneOncoming
function decodeLane(v, name) {
  const l = one(pk(one(v), name));
  if (!l) return { prob: null, oncoming: false, usable: false };
  const prob = pk(l, 'lane_existence_probability');
  const lt = pk(l, 'laneType');
  const tp = pk(l, 'lane_type_existence_probability');
  let oncoming = lt === 3 || (typeof lt === 'string' && lt.indexOf('ONCOMING') >= 0);
  if (typeof tp === 'number' && tp < LANE_TYPE_MIN) oncoming = false;
  // 0.1.60: the side is checked only for a hard shoulder (1) or an ego-direction lane (4); other types (0, 2, 3, 255, none) are not
  const usable = lt === 1 || lt === 4 || (typeof lt === 'string' && (lt.indexOf('HARDSHOULDER') >= 0 || lt.indexOf('EGODIRECTION') >= 0));
  return { prob: typeof prob === 'number' ? prob : null, oncoming, usable: !!usable };
}

class LaneControl {
  // signals: { proxy(iface, inst), watch(iface, inst, fields), on(proxy, ev, fn), call(proxy, method, args, timeout) }
  // native:  { setCheck(receive, side), setSpeed(kmh) }
  // config:  { gong: { location, identifier, handle } }
  // opts:    { gongSound, speedThreshold, gateOn, warnSound, log, clock }
  constructor(opts) {
    this.signals = opts.signals;
    this.native = opts.native;
    this.config = opts.config;
    this.log = opts.log || (() => {});
    this.emit = opts.emit || (() => {});   // the state for the UI app (sent when it changes)
    this.lastState = '';
    this.clock = opts.clock || defaultClock;
    this.rule = new GongRule({ gateOn: opts.gateOn, speedThreshold: opts.speedThreshold, warnSound: opts.warnSound, gongType: opts.gongSound });
    this.gongP = null;
    this.car = { info: 0, fused: 0, lanes: 0, lanesDet: 0, bound: 0, power: null, gongStatus: 0, lastGongStatus: '' };
    this.onPower = opts.onPower || (() => {});   // 0.1.62: called with 'sleep' or 'on' (the daemon stops or starts the core)
    this.subs = null;        // 0.1.63: the handles of the car signals (all but the power mode), while subscribed
    this.subGen = 0;         // 0.1.63: counts the sleeps: a subscription that is still being made when one comes is released
    this.unreleased = [];    // 0.1.63: handles whose release did not finish; tried again at the next subscribe
    this.gongStats = { sent: 0, ok: 0, fail: 0, last: '', lastAt: 0, lastResult: '', lastMs: -1, reason: '' };
    this.sidecar = null;   // the native part's status (its JSON object), as it reports it
    this.camera = { status: 'na', error: '' };   // the AVI link (camera) status for the UI: na, err, wait, ok, lost
    this.lastSet = null;
    this.lastSpeedSent = undefined;
    this.lastSpeedAt = -Infinity;
    this.speedTimer = null;
    this.repeatTimer = null;
    this.holdTimer = null;
    this.wakeups = 0;   // timer firings (the number the simulation checks)
    this.active = true;   // 0.1.11: false while asleep
  }

  async start() {
    await this.subscribeCar(true);
  }

  // 0.1.63: the car signals (all but the power mode) are subscribed at the start and at each wake, and released at each sleep.
  // A release that did not finish is kept in this.unreleased and tried again here, before the new subscriptions.
  async subscribeCar(first) {
    const gen = ++this.subGen;
    const retry = this.unreleased;
    this.unreleased = [];
    for (const h of retry) await this.releaseHandle(h);
    if (this.subs) return;
    // 0.1.11: a car signal is used only while active (off during a sleep)
    const g = (fn) => (v) => { if (this.active) fn(v); };
    const subs = [];
    // a sleep during this subscribe: what was made so far is released, nothing more is made
    const stale = async () => {
      if (gen === this.subGen) return false;
      for (const h of subs) await this.releaseHandle(h);
      return true;
    };
    // 0.1.42: pollMs 2000: a car that holds its speed sends no change, so the speed is read again every 2 s (as kit/runtime/parked.js does)
    subs.push(await this.signals.watch(SIG_VEH, INST, { statusCarSpeed2: g((v) => this.onSpeed(v)) }, { pollMs: 2000 }));
    if (await stale()) return;
    subs.push(await this.signals.watch(SIG_LIGHT, INST, { IndicatorSteeringColumn: g((v) => this.onStalk(v)) }));
    if (await stale()) return;
    // 0.1.62: the power mode is subscribed once, at the start, and never released: while asleep its 'on' value must still
    // get through (the wake). Not in subs, so a sleep does not release it.
    if (first) await this.signals.watch(SIG_LIFECYCLE, 'Front', { powerStateDetailed: (v) => { this.car.power = JSON.stringify(v); this.publish(); this.onPowerState(v); } });
    const lci = await this.signals.proxy(SIG_LCI, INST);
    subs.push(lci);
    subs.push(await this.signals.on(lci, 'laneChange', g(() => this.carHit('info'))));
    if (await stale()) return;
    const road = await this.signals.proxy(SIG_ROAD, INST);
    subs.push(road);
    subs.push(await this.signals.on(road, 'LaneChangeFused', g(() => this.carHit('fused'))));
    if (await stale()) return;
    const lp = await this.signals.proxy(SIG_LANES, INST);
    subs.push(lp);
    subs.push(await this.signals.on(lp, 'LaneChange', g(() => this.carHit('lanes'))));
    subs.push(await this.signals.on(lp, 'LanesDetection', g((v) => { this.carHit('lanesDet'); this.onLanes(v); })));
    if (await stale()) return;
    const lb = await this.signals.proxy(SIG_LB, INST);
    subs.push(lb);
    subs.push(await this.signals.on(lb, 'LaneChange', g(() => this.carHit('bound'))));
    if (await stale()) return;
    this.gongP = await this.signals.proxy(SIG_GONG, INST);
    subs.push(this.gongP);
    if (await stale()) return;
    subs.push(await this.signals.on(this.gongP, EV_GONG, g((v) => {
      this.car.gongStatus++;
      this.car.lastGongStatus = JSON.stringify(v).slice(0, 100);
      this.publish();
    })));
    if (await stale()) return;
    this.subs = subs;
  }

  // 0.1.63: the sleep: the car signals are released. The on-callbacks are cut at once (the bridge drops them), then the
  // watches and proxies are shut down. Call it after deactivate(): the gong is stopped with the gong proxy, which goes here.
  releaseCar() {
    this.subGen++;   // a subscribe still in progress releases what it made
    const retry = this.unreleased;   // a release kept from before is tried again here too
    this.unreleased = [];
    retry.forEach((h) => this.releaseHandle(h));
    const subs = this.subs || [];
    this.subs = null;
    this.gongP = null;
    const ons = subs.filter((h) => h && h.kind === 'on');
    const others = subs.filter((h) => !(h && h.kind === 'on'));
    ons.concat(others).forEach((h) => this.releaseHandle(h));
  }

  // one handle released; a release that did not finish is kept for the next subscribe
  releaseHandle(h) {
    if (!h || !this.signals || typeof this.signals.release !== 'function') return Promise.resolve(true);
    let p;
    try { p = Promise.resolve(this.signals.release(h)); } catch (e) { p = Promise.resolve(false); }
    return p.then((ok) => { if (ok === false) this.unreleased.push(h); return ok; },
        () => { this.unreleased.push(h); return false; });
  }

  // 0.1.11: the sleep (PrepareForSleep true): the timers stop, a gong that is on is stopped, the car signals are ignored
  deactivate() {
    this.active = false;
    this.rule.resetWarn();
    for (const t of ['speedTimer', 'repeatTimer', 'holdTimer']) {
      if (this[t]) { this.clock.clearTimeout(this[t]); this[t] = null; }
    }
    if (this.rule.gongOn) { this.gong({ method: 'stopGong' }); this.rule.gongOn = false; }
    this.publish();
  }

  // 0.1.11: the resume: the car signals are used again; the check and the speed go to the native part once more
  activate() {
    this.active = true;
    this.lastSet = null;
    this.lastSpeedSent = undefined;
    this.sendSpeed();
    this.update();
  }

  carHit(name) { this.car[name]++; this.publish(); }

  // 0.1.62: 'sleep' (the ignition is off, the head unit goes to sleep) and 'on' (in use again) reach the daemon; the other
  // user-off modes (8, 15, 50, 70) do not stop the core, since the car may still be on
  onPowerState(v) {
    const state = powerState(v);
    if (state === 'sleep' || state === 'on') this.onPower(state);
  }

  // the native part's status (sidecar fields: state, recv, analyse, phase, map, score, warn, camera, analysis, input, decoder, model)
  onNativeStatus(obj) {
    this.sidecar = obj;
    // 0.1.47: the camera's changes are logged (only the change, not every status)
    const camKey = (obj.camera || 'na') + '|' + (obj.camera_error || '');
    if (camKey !== this.lastCamKey) {
      this.lastCamKey = camKey;
      this.log('camera: ' + (obj.camera || 'na') + (obj.camera_error ? ' (' + obj.camera_error + ')' : ''));
    }
    this.camera = { status: obj.camera || 'na', error: obj.camera_error || '' };
    this.publish();
  }

  onSpeed(v) {
    const kmh = decodeSpeed(v);
    if (!this.speedSeen && kmh !== null && this.log) { this.speedSeen = true; this.log('car speed: first value ' + kmh.toFixed(1) + ' km/h'); }
    this.rule.setSpeed(kmh);
    this.sendSpeed();
    this.update();
  }

  onStalk(v) {
    this.rule.setLever(decodeStalk(v), this.clock.now());
    this.update();
  }

  onLanes(v) {
    const l = decodeLane(v, 'laneLeft');
    const r = decodeLane(v, 'laneRight');
    // 0.1.49: the lane data while the turn signal is on (the side check is in play), logged when it changes
    // (probabilities to one decimal, so the line does not repeat for every small change)
    // 0.1.54: the probability values are no longer logged (too many lines); the decision is unchanged
    const p = (x) => (x === null ? 'no data' : x.toFixed(1));
    this.rule.setLanes(l.prob, r.prob, l.oncoming, r.oncoming, l.usable, r.usable);
    this.update();
  }

  // one setting from the UI app (after readChange): the rule's values change at once
  applySetting(key, v) {
    switch (key) {
      case 'speedThreshold': this.rule.speedThreshold = v; break;
      case 'gateLane': this.rule.setGate(v); break;
      case 'warnSound': this.rule.setWarnSound(v); break;
      case 'gongSound': this.rule.gongType = v; break;
      default: return false;   // the native settings are applied by index.js
    }
    this.update();
    return true;
  }

  // the native part's warn result (true while a side vehicle is seen)
  onWarn(warn) {
    if (!this.active) return;   // 0.1.25: asleep: the native part is released, a late status line is not used
    const now = this.clock.now();
    const was = this.rule.warn;
    this.rule.setWarn(warn === true, now);
    if (this.rule.warn && !was) this.update();   // a new warning: at once
    else this.scheduleRepeat();                  // the latch end moves or the warning ends: the timer only
  }

  // evaluates everything at this moment; sends only what changed
  update() {
    const now = this.clock.now();
    this.rule.updateTurn(now);
    this.sendCheckIfChanged();
    for (const a of this.rule.tick(now)) this.gong(a);
    this.scheduleHold();
    this.scheduleRepeat();
    this.publish();
  }

  // the state the UI app shows: sent only when it changes
  publish() {
    const st = {
      t: 'state',
      receive: this.rule.wantReceive(),
      side: this.rule.side(),
      speed: this.rule.speed,
      warn: this.rule.warn,
      gongOn: this.rule.gongOn,
      car: this.car,
      gong: this.gongStats,
      sidecar: this.sidecar,
      camera: this.camera,
      // 0.1.15: what the UI's Lane Warning page draws (the lever side and the lane data), so the UI reads no car signal
      lever: this.rule.turnShown,
      lanes: {
        pl: this.rule.lanes.laneLeft, pr: this.rule.lanes.laneRight,
        ocl: this.rule.oncoming.laneLeft, ocr: this.rule.oncoming.laneRight,
      },
    };
    const key = JSON.stringify(Object.assign({}, st));
    if (key === this.lastState) return;
    this.lastState = key;
    this.emit(st);
  }

  sendCheckIfChanged() {
    const recv = this.rule.wantReceive();
    const side = this.rule.side();
    const key = (recv ? 1 : 0) + ' ' + side;
    if (key !== this.lastSet) {
      // 0.1.61: no log line for a change of receive or side (it flipped around 10 km/h and filled the log)
      this.lastSet = key;
      this.native.setCheck(recv, side);
    }
  }

  // the speed to the native part: at once when the gap allows, else one timer for the latest value
  sendSpeed() {
    const now = this.clock.now();
    const kmh = this.rule.speed;
    if (kmh === this.lastSpeedSent) return;
    if (now - this.lastSpeedAt >= SPEED_MIN_GAP_MS) {
      this.lastSpeedAt = now;
      this.lastSpeedSent = kmh;
      this.native.setSpeed(kmh);
      return;
    }
    if (!this.speedTimer) {
      const wait = SPEED_MIN_GAP_MS - (now - this.lastSpeedAt);
      this.speedTimer = this.clock.setTimeout(() => {
        this.wakeups++;
        this.speedTimer = null;
        this.lastSpeedAt = this.clock.now();
        this.lastSpeedSent = this.rule.speed;
        this.native.setSpeed(this.rule.speed);
      }, wait);
    }
  }

  // the 1 s gong repeat while the gong is on, cut short at the latch end
  scheduleRepeat() {
    if (this.repeatTimer) { this.clock.clearTimeout(this.repeatTimer); this.repeatTimer = null; }
    if (!this.rule.gongOn) return;
    const now = this.clock.now();
    // 0.1.25: the next gong request is due one second after the last one (not one second after this call)
    // with the sound off no request is sent: the timer still runs once a second, so the stop comes at the latch end
    const due = this.rule.warnSound ? this.rule.lastReqAt + REPEAT_MS : now + REPEAT_MS;
    let wait = Math.max(0, due - now);
    if (this.rule.latchUntil > now) wait = Math.min(wait, this.rule.latchUntil - now);
    this.repeatTimer = this.clock.setTimeout(() => {
      this.wakeups++;
      this.repeatTimer = null;
      this.update();
    }, wait);
  }

  // the turn hold end: a short blink keeps its side for 3 s after the lever goes off
  scheduleHold() {
    if (this.holdTimer) { this.clock.clearTimeout(this.holdTimer); this.holdTimer = null; }
    const now = this.clock.now();
    if (!this.rule.turnHoldSide || this.rule.turnHoldUntil <= now) return;
    this.holdTimer = this.clock.setTimeout(() => {
      this.wakeups++;
      this.holdTimer = null;
      this.update();
    }, this.rule.turnHoldUntil - now);
  }

  gong(a) {
    const g = this.config.gong;
    let args;
    if (a.method === 'requestGong') {
      args = { location: g.location, identifier: g.identifier, handle: g.handle, duration: a.duration, type: a.type, distance: 0, angle: 0 };
    } else {
      args = { identifier: g.identifier, handle: g.handle };
    }
    const st = this.gongStats;
    const at = this.clock.now();
    st.sent++;
    st.last = a.method + (a.type ? ' ' + a.type : '');
    st.lastAt = at;
    st.lastResult = 'waiting for the car';
    st.lastMs = -1;
    // 0.1.63: no gong proxy while asleep or before the subscribe: refused here, the bridge is not called with no proxy
    if (!this.gongP) { st.fail++; st.lastResult = 'REFUSED'; st.lastMs = 0; st.reason = 'no gong proxy (asleep or not subscribed)'; this.publish(); return Promise.resolve(); }
    let p;
    try { p = Promise.resolve(this.signals.call(this.gongP, a.method, args, 5000)); } catch (e) { p = Promise.reject(e); }   // sent at once
    return p.then(() => { st.ok++; st.lastResult = 'accepted'; st.lastMs = this.clock.now() - at; st.reason = ''; this.publish(); },
        (e) => { st.fail++; st.lastResult = 'REFUSED'; st.lastMs = this.clock.now() - at; st.reason = String(e && e.message || e).slice(0, 180); this.log('gong REFUSED ' + a.method + ': ' + st.reason); this.publish(); });
  }
}

module.exports = { LaneControl, decodeSpeed, decodeStalk, decodeLane };
