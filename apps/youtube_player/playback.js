'use strict';
/**
 * Playback pipeline (software decode): Node downloads the stream over HTTPS (through the uplink's DNS, as the
 * subscription does) and pipes it into ffmpeg (pipe:0). ffmpeg decodes the video only (-an) and writes I420 frames at
 * 854 x 480, 30 fps to pipe:1. Each frame goes into the renderer's frame file (mgvf.js). Node 8 syntax only.
 *
 * Caveat (unverified on the car): ffmpeg reads a pipe, so the MP4 must have its index (moov) at the front.
 */
const https = require('https');
const url = require('url');
const { spawn } = require('child_process');
const mgvf = require('./mgvf');

const W = 854, H = 480, FPS = 30, NSLOT = 3;
const VIDEO_NAME = 'youtube_player';
const FRAME_BYTES = mgvf.frameBytes(W, H);

function ffmpegArgs() {
    // -re: read the input at its own frame rate, so the video plays at speed instead of as fast as it decodes
    return ['-hide_banner', '-loglevel', 'error', '-re', '-i', 'pipe:0', '-an',
        '-vf', 'scale=' + W + ':' + H + ',fps=' + FPS, '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1'];
}

/**
 * opts: { url (the resolved stream), ffmpegBin, lookup (for https.request), log, onEnd(reason) }.
 * Returns { stop() }. stop() is safe to call more than once; it removes the frame file.
 */
function start(opts) {
    const log = opts.log;
    const writer = mgvf.open({ w: W, h: H, nslot: NSLOT, path: mgvf.videoPath(VIDEO_NAME) });
    let ff = null, req = null, stream = null;
    let buf = Buffer.alloc(0), stopped = false, paused = false, errText = '';

    function finish(reason) {
        if (stopped) return;
        stop();
        if (opts.onEnd) opts.onEnd(reason);
    }

    // stops everything this playback started; safe to call more than once
    function stop() {
        if (stopped) return;
        stopped = true;
        if (req) req.destroy();
        if (ff) {
            try { ff.stdin.end(); } catch (e) { /* already closed */ }
            try { ff.kill(); } catch (e) { /* already gone */ }
        }
        writer.remove();
    }

    try {
        ff = spawn(opts.ffmpegBin, ffmpegArgs());
        ff.stdin.on('error', () => { /* ffmpeg went away: its close event ends playback */ });
        // ffmpeg's messages: only the last part is kept (a long playback must not grow this string)
        ff.stderr.on('data', (d) => { errText = (errText + d.toString()).slice(-2000); });
        ff.stdout.on('data', (d) => {
            if (stopped) return;
            buf = Buffer.concat([buf, d]);
            try {
                while (buf.length >= FRAME_BYTES) {
                    writer.write(buf.slice(0, FRAME_BYTES));
                    buf = buf.slice(FRAME_BYTES);
                }
            } catch (e) {
                log.warn('frame write: ' + (e && e.message));
                finish('frame write');
            }
        });
        ff.on('error', (e) => { log.warn('ffmpeg cannot start: ' + e.message); finish('ffmpeg'); });
        ff.on('close', (code) => {
            if (!stopped) {
                const say = code === 0 ? log.info : log.warn;
                say.call(log, 'ffmpeg ended, exit ' + code + ' ' + errText.trim().slice(0, 200));
            }
            finish('ffmpeg ended');
        });

        const u = url.parse(opts.url);
        req = https.request({ hostname: u.hostname, port: 443, path: u.path, method: 'GET', lookup: opts.lookup }, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                log.warn('stream HTTP ' + res.statusCode);
                return finish('stream HTTP ' + res.statusCode);
            }
            stream = res;
            res.pipe(ff.stdin);
            if (paused) res.pause();
            res.on('error', (e) => { log.warn('stream error: ' + (e && e.message)); finish('stream error'); });
        });
        req.on('error', (e) => { log.warn('stream request: ' + (e && e.message)); finish('stream request'); });
        req.end();
    } catch (e) {
        stop();                      // nothing may be left running or in the frame file
        throw e;
    }

    // Pause: ffmpeg's output is not read, so ffmpeg stops, and the download stops with its input (back pressure).
    // No frames are written meanwhile. Resume continues from the same place in the stream.
    function pause() {
        if (stopped || paused) return;
        paused = true;
        if (ff) ff.stdout.pause();
        if (stream) stream.pause();
    }
    function resume() {
        if (stopped || !paused) return;
        paused = false;
        if (ff) ff.stdout.resume();
        if (stream) stream.resume();
    }

    return { stop: stop, pause: pause, resume: resume, videoPath: writer.path, frameBytes: FRAME_BYTES };
}

module.exports = { start, W, H, FPS, VIDEO_NAME, ffmpegArgs };
