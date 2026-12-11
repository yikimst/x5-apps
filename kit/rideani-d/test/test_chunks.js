'use strict';
// 0.1.12: chunkAt picks the sound chunk for a video time (run: node test/test_chunks.js)
const assert = require('assert');
const { chunkAt } = require('../anid.js');
const chunks = [
    { file: '000000.m4a', start_ms: 0, dur_ms: 11925 },
    { file: '000001.m4a', start_ms: 11925, dur_ms: 11989 },
    { file: '000002.m4a', start_ms: 23914, dur_ms: 6122 },
];
assert.strictEqual(chunkAt(chunks, 0).file, '000000.m4a');
assert.strictEqual(chunkAt(chunks, 0).offsetMs, 0);
assert.strictEqual(chunkAt(chunks, 11924).file, '000000.m4a');
assert.strictEqual(chunkAt(chunks, 11925).file, '000001.m4a');
assert.strictEqual(chunkAt(chunks, 11925).offsetMs, 0);
assert.strictEqual(chunkAt(chunks, 20000).file, '000001.m4a');
assert.strictEqual(chunkAt(chunks, 20000).offsetMs, 8075);
assert.strictEqual(chunkAt(chunks, 30000).file, '000002.m4a');
assert.strictEqual(chunkAt(chunks, 30000).endMs, 30036);
assert.strictEqual(chunkAt([], 5), null);
assert.strictEqual(chunkAt(null, 5), null);
console.log('ALL PASS');
