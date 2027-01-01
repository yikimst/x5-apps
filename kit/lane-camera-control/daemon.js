'use strict';
// The daemon: the UI link, the settings file, and the car logic.
// Start: the saved settings file is read and the car logic starts from it. With no file (or an unreadable one) the
// daemon waits for the UI app's settings snapshot. Each snapshot or change from the UI is saved first, then the
// changed settings are applied one by one (unchanged ones are not applied again).
const path = require('path');
const cp = require('child_process');
const { serve } = require('./ui_link.js');
const { start } = require('./index.js');
const store = require('./settings_store.js');
const { readSettings, readChange, KEYS } = require('./settings.js');
const { watchSleep } = require('./sleep_watch.js');
const RING_MAX = 400;   // 0.1.28: the recent log lines kept for the developer log (the UI app sends them)
const VERSION = '0.1.63';

// the one-shot settings: applied on each time they come as true, then stored as false
const ONE_SHOT = ['clearModel', 'resetStatus'];

function createDaemon(opts) {
  if (!opts.settingsPath) throw new Error('settingsPath not given: the daemon keeps its settings file');
  const log = opts.log || (() => {});
  let link = null;
  let ctl = null;
  let starting = null;
  let current = null;   // the settings the daemon has saved and applied (normalized)
  let asleep = false;   // 0.1.11: from PrepareForSleep (true before a suspend, false after the resume)
  let sleepWatch = null;

  const emit = (msg) => { if (link) link.send(msg); };
  const ring = [];   // 0.1.28: the recent lines (time, text), sent with the developer log
  const logLine = (text) => {
    ring.push(new Date().toISOString() + ' ' + text);
    if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
    log(text);
    emit({ t: 'log', text });
  };
  // 0.1.29: the developer log is sent by the UI app (it has the uplink and the relay's token). The daemon only gives
  // its recent lines and the sidecar's last status to the UI, over the socket: {t:'logs', ev:'lines', lines, service}.
  function dumpLogs() {
    logLine('logs: the daemon log goes to the UI app');
    const st = ctl && ctl.lc ? ctl.lc.sidecar : null;
    const lines = ring.concat(st ? [new Date().toISOString() + ' sidecar status ' + JSON.stringify(st)] : []);
    emit({ t: 'logs', ev: 'lines', lines, service: 'lane-camera-control ' + VERSION });
    return true;
  }

  // 0.1.37: the signal library's configs (someipInterfaces/) are made at each start from the unit's catalog, the way
  // RideAni's daemon does it. The folder is the one the library reads: APP_ROOT = three levels above its file.
  function makeSomeip(signalsPath) {
    return new Promise((resolve) => {
      const catalog = process.env.LANE_CAMERA_CONTROL_CATALOG || '/etc/oap/someip/someip-interfaces.json';
      const out = path.join(path.resolve(path.dirname(signalsPath), '..', '..', '..'), 'someipInterfaces');
      cp.execFile(process.execPath, [path.join(__dirname, 'someip_gen.js'), catalog, path.join(__dirname, 'app.json'), out, path.join(__dirname, 'oapgen.js')],
        { timeout: 120000 }, (err, stdout, stderr) => {
          if (err) logLine('someip configs not made: ' + String(stderr || err.message).trim().slice(0, 300));
          else logLine(String(stdout).trim());
          resolve();
        });
    });
  }

  function startWith(settings) {
    current = settings;
    const gen = opts.signals ? Promise.resolve() : makeSomeip(opts.signalsPath);
    // 0.1.62: the head unit's power mode: 'sleep' (ignition off) does what PrepareForSleep does, 'on' the wake
    const onPower = (state) => (state === 'sleep' ? onSleep() : onWake());
    starting = gen.then(() => start({ native: opts.native, signals: opts.signals, signalsPath: opts.signalsPath, addonPath: opts.addonPath,
      modelRoot: opts.modelRoot, settings, emit, log: logLine, onPower }))
      .then((c) => { ctl = c; return true; })
      .catch((e) => { logLine('start failed: ' + e.message); starting = null; current = null; return false; });
    return starting;
  }

  // one place to save and apply: the file first, then only the changed settings
  function commit(next) {
    store.save(opts.settingsPath, next);
    const prev = current;
    current = next;
    for (const k of KEYS) {
      const changed = !prev || prev[k] !== next[k];
      if (ONE_SHOT.indexOf(k) >= 0) {
        if (next[k] === true) { ctl.change(k, true); current[k] = false; store.save(opts.settingsPath, current); }
        continue;
      }
      if (changed) ctl.change(k, next[k]);
    }
  }

  function onSnapshot(raw) {
    let next;
    try { next = readSettings(raw); } catch (e) { logLine('snapshot refused: ' + e.message); return false; }
    if (!ctl) {
      if (starting) return false;   // still starting from the file
      store.save(opts.settingsPath, next);
      logLine('settings saved; the car logic starts');
      startWith(next);
      return true;
    }
    // 0.1.24: the daemon's saved settings win. The UI's snapshot does not overwrite them; the UI gets the daemon's
    // settings back and shows them. A change from the UI (set) still goes through commit().
    logLine('snapshot kept out: the daemon keeps its saved settings');
    emit({ t: 'settings', settings: current });
    return true;
  }

  // 0.1.11: the sleep: the car side and the native part are released; the resume: they start again with the saved settings
  function onSleep() {
    if (asleep) return;
    asleep = true;
    link.pause();   // 0.1.24: first the socket: the sleep notice is queued and sent after the wake, not during the sleep
    logLine('sleep: the car side and the native part are released');
    if (ctl) ctl.sleep();
  }
  function onWake() {
    if (!asleep) return;
    asleep = false;
    logLine('wake: the car side and the native part start again');
    link.resume();
    if (ctl && current) ctl.wake(current);
  }

  function onSet(key, raw) {
    if (key === 'sendLogs') return dumpLogs();   // 0.1.29: a one-shot request from the UI app, not a setting
    const ch = readChange(key, raw);
    if (!ch) return false;
    if (!ctl) return false;
    const next = Object.assign({}, current, { [ch[0]]: ch[1] });
    commit(next);
    return true;
  }

  link = serve({ socketPath: opts.socketPath, onSnapshot, onSet });
  sleepWatch = (opts.watchSleep || watchSleep)({ onSleep, onWake, log: logLine });

  // at start: the saved file, if it reads
  let saved = null;
  try { saved = store.load(opts.settingsPath); } catch (e) { logLine('settings file not used: ' + e.message + ' (waiting for the UI app)'); }
  if (saved) { logLine('settings loaded from the file'); startWith(saved); }

  return {
    link,
    ctl: () => ctl,
    settings: () => current,
    // 0.1.52: each step runs even when an earlier one throws (the UI socket is closed in any case)
    close() {
      try { if (sleepWatch) sleepWatch.stop(); } catch (e) { logLine('close: sleep watch: ' + e.message); }
      try { if (ctl) ctl.stop(); } catch (e) { logLine('close: native stop: ' + e.message); }
      try { link.close(); } catch (e) { logLine('close: socket: ' + e.message); }
    },
  };
}

module.exports = { createDaemon };
