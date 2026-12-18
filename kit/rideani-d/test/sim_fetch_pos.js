'use strict';
// stage 3: a new library video's fetcher must start at 0, not at the previous video's clock (A ended at 1419858)
const path = require('path'), fs = require('fs'), os = require('os');
const file = process.argv[2];
const { Daemon } = require(file);
let fails = 0;
const check = (n, ok, i) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (i !== undefined ? '  (' + JSON.stringify(i) + ')' : '')); if (!ok) fails++; };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simfp-'));
const writes = [];
const fakeChild = { stdin: { on: () => {}, write: (s) => writes.push(s) }, on: () => {}, kill: () => {} };
const d = Object.create(Daemon.prototype);
Object.assign(d, {
    opts: { cacheDir: root, chunkFiles: false, log: () => {}, fetchRetryMs: [], fetchCmd: [] },
    log: () => {}, emit: () => {}, sendState: () => {}, setState: () => {},
    state: 'playing', paused: false, seekWait: false, nextWait: false, lastTickAt: Date.now(),
    elapsed: 1419858, stoppedAt: null, heldAt: null,   // A's end, still there when B's play fetches
    fetcher: null, ram: null, gen: 1, restart: { ms: 0, paused: false }, cur: null,
    spawnJob: () => fakeChild, fetchJob: () => [], chownFetch: () => {}, rmTree: () => {}, libToken: () => '', libOrigin: () => '',
    chunkRootFor: () => root, pct: 0, preparing: null, posSent: 1380003, videoSeekPending: null,
});
d.cur = { id: 'lib-11', dir: path.join(root, 'lib-11'), rect: '1280x720', noUpscale: false, fill: false, gen: 1, chunks: null };
d.resetVideoState = Daemon.prototype.resetVideoState;
d.sendFetchPos = Daemon.prototype.sendFetchPos;
d.fetchVideo = Daemon.prototype.fetchVideo;
d.mkdirp = undefined;
try {
    d.fetchVideo('lib-11', d.cur.dir, undefined);
} catch (e) { console.log('note: ' + (e && e.message)); }
const pos = writes.filter((w) => w.startsWith('pos '));
check('the fetcher is told position 0 for the new video', pos.length > 0 && pos[0] === 'pos 0\n', pos);
console.log(fails ? fails + ' failed' : 'all passed');
fs.rmSync(root, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
