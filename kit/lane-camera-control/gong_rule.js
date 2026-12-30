'use strict';
// lane-camera-control: the warning gong rule, the same decisions as the lane_change_alert app's rule
// (turn hold 0.1.84, lane check 0.1.86, speed/lane gate 0.1.93, warn latch 0.1.123, 1 s tick).
// Pure logic: no sockets, no SOME/IP, no clock. The caller gives the time and the inputs.

const TURN_HOLD_MS = 3000;      // a short lever blink keeps its side this long after the lever goes off
const WARN_LATCH_MS = 1000;     // a warn 1 from the sidecar keeps the gong on at least this long
const WARN_REPEAT_MS = 1000;    // the gong request is sent again this often while the warning lasts
const ADJ_LANE_MIN = 0.4;       // adjacent lane existence probability below this: no check on that side

// operationColumnStalks byte -> turn lever state (0x08 left, 0x04 left short, 0x02 right, 0x01 right short)
function leverInfo(stalk) {
  if (typeof stalk !== 'number') return null;
  if (stalk & 0x08) return { side: 'left', short: false };
  if (stalk & 0x04) return { side: 'left', short: true };
  if (stalk & 0x02) return { side: 'right', short: false };
  if (stalk & 0x01) return { side: 'right', short: true };
  return null;
}

class GongRule {
  constructor(opts) {
    opts = opts || {};
    this.gateOn = opts.gateOn !== false;
    this.speedThreshold = opts.speedThreshold;   // the setting (speedThreshold), always passed in by index.js
    this.warnSound = opts.warnSound === true;
    this.gongType = opts.gongType;   // the setting (gongSound), always passed in by index.js
    this.turnShown = null;
    this.turnHoldSide = null;
    this.turnHoldUntil = 0;
    this.turnPrev = null;
    this.speed = null;          // km/h, null when unknown
    this.lanes = { laneLeft: null, laneRight: null };      // existence probability, null when no data
    this.oncoming = { laneLeft: false, laneRight: false };
    this.usable = { laneLeft: true, laneRight: true };   // 0.1.60: the lane type is 1 or 4 (false: this side is not checked)
    this.warn = false;          // sidecar status field 8
    this.nativeWarn = false;    // 0.1.58: the native warn as it reported it
    this.stale = false;         // 0.1.58: the native warn is from before a change of the turn side: not used until it goes off
    this.latchUntil = 0;
    this.latchSide = 'none';
    this.gongOn = false;
    this.lastReqAt = -Infinity;   // 0.1.25: when the gong was last asked (a request is sent at the start, then once a second)
  }

  setLever(stalk, now) { this.lever = leverInfo(stalk); this.updateTurn(now); }

  // turn side with the hold after a short blink (0.1.84)
  updateTurn(now) {
    const l = this.lever;
    let side;
    if (l) {
      side = l.side;
      this.turnHoldSide = null;
      this.turnPrev = l;
    } else {
      if (this.turnPrev && this.turnPrev.short) {
        this.turnHoldSide = this.turnPrev.side;
        this.turnHoldUntil = now + TURN_HOLD_MS;
      }
      this.turnPrev = null;
      if (this.turnHoldSide && now < this.turnHoldUntil) side = this.turnHoldSide;
      else { this.turnHoldSide = null; side = null; }
    }
    this.turnShown = side;
  }

  setSpeed(kmh) { this.speed = typeof kmh === 'number' ? kmh : null; }
  setLanes(laneLeft, laneRight, oncomingLeft, oncomingRight, usableLeft, usableRight) {
    this.lanes = { laneLeft, laneRight };
    this.oncoming = { laneLeft: !!oncomingLeft, laneRight: !!oncomingRight };
    this.usable = { laneLeft: usableLeft !== false, laneRight: usableRight !== false };
  }
  setGate(on) { this.gateOn = on !== false; }
  setWarnSound(on) { this.warnSound = on === true; }

  // sidecar status field 8. The core reports a change only. The app's rule: the gong stays on WARN_LATCH_MS after the
  // last warn 1 sample. The status lines carry the score, so the app saw warn 1 for the whole warning; here each report
  // (rise or fall) refreshes the latch, so the last warn 1 is the fall and the gong ends WARN_LATCH_MS after it.
  setWarn(v, now) {
    const on = v === true;
    this.nativeWarn = on;
    // 0.1.58: a warning that was on when the turn side changed (off, or the other side) is not used for the gong
    if (this.stale) {
      if (!on) this.stale = false;
      this.warn = false;
      return;
    }
    this.warn = on;
    this.latchUntil = now + WARN_LATCH_MS;
  }

  // 0.1.26: the native part was released (sleep): its warn state is unknown until it reports again
  resetWarn() { this.warn = false; this.latchUntil = 0; this.nativeWarn = false; this.stale = false; }   // 0.1.58: the native state too

  wantReceive() {
    return !this.gateOn || (this.speed !== null && this.speed >= this.speedThreshold);
  }

  // the side the sidecar is asked to check now
  side() {
    if (!this.gateOn) return this.turnShown || 'none';
    if (!this.wantReceive() || !this.turnShown) return 'none';
    const key = this.turnShown === 'left' ? 'laneLeft' : 'laneRight';
    const p = this.lanes[key];
    if (typeof p === 'number' && p < ADJ_LANE_MIN) return 'none';
    if (this.oncoming[key]) return 'none';
    if (!this.usable[key]) return 'none';
    return this.turnShown;
  }

  // one 1 s tick: returns the car calls to make: { method, type? } list
  tick(now) {
    const actions = [];
    const sideNow = this.side();
    const on = sideNow !== 'none';
    if (sideNow !== this.latchSide) {
      this.latchUntil = 0;
      this.latchSide = sideNow;
      // 0.1.58: any change of the turn side (off, or the other side) ends the warning for the gong: the native warn that is
      // still on is not used until it goes off (its hit hold is per pair, not per side)
      this.warn = false;
      this.stale = this.nativeWarn;
    }
    const warnNow = this.warn || now < this.latchUntil;
    if (on && warnNow) {
      // 0.1.25: asked at the start, then once a second while it lasts (not on every frame or status line).
      // The app sends requestGong only when warnSound is on; gongOn is set either way (as in the app).
      const due = !this.gongOn || now - this.lastReqAt >= WARN_REPEAT_MS;
      if (due && this.warnSound) {
        actions.push({ method: 'requestGong', type: this.gongType, duration: 'INTERMITTENT' });
        this.lastReqAt = now;
      }
      this.gongOn = true;
    } else if (this.gongOn) {
      this.gongOn = false;
      actions.push({ method: 'stopGong' });
    }
    return actions;
  }
}

module.exports = { GongRule, leverInfo, TURN_HOLD_MS, WARN_LATCH_MS, ADJ_LANE_MIN };
