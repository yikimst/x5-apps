'use strict';
/**
 * test_reset_video.js (0.1.215): a new video starts with the previous video's values cleared.
 * Run: node test/test_reset_video.js [path to anid.js]   (default: ../anid.js)
 */
const path = require('path');
const file = process.argv[2] || path.join(__dirname, '..', 'anid.js');
const { Daemon } = require(file);
let fails = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info !== undefined ? '  (' + JSON.stringify(info) + ')' : '')); if (!ok) fails++; };

// the last video's end: the clock at its end, a stop place, a held place, a seek pending
const d = Object.create(Daemon.prototype);
Object.assign(d, {
    elapsed: 1419858, stoppedAt: 1419858, heldAt: 1419000, videoSeekPending: 950720, videoBehind: true,
    vidAnchor: { at: 1 }, vidSeek: 5, audioIdx: 67, chunkBase: 1404027, playingFile: '/x/000067.m4a', scaling: null,
});
d.resetVideoState();
check('clock (elapsed) back to 0', d.elapsed === 0, d.elapsed);
check('stop place (stoppedAt) cleared', d.stoppedAt === null, d.stoppedAt);
check('held place (heldAt) cleared', d.heldAt === null, d.heldAt);
check('seek pending cleared', d.videoSeekPending === null, d.videoSeekPending);
check('video behind cleared', d.videoBehind === false, d.videoBehind);
check('picture anchor and vidSeek cleared', d.vidAnchor === null && d.vidSeek === null);
check('sound chunk and file cleared', d.audioIdx === null && d.playingFile === null && d.chunkBase === 0);

console.log(fails ? fails + ' failed' : 'all passed');
process.exit(fails ? 1 : 0);
