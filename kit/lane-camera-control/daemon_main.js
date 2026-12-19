#!/usr/bin/env node
'use strict';
// 0.1.16: the car's entry point of the lane-camera-control daemon, started by systemd (systemd/lane-camera-control.service, as rideani-d).
// The paths are the car's: the UI socket in the unit's RuntimeDirectory, the settings in the state folder, the model root
// of lane-camera-sidecar, and the signal library of the runtime (LANE_CAMERA_CONTROL_SIGNALS, to confirm on the car).
const fs = require('fs');
const path = require('path');
const { createDaemon } = require('./daemon.js');

const SOCK = process.env.LANE_CAMERA_CONTROL_SOCK || '/run/lane-camera-control/ui.sock';
const STATE = process.env.LANE_CAMERA_CONTROL_STATE || '/var/opt/lane-camera-control/state';
const MODEL_ROOT = process.env.LANE_CAMERA_CONTROL_MODEL_ROOT || '/var/opt/lane-camera-control/current/lane-camera-control';
// 0.1.35: the signal library is the kit's own runtime/signals.js (the same copy RideAni uses), not the car's mgu-runtime.
const SIGNALS_LIB = process.env.LANE_CAMERA_CONTROL_SIGNALS || path.join(__dirname, 'runtime', 'signals.js');

// 0.1.33: the same lines also go to a file the UI app reads for "Send logs to the developer" (kept even when the daemon
// is down). /run/lane-camera-control is the unit's RuntimeDirectory (0755), so the file is readable by the UI app.
const LOG_FILE = process.env.LANE_CAMERA_CONTROL_LOG || '/run/lane-camera-control/daemon.log';
const LOG_MAX = 200 * 1024;
function fileLog(line) {
  try {
    fs.appendFileSync(LOG_FILE, line + '\n', { mode: 0o644 });
    if (fs.statSync(LOG_FILE).size > LOG_MAX) {
      const t = fs.readFileSync(LOG_FILE, 'utf8');
      fs.writeFileSync(LOG_FILE, t.slice(-Math.floor(LOG_MAX / 2)));
    }
  } catch (e) { /* the log file is best effort */ }
}
const log = (text) => { const line = new Date().toISOString() + ' ' + text; console.log(line); fileLog(line); };
process.on('uncaughtException', (e) => { log('uncaught exception: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
process.on('unhandledRejection', (e) => { log('unhandled rejection: ' + (e && e.stack ? e.stack : e)); });
log('lane-camera-control daemon process ' + process.pid + ' starting, log file ' + LOG_FILE);

fs.mkdirSync(STATE, { recursive: true });
const d = createDaemon({
  socketPath: SOCK,
  signalsPath: SIGNALS_LIB,
  modelRoot: MODEL_ROOT,
  settingsPath: path.join(STATE, 'settings.json'),
  log,
});
log('lane-camera-control daemon started: socket ' + SOCK + ', model root ' + MODEL_ROOT);

// SIGTERM (systemd stop): the native part and the socket are closed, then the process ends (the unit allows 3 s)
let closing = false;
function shutdown(sig) {
  if (closing) return;
  closing = true;
  log('lane-camera-control daemon: ' + sig + ', closing');
  try { d.close(); } catch (e) { log('close failed: ' + e.message); }
  setTimeout(() => process.exit(0), 500);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
