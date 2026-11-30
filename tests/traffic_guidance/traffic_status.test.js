'use strict';
// Run from idrive7-apps: node tests/traffic_guidance/traffic_status.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..', '..', 'apps', 'traffic_guidance');
const { TrafficController } = require(path.join(APP, 'traffic.js'));
const BERLIN = fs.readFileSync(path.join(__dirname, 'fixtures', 'tomtom_berlin_example.json'), 'utf8');

(async function run() {
    let t = 0;
    let answer = { responseParameter: { httpResponseCode: 200, errorCode: 0 }, responseBody: BERLIN };
    let kmlFail = false;
    const deps = {
        key: () => 'K',
        callDumm: () => Promise.resolve(answer),
        callKml: (m) => (kmlFail ? Promise.reject(new Error('share refused')) : Promise.resolve({ kmlContentHandles: ['h'] })),
        writeKml: () => {},
        kmlPath: '/tmp/x.kml',
        now: () => t,
        log: { info: () => {}, warn: () => {} },
    };
    const tc = new TrafficController(deps);
    const a = { lat: 52.50931, lon: 13.42936 }, b = { lat: 52.50274, lon: 13.43872 };

    // a trip: two calls, both ok; counters and the trip start
    t = 1000; await tc.setTarget(a, b);
    t += 500; await tc.forceRefresh();
    assert.strictEqual(tc.stats.calls, 2);
    assert.strictEqual(tc.stats.ok, 2);
    assert.strictEqual(tc.stats.fail, 0);
    assert.strictEqual(tc.stats.tripCalls, 2);
    assert.strictEqual(tc.stats.lastOk, true);
    assert.strictEqual(tc.stats.lastHttp, 200);
    assert.strictEqual(tc.stats.kmlOk, 2);
    assert.strictEqual(tc.tripStart, 1000);

    // a failure: counted, error and HTTP code kept, route kept
    answer = { responseParameter: { httpResponseCode: 503, errorCode: 0 }, responseBody: '{}' };
    t += 60000; await tc.forceRefresh();
    assert.strictEqual(tc.stats.fail, 1);
    assert.strictEqual(tc.stats.lastOk, false);
    assert.strictEqual(tc.stats.lastHttp, 503);
    assert.ok(tc.stats.lastError.indexOf('http 503') >= 0);
    assert.ok(tc.route, 'route kept after a failure');

    // KML refused: the route still counts as ok, the KML failure is counted
    answer = { responseParameter: { httpResponseCode: 200, errorCode: 0 }, responseBody: BERLIN };
    kmlFail = true;
    t += 60000; await tc.forceRefresh();
    assert.strictEqual(tc.stats.kmlFail, 1);
    assert.ok(tc.events.some((e) => /KML share FAILED/.test(e.s)));
    kmlFail = false;

    // a new destination starts a new trip: trip counter back to 0, total kept
    const total = tc.stats.calls;
    t += 1000; await tc.setTarget(a, { lat: 52.5, lon: 13.44 });
    assert.strictEqual(tc.stats.tripCalls, 1);
    assert.strictEqual(tc.stats.calls, total + 1);

    // no destination: reset releases the route and asks nothing more
    const before = tc.stats.calls;
    await tc.reset();
    assert.strictEqual(tc.route, null);
    assert.strictEqual(tc.dest, null);
    assert.strictEqual(tc.stats.calls, before);
    assert.strictEqual(await tc.tick(), false, 'no destination: no request');
    assert.strictEqual(tc.stats.calls, before);

    // the event log has the story, newest last, and is capped
    assert.ok(tc.events.some((e) => /route ok/.test(e.s)));
    assert.ok(tc.events.some((e) => /no destination: route released/.test(e.s)));
    for (let i = 0; i < 100; i++) tc.note('filler ' + i);
    assert.ok(tc.events.length <= 60);
    console.log('traffic status tests passed');
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
