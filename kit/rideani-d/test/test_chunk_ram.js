// 0.1.50/0.1.51: the RAM chunk folders: chunkRootFor (RAM or the cache folder), clearChunkRoots (every lib-N folder goes,
// nothing else), scalerArgs (the rideani-aniscaler binary next to the daemon, when it is there).
'use strict';
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anid.js');

const ram = fs.mkdtempSync(path.join(os.tmpdir(), 'chunkram-'));
const logs = [];
const d = new A.Daemon();
d.log = (m) => logs.push(m);
d.ram = ram;

// 1. chunkRootFor: the RAM folder per video; without RAM, the cache folder given (and a log line once)
assert.strictEqual(d.chunkRootFor('lib-7', '/cache/lib-7'), path.join(ram, 'lib-7'));
d.ram = null;
assert.strictEqual(d.chunkRootFor('lib-7', '/cache/lib-7'), '/cache/lib-7');
assert.strictEqual(d.chunkRootFor('lib-8', '/cache/lib-8'), '/cache/lib-8');
assert.strictEqual(logs.filter((m) => /no RAM folder/.test(m)).length, 1, 'the no-RAM line is logged once');
d.ram = ram;
console.log('test_chunk_ram: chunkRootFor ok');

// 2. clearChunkRoots: every lib-N folder goes; a video id folder (11 chars, a RAM window) and files stay
for (const n of ['lib-1', 'lib-22']) { fs.mkdirSync(path.join(ram, n, 'video'), { recursive: true }); fs.writeFileSync(path.join(ram, n, 'chunks.json'), '{}'); }
fs.mkdirSync(path.join(ram, 'abcdefghijk'));
fs.writeFileSync(path.join(ram, 'note.txt'), 'x');
d.clearChunkRoots();
const left = fs.readdirSync(ram).sort();
assert.deepStrictEqual(left, ['abcdefghijk', 'note.txt'], 'left: ' + left.join(','));
assert.ok(logs.some((m) => /cleared lib-1,lib-22/.test(m)), 'the clear is logged');
d.clearChunkRoots();   // nothing left: no error
d.ram = null; d.clearChunkRoots();   // no RAM: nothing to do
d.ram = ram;
console.log('test_chunk_ram: clearChunkRoots ok');

// 3. scalerArgs: the aniscaler binary beside the daemon (build/rideani-aniscaler) is passed; none -> no flag
const sc = path.join(__dirname, '..', 'build', 'rideani-aniscaler');
if (fs.existsSync(sc)) assert.deepStrictEqual(d.scalerArgs(), ['--scaler', sc]);
else assert.deepStrictEqual(d.scalerArgs(), []);
console.log('test_chunk_ram: scalerArgs ok (' + (fs.existsSync(sc) ? 'binary present' : 'binary absent') + ')');

fs.rmSync(ram, { recursive: true, force: true });
console.log('test_chunk_ram: ALL PASS');
