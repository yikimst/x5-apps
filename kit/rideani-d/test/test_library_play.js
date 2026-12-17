'use strict';
// anid.js: a library id (lib-<n>) is a play id; its job is hls with the kept playlist; the first play prepares it
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const anid = require('../anid.js');

const D = anid.Daemon.prototype;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'libplay-test-'));
let n = 0;
const ok = (name) => { n++; console.log('ok ' + n + ' - ' + name); };

assert.strictEqual(anid.isLib('lib-12'), true);
assert.strictEqual(anid.isLib('lib-'), false);
assert.strictEqual(anid.isLib('lib-1x'), false);
assert.strictEqual(anid.isLib('dQw4w9WgXcQ'), false);
assert.strictEqual(anid.isLib('lib-12345678901'), false);
ok('isLib: lib-<digits> only, never a YouTube id');

// a fake daemon: the parts of Daemon that hlsJob, libFile and libraryReady use
const stateDir = path.join(tmp, 'state');
const self = {
    opts: { stateDir: stateDir, streamAheadMs: 120000, streamBehindMs: 45000 },
    ytc: () => path.join(tmp, 'cache'),
    libPrepared: [],
    lib: function () {
        const self2 = this;
        return { prepare: (no) => {
            self2.libPrepared.push(no);
            const d = path.join(stateDir, 'library', String(no));
            fs.mkdirSync(d, { recursive: true });
            fs.writeFileSync(path.join(d, 'playlist.m3u8'), '#EXTM3U\n');
            fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ id: no, title: 'Ep 3' }));
            return Promise.resolve({ id: no });
        } };
    }
};
for (const k of ['libFile', 'libraryReady', 'hlsJob']) self[k] = D[k];

const dir = path.join(tmp, 'cache', 'lib-7');
const job = self.hlsJob('lib-7', dir);
assert.deepStrictEqual(job, ['hls', 'lib-7', dir, '--cache-dir', dir,   // 0.1.183: the RAM folder, no flash cache
    '--m3u8', path.join(stateDir, 'library', '7', 'playlist.m3u8'), '--title=', '--stream', '120000,45000']);
ok('hlsJob: hls, the kept playlist, the title (empty before the meta is kept)');

fs.mkdirSync(path.join(stateDir, 'library', '7'), { recursive: true });
fs.writeFileSync(path.join(stateDir, 'library', '7', 'meta.json'), JSON.stringify({ title: 'Ep 3' }));
assert.strictEqual(self.hlsJob('lib-7', dir)[7], '--title=Ep 3');
ok('hlsJob: the title from meta.json');

// the first play prepares the item; later plays do not ask the server again
fs.rmSync(path.join(stateDir, 'library'), { recursive: true, force: true });
self.libraryReady('lib-7').then(() => {
    assert.deepStrictEqual(self.libPrepared, [7]);
    return self.libraryReady('lib-7');
}).then(() => {
    assert.deepStrictEqual(self.libPrepared, [7]);
    ok('libraryReady: prepared once, then kept');
    console.log('all ' + n + ' library play tests passed');
}).catch((e) => { console.error('FAIL', e); process.exitCode = 1; })
.then(() => fs.rmSync(tmp, { recursive: true, force: true }));
