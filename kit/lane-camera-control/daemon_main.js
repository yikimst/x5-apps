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
const SIGNALS_LIB = process.env.LANE_CAMERA_CONTROL_SIGNALS || '/var/opt/mgu-runtime/current/signals.js';

const log = (text) => console.log(new Date().toISOString() + ' ' + text);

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
