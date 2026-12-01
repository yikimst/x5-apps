'use strict';
// Traffic sections: TomTom's TRAFFIC sections become per-point magnitudes, cut into drawn sections.
const path = require('path');
const assert = require('assert');
const dir = path.join(__dirname, '..', '..', 'apps', 'traffic_guidance');
const { parseRoute, sectionsOf } = require(path.join(dir, 'route.js'));
const { buildRouteUrl } = require(path.join(dir, 'tomtom.js'));

const pts = [];
for (let i = 0; i < 6; i++) pts.push({ latitude: 37 + i * 0.001, longitude: -122 });
const json = {
    routes: [{
        summary: { lengthInMeters: 500, travelTimeInSeconds: 120, trafficDelayInSeconds: 30 },
        legs: [{ points: pts, summary: { lengthInMeters: 500, travelTimeInSeconds: 120, trafficDelayInSeconds: 30 } }],
        sections: [
            { sectionType: 'TRAFFIC', startPointIndex: 2, endPointIndex: 3, magnitudeOfDelay: 3 },
            { sectionType: 'TRAFFIC', startPointIndex: 4, endPointIndex: 5, magnitudeOfDelay: 1 },
            { sectionType: 'LANE', startPointIndex: 0, endPointIndex: 5, travelMode: 'car' },
        ],
    }],
};
const r = parseRoute(json);
assert.deepStrictEqual(r.legs[0].mags, [null, null, 3, 3, 1, 1]);
const secs = sectionsOf(r.legs[0].points, r.legs[0].mags);
assert.deepStrictEqual(secs.map((s) => s.m), [-1, 3, 1]);
assert.strictEqual(secs[0].points.length, 2);           // points 0-1
assert.strictEqual(secs[1].points.length, 3);           // point 1 joins, then points 2-3
assert.deepStrictEqual(secs[1].points[0], pts.slice(0, 2).map((p) => [p.latitude, p.longitude])[1]);
assert.strictEqual(secs[2].points.length, 3);           // point 3 joins, then points 4-5
assert.deepStrictEqual(sectionsOf([], []), []);
assert.ok(buildRouteUrl({ lat: 1, lon: 2 }, { lat: 3, lon: 4 }, 'k').indexOf('sectionType=traffic') > 0);
console.log('sections tests passed');
