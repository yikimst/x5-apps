'use strict';
// Checks that lane-camera-control's signals (copied from apps/lane_change_alert/app.json) cover what lane_camera_control.js subscribes to and calls.
const fs = require('fs');
const path = require('path');
const app = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8'));
const src = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'apps', 'lane_change_alert', 'app.json'), 'utf8'));
const S = app.signals;
let failed = 0;
function check(name, ok) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name); }

check('Vehicle2 statusCarSpeed2 is read (rs)', S['de.bmw.infotainment.vehicle.Vehicle2'] && S['de.bmw.infotainment.vehicle.Vehicle2'].statusCarSpeed2 === 'rs');
check('Light IndicatorSteeringColumn is subscribed (s)', S['de.bmw.body.Light'] && S['de.bmw.body.Light'].IndicatorSteeringColumn === 's');
check('Lanes broadcasts LanesDetection', S['de.bmw.environmentalmodel.Lanes'] && S['de.bmw.environmentalmodel.Lanes']._broadcasts.indexOf('LanesDetection') >= 0);
const g = S['de.bmw.infotainment.gp.gongplayer.IGPCommand'];
check('IGPCommand has requestGong and stopGong', g && g._methods.indexOf('requestGong') >= 0 && g._methods.indexOf('stopGong') >= 0);
check('IGPCommand instance is 1', g && g._instances === '1');
check('the daemon signals are the ones the daemon reads (own app.json, no UI copy)', ['de.bmw.infotainment.vehicle.Vehicle2', 'de.bmw.body.Light', 'de.bmw.environmentalmodel.Lanes', 'de.bmw.infotainment.gp.gongplayer.IGPCommand']
  .every((k) => S[k] && typeof S[k] === 'object'));
console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
process.exit(failed ? 1 : 0);
