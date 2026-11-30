'use strict';
// Run from idrive7-apps: node tests/traffic_guidance/arrival.test.js
// Near the arrival the real time is asked twice: at 5 min left, and at 3 min left (no periodic refresh in between).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..', '..', 'apps', 'traffic_guidance');
const { TrafficController } = require(path.join(APP, 'traffic.js'));
const BERLIN = fs.readFileSync(path.join(__dirname, 'fixtures', 'tomtom_berlin_example.json'), 'utf8');   // 535 s

const replyWith = (body) => () => Promise.resolve({ responseParameter: { httpResponseCode: 200, errorCode: 0 }, responseBody: body });
(async function run() {
    let t = 2000000;
    const sent = [];
    const deps = {
        key: () => 'K1',
        callDumm: (m, p) => { sent.push(p.requestParameter.url); return replyWith(BERLIN)(); },
        callKml: () => Promise.resolve({ kmlContentHandles: ['h'] }),
        writeKml: () => {},
        kmlPath: '/tmp/traffic_guidance_arrival.kml',
        now: () => t,
        log: { info: () => {}, warn: () => {} },
    };
    const tc = new TrafficController(deps);
    const origin = { lat: 52.50931, lon: 13.42936 };
    const dest = { lat: 52.50274, lon: 13.43872 };
    assert.strictEqual(await tc.setTarget(origin, dest), true);   // first answer: 535 s to go
    assert.strictEqual(sent.length, 1);

    // 4 min after the answer: 295 s left, so the 5-min-before call is due (not a refresh)
    t += 240 * 1000; assert.strictEqual(await tc.tick(), true, '295 s left: the 5-min-before call');
    assert.strictEqual(sent.length, 2);
    // the answer is again 535 s long: the next calls are due at 295 s and 180 s left, i.e. 240 s and 355 s after it
    t += 60 * 1000; assert.strictEqual(await tc.tick(), false, '235 s left: nothing due');
    t += 120 * 1000; assert.strictEqual(await tc.tick(), false, '115 s left: no call yet, the 3-min call is at 180 s left');
    assert.strictEqual(sent.length, 2);
    // 175 s after the 5-min call's answer: 180 s left, the 3-min call
    t += 175 * 1000; assert.strictEqual(await tc.tick(), true, '180 s left: the 3-min call');
    assert.strictEqual(sent.length, 3);
    t += 60 * 1000; assert.strictEqual(await tc.tick(), false, 'after the 3-min call: nothing more');
    assert.strictEqual(sent.length, 3);
    console.log('arrival tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
