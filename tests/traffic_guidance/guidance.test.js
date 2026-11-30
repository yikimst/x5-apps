'use strict';
// Run: node tests/traffic_guidance/guidance.test.js   (from idrive7-apps)
const assert = require('assert');
const path = require('path');
const dir = path.join(__dirname, '..', '..', 'apps', 'traffic_guidance');
const { parseRoute } = require(path.join(dir, 'route.js'));
const { buildRouteUrl } = require(path.join(dir, 'tomtom.js'));

// the request asks for text instructions
const url = buildRouteUrl({ lat: 52.5, lon: 13.4 }, { lat: 52.51, lon: 13.42 }, 'K');
assert.ok(url.indexOf('instructionsType=text') > 0 && url.indexOf('language=en-GB') > 0);

// instructions are read from guidance.instructions; empty messages are dropped
const json = {
    routes: [{
        summary: { lengthInMeters: 1000, travelTimeInSeconds: 120, trafficDelayInSeconds: 0 },
        legs: [{ points: [{ latitude: 52.5, longitude: 13.4 }, { latitude: 52.51, longitude: 13.42 }] }],
        guidance: { instructions: [
            { routeOffsetInMeters: 0, travelTimeInSeconds: 0, instructionType: 'LOCATION_DEPARTURE', message: 'Depart' },
            { routeOffsetInMeters: 400, travelTimeInSeconds: 50, instructionType: 'TURN', message: 'Turn right onto Muenchner Str.' },
            { routeOffsetInMeters: 700, travelTimeInSeconds: 90, instructionType: 'TURN', message: '' },
            { routeOffsetInMeters: 1000, travelTimeInSeconds: 120, instructionType: 'LOCATION_ARRIVAL', message: 'Arrive' },
        ] },
    }],
};
const r = parseRoute(json);
assert.deepStrictEqual(r.steps.map((s) => s.text), ['Depart', 'Turn right onto Muenchner Str.', 'Arrive']);
assert.strictEqual(r.steps[1].at, 400);
assert.strictEqual(r.steps[1].travelS, 50);

// no guidance in the answer: no steps, the route still parses
const plain = parseRoute({ routes: [{ summary: { lengthInMeters: 5, travelTimeInSeconds: 2 }, legs: [{ points: [{ latitude: 1, longitude: 2 }, { latitude: 1.1, longitude: 2.1 }] }] }] });
assert.deepStrictEqual(plain.steps, []);

console.log('guidance tests passed');
