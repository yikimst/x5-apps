'use strict';
// lane-camera-control entry: car signals (signal library), the native addon (camera, decode, inference) and LaneControl.
// The settings come from the UI app as its snapshot, and each change from it is applied as it is (settings.js).
// 0.1.11: sleep() and wake() (PrepareForSleep from the daemon): the car side and the native part are released and started again.
const path = require('path');
const { LaneControl } = require('./lane_camera_control.js');
const { createSignalsAdapter } = require('./signals_adapter.js');
const { readSettings, readChange } = require('./settings.js');
const config = require('./config.json');

// the model directory of a runtime (config.runtimes under the car's model root), loaded through the native addon
function loadRuntime(native, root, runtime, log) {
  const r = config.runtimes[runtime];
  if (!r) return false;
  const ok = native.setModel(path.join(root, r.dir), r.engine);
  // 0.1.46: the success is logged too (before, only a failure was)
  log(ok ? 'runtime ' + runtime + ' loaded: ' + r.dir + ' (' + r.engine + ')' : 'runtime ' + runtime + ' NOT loaded (the previous model is kept)');
  return ok;
}

// 0.1.36: the native core is one per process; a start that failed after init leaves it up
let coreUp = false;

function start(opts) {
  if (!opts.settings) return Promise.reject(new Error('settings not given: the UI app sends its settings snapshot first'));
  if (!opts.modelRoot) return Promise.reject(new Error('modelRoot not given: the car\'s model directory root'));
  const log = opts.log || (() => {});
  const native = opts.native || require(opts.addonPath || path.join(__dirname, 'native', 'build', 'lane_native.node'));
  // 0.1.39: the library runs in a child on the car's /usr/bin/node (signals_bridge.js), not in this process
  const signals = opts.signals || require('./signals_bridge.js').sharedBridge({ libPath: opts.signalsPath, log: log });
  const s = readSettings(opts.settings);
  const root = opts.modelRoot;
  const lc = new LaneControl({
    emit: opts.emit,
    signals,
    native: { setCheck: (r, side) => native.setCheck(r, side), setSpeed: (k) => native.setSpeed(k) },
    config,
    warnSound: s.warnSound,
    gongSound: s.gongSound,
    gateOn: s.gateLane,
    speedThreshold: s.speedThreshold,
    onPower: (state) => { if (opts.onPower) opts.onPower(state); },   // 0.1.62
    log,
  });
  let asleep = false;

  // the native callbacks and the core. The addon clears both on stop(), so a wake sets them again.
  function attach() {
    native.onWarn((w) => lc.onWarn(w));
    if (native.onLog) native.onLog((text) => log(text));   // 0.1.48: the core's own log lines
    native.onStatus((text) => { try { lc.onNativeStatus(JSON.parse(text)); } catch (e) { log('native status not JSON: ' + e.message); } });
  }
  function initCore(settings) {
    // 0.1.36: a start that failed after the core came up leaves it running; stop it first so the next start can init
    native.init({ modelDir: path.join(root, config.runtimes[settings.detectRuntime].dir), engine: config.runtimes[settings.detectRuntime].engine, camera: config.camera });
    log('core started: runtime ' + settings.detectRuntime + ' (' + config.runtimes[settings.detectRuntime].dir + ', ' + config.runtimes[settings.detectRuntime].engine + ')');
    coreUp = true;
    native.setOptions({ sampleFps: settings.sampleFps });
  }

  // stop before attach: the addon's stop() clears the callbacks that attach() sets
  if (coreUp) { try { native.stop(); } catch (e) { /* already down */ } }
  attach();
  initCore(s);

  const ctl = {
    lc, native,
    // one setting from the UI app, applied as it is (nothing while asleep: the daemon saves it and wake() applies it)
    change(key, raw) {
      if (asleep) return false;
      const ch = readChange(key, raw);
      if (!ch) return false;
      const [k, v] = ch;
      if (k === 'detectRuntime') return loadRuntime(native, root, v, log);
      if (k === 'sampleFps') { native.setOptions({ sampleFps: v }); s[k] = v; return true; }
      if (k === 'clearModel') { if (v) { loadRuntime(native, root, 'ov-int8', log); } return true; }   // one-shot: back to the default runtime
      if (k === 'resetStatus') return true;   // the status counters live in the UI app
      return lc.applySetting(k, v);
    },
    // PrepareForSleep true: the core is stopped (camera, decoder, model) and the car side goes quiet
    sleep() {
      if (asleep) return;
      asleep = true;
      lc.deactivate();
      lc.releaseCar();   // 0.1.63: the car signals are released (after deactivate: the gong is stopped with its proxy)
      try { native.stop(); } catch (e) { log('sleep: native stop failed: ' + e.message); }   // 0.1.51: never ends the daemon
      coreUp = false;
    },
    // PrepareForSleep false: the core starts again with the settings given, and the car side is used again
    wake(settings) {
      if (!asleep) return;
      asleep = false;
      s.detectRuntime = settings.detectRuntime;
      s.sampleFps = settings.sampleFps;
      try {
        attach();
        initCore(settings);
      } catch (e) {
        log('wake: native part not started: ' + e.message);
      }
      lc.applySetting('speedThreshold', settings.speedThreshold);
      lc.applySetting('gateLane', settings.gateLane);
      lc.applySetting('warnSound', settings.warnSound);
      lc.applySetting('gongSound', settings.gongSound);
      // 0.1.63: the car signals are subscribed again, then the car side is active (not if a sleep came meanwhile)
      lc.subscribeCar().then(() => { if (!asleep) lc.activate(); },
          (e) => log('wake: car signals not started: ' + e.message));
    },
    stop: () => native.stop(),
  };
  return lc.start().then(() => ctl);
}

module.exports = { start };
