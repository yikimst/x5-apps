'use strict';
const assert = require('assert');
const G = require('../../apps/traffic_guidance/geocode');

const u = G.reverseUrl('abc123', 37.5, 127.0);
assert.ok(u.startsWith('https://api.tomtom.com/search/2/reverseGeocode/37.500000,127.000000.json?key='));
assert.ok(u.endsWith('key=abc123'));

assert.strictEqual(G.parseAddress(JSON.stringify({ addresses: [{ address: { freeformAddress: 'Gangnam-daero 123, Seoul' } }] })), 'Gangnam-daero 123, Seoul');
assert.strictEqual(G.parseAddress(JSON.stringify({ addresses: [{ address: { streetName: 'Olympic-daero', municipality: 'Seoul' } }] })), 'Olympic-daero, Seoul');
assert.strictEqual(G.parseAddress(JSON.stringify({ addresses: [] })), null);
assert.strictEqual(G.parseAddress('not json'), null);
assert.strictEqual(G.cacheKey(37.5012345, 127.0000001), '37.50123,127.00000');
console.log('geocode ok');
