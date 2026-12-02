'use strict';
// Run from x5-apps: node tests/traffic_guidance/turns.test.js
const assert = require('assert');
const path = require('path');
const { eventQuery, headUid, TurnWatch } = require(path.join(__dirname, '..', '..', 'apps', 'traffic_guidance', 'turns.js'));

const reply = (uid) => ({ GuidanceEventListError: 'NO_ERROR', viewContent: [{ eventsInView: [
    { intersection: { uid: uid, direction: 'RIGHT' } }, { destinationManeuver: { uid: uid + 1 } }] }] });

// the query: one view from the car, two events, turns and destinations only
const q = eventQuery().viewConfigs[0];
assert.strictEqual(q.viewport.startPoint.anchorPoint.standardReferencePoint, 'CCP');
assert.strictEqual(q.viewport.maxElementCount, 2);
assert.deepStrictEqual(q.viewport.includedTypes, ['INCLUDE_ACTIVE_MANEUVERS', 'INCLUDE_DESTINATIONS']);

// the first event's uid, from the union member that is set
assert.strictEqual(headUid(reply(7)), 7);
assert.strictEqual(headUid({ viewContent: [{ eventsInView: [{ uid: '12' }] }] }), 12);
assert.strictEqual(headUid({ GuidanceEventListError: 'NO_ERROR', viewContent: [{ eventsInView: [] }] }), null, 'no event');
assert.strictEqual(headUid({ GuidanceEventListError: 'NOT_AVAILABLE' }), null, 'an error reply');
assert.strictEqual(headUid(null), null);
assert.strictEqual(headUid({ viewContent: [{ eventsInView: [{ intersection: { direction: 'LEFT' } }] }] }), null, 'no uid');

// a turn passed: the first listed turn changes; the first reply and empty replies say nothing
const w = new TurnWatch();
assert.strictEqual(w.feed(reply(10)), null, 'first reply: nothing passed yet');
assert.strictEqual(w.feed(reply(10)), null, 'same turn: nothing');
assert.deepStrictEqual(w.feed(reply(20)), { from: 10, to: 20 }, 'turn changed: passed');
assert.strictEqual(w.feed({ GuidanceEventListError: 'NO_ERROR', viewContent: [{ eventsInView: [] }] }), null, 'empty list: kept');
assert.strictEqual(w.feed(reply(20)), null, 'back on the same turn after an empty list: nothing');
w.reset();
assert.strictEqual(w.feed(reply(30)), null, 'after reset the next turn is the first one again');

console.log('turns: all checks passed');
