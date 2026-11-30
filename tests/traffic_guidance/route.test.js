'use strict';
// Run: node tests/traffic_guidance/route.test.js   (from idrive7-apps; the app is at apps/traffic_guidance)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const APP = process.env.TG_APP || path.join(__dirname, '..', '..', 'apps', 'traffic_guidance');
const { parseRoute, distanceToPolylineM, Deviation } = require(path.join(APP, 'route.js'));
const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8'));

// 1. San Francisco answer (real): car section starts at point 6, connector before it
const sf = parseRoute(load('tomtom_sf_civic_to_ferry.json'));
assert.strictEqual(sf.lengthM, 3615);
assert.strictEqual(sf.travelS, 833);
assert.strictEqual(sf.delayS, 0);
assert.strictEqual(sf.points.length, 124);
assert.strictEqual(sf.refPoints.length, 118, 'connector points left out of the reference line');
assert.deepStrictEqual(sf.refPoints[0], sf.points[6]);
assert.strictEqual(sf.arrival, '2026-11-26T00:55:22-08:00');

// 2. Berlin answer (real): one car section, traffic delay present
const be = parseRoute(load('tomtom_berlin_example.json'));
assert.strictEqual(be.delayS, 131);
assert.strictEqual(be.trafficLengthM, 210);
assert.strictEqual(be.refPoints.length, be.points.length);

// 3. no route -> error
assert.throws(() => parseRoute({ routes: [] }));

// 4. distance to a segment: 0.0001 deg of longitude at lat 37.5 is about 8.8 m
const line = [[37.5, -122.4], [37.5, -122.3]];
const d1 = distanceToPolylineM(37.5, -122.39999, line);   // 0.00001 deg east, on the line
assert.ok(d1 < 0.5, 'on the line: ' + d1);
const d2 = distanceToPolylineM(37.50008, -122.4001, line); // ~8.9 m north, ~8.8 m west of the start
assert.ok(d2 > 8 && d2 < 14, 'off the start: ' + d2);
// far end: nearest point is the end of the segment
const d3 = distanceToPolylineM(37.5, -122.2, line);
assert.ok(d3 > 8000 && d3 < 9500, 'beyond the end: ' + d3);

// 5. deviation: 3 fixes in a row over 50 m, then a request, then none until 60 s have passed
const dv = new Deviation();
let t = 0;
assert.strictEqual(dv.update(80, t += 1000), false);
assert.strictEqual(dv.update(80, t += 1000), false);
assert.strictEqual(dv.update(80, t += 1000), true, 'third fix off route requests');
assert.strictEqual(dv.update(90, t += 1000), false);
assert.strictEqual(dv.update(90, t += 1000), false);
assert.strictEqual(dv.update(90, t += 1000), false, 'interval not passed');
assert.strictEqual(dv.update(90, t += 60000), true, 'after 60 s it may request again');

// 6. a fix back on the route resets the count (GPS noise does not add up)
const dv2 = new Deviation();
dv2.update(80, 1000); dv2.update(80, 2000);
assert.strictEqual(dv2.update(10, 3000), false);
assert.strictEqual(dv2.update(80, 4000), false);
assert.strictEqual(dv2.update(80, 5000), false);
assert.strictEqual(dv2.update(80, 6000), true);

console.log('route tests passed');
