'use strict';
// Run from idrive7-apps: node tests/traffic_guidance/traffic.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..', '..', 'apps', 'traffic_guidance');
const { buildRouteUrl, redact, requestRoute } = require(path.join(APP, 'tomtom.js'));
const { TrafficController, delayColor } = require(path.join(APP, 'traffic.js'));
const fixture = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');
const BERLIN = fixture('tomtom_berlin_example.json');
const SF = fixture('tomtom_sf_civic_to_ferry.json');

// --- URL: lat,lon order, key, traffic on; the log never shows the key
const url = buildRouteUrl({ lat: 37.7793, lon: -122.4193 }, { lat: 37.7955, lon: -122.3937 }, 'abc123');
assert.ok(url.indexOf('/calculateRoute/37.779300,-122.419300:37.795500,-122.393700/json?') > 0, url);
assert.ok(url.indexOf('key=abc123') > 0 && url.indexOf('traffic=true') > 0);
assert.ok(redact(url).indexOf('abc123') < 0 && redact(url).indexOf('key=***') > 0);

// --- requestRoute: a 200 with a real body parses; other codes and bad bodies throw
const replyWith = (code, body, err) => () => Promise.resolve({ responseParameter: { httpResponseCode: code, errorCode: err || 0 }, responseBody: body });
(async function run() {
    const ok = await requestRoute(replyWith(200, BERLIN), 'u');
    assert.strictEqual(ok.delayS, 131);
    await assert.rejects(requestRoute(replyWith(403, '{}'), 'u'), /http 403/);
    await assert.rejects(requestRoute(replyWith(200, '{"formatVersion":', 0), 'u'), /not JSON/);
    await assert.rejects(requestRoute(replyWith(200, BERLIN, 4), 'u'), /transfer error 4/);

    // --- controller with a fake DUMM and a fake KML service
    let t = 1000000;
    const sent = [];
    const kmlCalls = [];
    const written = [];
    const logs = [];
    let key = 'K1';
    let answer = replyWith(200, BERLIN);
    const deps = {
        key: () => key,
        callDumm: (m, p, to) => { sent.push(p.requestParameter.url); return answer(); },
        callKml: (m, p) => { kmlCalls.push([m, p]); return Promise.resolve(m === 'shareKMLContent' ? { kmlContentHandles: ['h' + kmlCalls.length] } : {}); },
        writeKml: (txt) => written.push(txt),
        kmlPath: '/tmp/traffic_guidance_route.kml',
        now: () => t,
        log: { info: (s) => logs.push(['I', s]), warn: (s) => logs.push(['W', s]) },
    };
    const tc = new TrafficController(deps);
    const origin = { lat: 52.50931, lon: 13.42936 };
    const dest = { lat: 52.50274, lon: 13.43872 };

    // no key -> nothing is asked
    key = '';
    assert.strictEqual(await tc.setTarget(origin, dest), false);
    assert.strictEqual(sent.length, 0);
    key = 'K1';

    // the key is there now: tick() asks for the route that has no answer yet (the target was set without one)
    assert.strictEqual(await tc.tick(), true);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(await tc.setTarget(origin, dest), false, 'same destination: no new request');
    assert.strictEqual(sent.length, 1);

    // first answer on screen: KML written and shared, route kept
    assert.ok(written[0].indexOf('<LineString>') > 0, 'KML written');
    assert.strictEqual(sent.length, 1);
    assert.ok(sent[0].indexOf('key=K1') > 0);
    assert.strictEqual(kmlCalls[0][0], 'shareKMLContent');
    assert.deepStrictEqual(kmlCalls[0][1].kmlContentFullFilePaths, ['/tmp/traffic_guidance_route.kml']);
    assert.strictEqual(tc.eta().delayS, 131);
    assert.ok(!logs.some((l) => l[1].indexOf('K1') >= 0), 'key never logged');

    // position on the route (first point) -> no request
    assert.strictEqual(await tc.onGps(52.50931, 13.42937), false);

    // three fixes ~ 200 m off the route -> one request (the second share revokes the first handles)
    t += 1000; await tc.onGps(52.5110, 13.4330);
    t += 1000; await tc.onGps(52.5110, 13.4330);
    assert.strictEqual(sent.length, 1, 'not yet');
    t += 1000; assert.strictEqual(await tc.onGps(52.5110, 13.4330), true);
    assert.strictEqual(sent.length, 2);
    const revoke = kmlCalls.filter((c) => c[0] === 'revokeKMLContent');
    assert.strictEqual(revoke.length, 1, 'old KML handle revoked');
    assert.deepStrictEqual(revoke[0][1].kmlContentHandles, ['h1']);

    // the route is 535 s long: at ~4 min the 5-min-before-arrival call is due (not the 5-min refresh)
    t += 4 * 60 * 1000; assert.strictEqual(await tc.tick(), true, 'arrival call at 5 min left');
    assert.strictEqual(sent.length, 3);
    // within the last 5 min there is no periodic refresh, and the 3-min call is not yet due
    t += 61 * 1000; assert.strictEqual(await tc.tick(), false, 'no periodic refresh near arrival');

    // a failing request keeps the last good route and backs off 30 s
    answer = replyWith(500, '{}');
    t += 6 * 60 * 1000; assert.strictEqual(await tc.tick(), false);
    assert.ok(tc.eta(), 'last good route kept');
    assert.strictEqual(tc.eta().delayS, 131);
    assert.ok(tc.events.some((e) => /keeping the last route/.test(e.s)), 'failure in the event log');
    answer = replyWith(200, SF);
    t += 10 * 1000; assert.strictEqual(await tc.tick(), false, 'backoff');
    t += 30 * 1000; assert.strictEqual(await tc.tick(), true, 'after backoff');
    assert.strictEqual(tc.eta().lengthM, 3615, 'new answer replaces the route');

    // delay colour: green / yellow / red
    assert.strictEqual(delayColor(1000, 0), '#2ecc71');
    assert.strictEqual(delayColor(1000, 100), '#f1c40f');
    assert.strictEqual(delayColor(1000, 300), '#e74c3c');
    console.log('traffic tests passed');
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
