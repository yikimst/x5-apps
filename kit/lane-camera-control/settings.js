'use strict';
// The UI app's settings, read exactly as apps/lane_change_alert/main.js reads them (the same steps, fallbacks and
// checks). The UI app sends the values; the daemon applies these results and nothing else.
const SPEED_STEPS = [10, 15, 20, 25, 30, 35, 40];   // main.js speedThreshold()
const FPS_STEPS = [5, 4, 3, 2];                      // main.js sendSampleFps()
const RUNTIMES = ['ncnn-int8', 'ov-fp32', 'ov-int8'];   // main.js sendDetectRuntime()

const READ = {
  speedThreshold: (raw) => { const v = Number(raw); return SPEED_STEPS.indexOf(v) >= 0 ? v : 15; },
  gateLane: (raw) => raw !== false,                    // main.js gateOn()
  sampleFps: (raw) => { const f = Number(raw); return FPS_STEPS.indexOf(f) >= 0 ? f : 3; },
  detectRuntime: (raw) => { const m = String(raw || 'ov-int8'); return RUNTIMES.indexOf(m) >= 0 ? m : 'ov-int8'; },
  warnSound: (raw) => raw === true,                    // main.js gongRequest(): settings.get('warnSound') !== true
  gongSound: (raw) => raw || 'CWA',                    // main.js gongType()
  clearModel: (raw) => raw === true,                   // one-shot: main.js settings.onChange
  resetStatus: (raw) => !!raw,                         // one-shot: main.js settings.onChange
};

const KEYS = Object.keys(READ);

// the UI app's full snapshot -> the values the daemon uses; unknown keys are ignored
function readSettings(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('settings: the UI app sent no settings');
  const out = {};
  for (const k of KEYS) out[k] = READ[k](raw[k]);
  return out;
}

// one change from the UI app: returns [key, value] or null when the key is not one of the settings
function readChange(key, raw) {
  if (KEYS.indexOf(key) < 0) return null;
  return [key, READ[key](raw)];
}

module.exports = { readSettings, readChange, KEYS, SPEED_STEPS, FPS_STEPS, RUNTIMES };
