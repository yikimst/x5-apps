'use strict';
/**
 * YouTube (youtube_player) 0.2.1
 *
 * Receives YouTube links from the iPhone through ntfy.sh. The iPhone Shortcut publishes the link to a topic; the car
 * subscribes to that topic over HTTPS (Server-Sent Events) and only ever opens outgoing connections, so the uplink's
 * inbound firewall does not matter. The topic is a secret: it lives in ntfy.json in the app's data folder, never in
 * this repository.
 *
 * A received link is resolved to a direct stream URL with yt-dlp (a child process of this app, so the uplink allows
 * it). Video is shown only while the car is parked: while it moves, or while its speed is unknown, the player stays
 * stopped and the screen says so.
 *
 * Node 8 syntax only. ASCII text only (the car's font has no Korean glyphs).
 */
const mgu = require('./kit/mgu');
const https = require('https');
const dns = require('dns');
const fs = require('fs');
const path = require('path');
const url = require('url');
const { spawn } = require('child_process');

const SIG_VEH = 'de.bmw.infotainment.vehicle.Vehicle2';
const INST = '1';
// statusCarSpeed2 raw -> km/h, as in lane_change_alert (premise: the car's signal is km/h)
const CAR_SPEED_KMH_PER_RAW = 0.015625;
const SPEED_INVALID_RAW = 65535;
const DRIVING_KMH = 3;              // above this the car counts as moving
const NTFY_HOST = 'ntfy.sh';
const MSG_MAX_AGE_S = 300;          // a link older than this is not played (a stale message after a restart)
const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 60000;
const YTDLP = path.join(__dirname, 'bin', 'yt-dlp');   // standalone binary, put here by hand (see README)
const LEASE_FILE = '/run/mgu-uplink/lease.json';
const W = 1600, H = 520;
const ALLOWED_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'];

const first = (v) => (Array.isArray(v) ? v[0] : v) || {};

// state shown on the screen
const st = {
    speedKmh: null,        // null: no valid speed signal
    parked: false,         // video allowed: gate off, or a valid speed at or below DRIVING_KMH
    gateOn: true,          // Settings parkedGate (default on); off = no speed gate
    phase: 'IDLE',         // IDLE | RESOLVING | READY | ERROR
    sub: 'starting',       // starting | no topic | no dns | connecting | subscribed | retrying
    title: '',
    streamUrl: '',
    lastError: '',
    lastLink: '',
    lastMessageAt: 0,
    subCount: 0,
};

function isAllowedUrl(s) {
    const u = url.parse(String(s));
    return u.protocol === 'https:' && ALLOWED_HOSTS.indexOf(u.hostname) >= 0;
}

// The uplink's DNS servers: the app's own lease file (written for allowed apps), else the shared one.
function readDnsServers(dataDir) {
    const files = [path.join(dataDir, 'uplink.json'), LEASE_FILE];
    for (let i = 0; i < files.length; i++) {
        try {
            const lease = JSON.parse(fs.readFileSync(files[i], 'utf8'));
            if (lease && Array.isArray(lease.dns) && lease.dns.length) return lease.dns;
        } catch (e) { /* not there: try the next */ }
    }
    return [];
}

// A lookup for https.request: names resolve through the uplink's DNS servers (the unit's resolver cannot reach the internet).
function makeLookup(servers) {
    const r = new dns.Resolver();
    r.setServers(servers);
    return function lookup(hostname, options, cb) {
        if (typeof options === 'function') cb = options;
        r.resolve4(hostname, (err, addrs) => {
            if (err || !addrs || !addrs.length) return cb(err || new Error('no address for ' + hostname));
            cb(null, addrs[0], 4);
        });
    };
}

/**
 * Resolves a YouTube page URL to a direct stream URL and a title. Single format, H.264 + AAC, at most 720p,
 * so the car's video path only has to decode one stream type.
 */
function resolveStream(pageUrl, log, done) {
    const args = [
        '-g', '--get-title', '--no-playlist', '--no-warnings',
        '-f', 'best[ext=mp4][vcodec^=avc1][acodec^=mp4a][height<=720]/best[ext=mp4][height<=720]',
        pageUrl,
    ];
    let out = '', err = '';
    const p = spawn(YTDLP, args);
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => done(new Error('yt-dlp cannot start: ' + e.message)));
    p.on('close', (code) => {
        const lines = out.split(/\r?\n/).filter((l) => l.length > 0);
        const streamUrl = lines.filter((l) => /^https:\/\//.test(l))[0];
        const title = lines.filter((l) => !/^https:\/\//.test(l))[0] || '';
        if (code !== 0 || !streamUrl) return done(new Error('yt-dlp exit ' + code + ': ' + err.trim().slice(0, 200)));
        done(null, { url: streamUrl, title: title });
    });
}

/**
 * Playback backend: NOT YET IMPLEMENTED.
 * Decision so far: software decode (FFmpeg) into the renderer's video file, 854x480 at 30 fps (README). The audio path
 * is still open (see README, "Audio focus").
 */
function startPlayback(stream, log) {
    log.info('playback backend not implemented; stream resolved only');
}

function stopPlayback(log) {
    // NOT YET IMPLEMENTED (see startPlayback)
}

/**
 * ntfy subscription over SSE: <https://ntfy.sh/TOPIC/sse>. Events are parsed from the stream's "data:" lines; a blank
 * line ends one event. Reconnects with backoff; after a reconnect the messages missed meanwhile come back through
 * since=<last message id>.
 */
function startSubscription(opts) {
    const log = opts.log;
    let req = null;
    let retryMs = RETRY_MIN_MS;
    let lastId = '';

    function scheduleRetry(why) {
        req = null;
        st.sub = 'retrying';
        log.warn('ntfy: ' + why + ', retry in ' + (retryMs / 1000) + ' s');
        setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    }

    function handleEvent(text) {
        let msg;
        try { msg = JSON.parse(text); } catch (e) { return; }
        if (!msg || msg.event !== 'message') return;        // open and keepalive events carry nothing to play
        if (msg.id) lastId = msg.id;
        if (typeof msg.time === 'number' && Date.now() / 1000 - msg.time > MSG_MAX_AGE_S) {
            log.info('ntfy: old message ignored (' + Math.round(Date.now() / 1000 - msg.time) + ' s)');
            return;
        }
        st.lastMessageAt = Date.now();
        opts.onLink(String(msg.message || '').trim());
    }

    function connect() {
        if (req) return;
        const servers = readDnsServers(opts.dataDir);
        if (!servers.length) {
            st.sub = 'no dns';
            scheduleRetry('no uplink DNS (the uplink is offline)');
            return;
        }
        const qs = lastId ? '?since=' + encodeURIComponent(lastId) : '';
        const reqOpts = {
            hostname: NTFY_HOST,
            port: 443,
            path: '/' + opts.topic + '/sse' + qs,
            method: 'GET',
            headers: { Accept: 'text/event-stream' },
            lookup: makeLookup(servers),
        };
        st.sub = 'connecting';
        req = https.request(reqOpts, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                return scheduleRetry('HTTP ' + res.statusCode);
            }
            st.sub = 'subscribed';
            st.subCount++;
            retryMs = RETRY_MIN_MS;
            log.info('ntfy: subscribed (' + st.subCount + ')');
            let buf = '';
            let data = [];
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
                buf += chunk;
                let i;
                while ((i = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, i).replace(/\r$/, '');
                    buf = buf.slice(i + 1);
                    if (line === '') {
                        if (data.length) handleEvent(data.join('\n'));
                        data = [];
                    } else if (line.indexOf('data:') === 0) {
                        data.push(line.slice(5).replace(/^ /, ''));
                    }
                }
            });
            res.on('end', () => scheduleRetry('stream ended'));
            res.on('error', (e) => scheduleRetry('stream error: ' + (e && e.message)));
        });
        req.on('error', (e) => scheduleRetry('request error: ' + (e && e.message)));
        req.end();
    }

    connect();
}

mgu.run({
    async start(ctx) {
        const { signals, log, settings } = ctx;
        const redraw = [];

        function setPhase(p, err) {
            st.phase = p;
            if (err) st.lastError = err;
            log.info('phase ' + p + (err ? ' ' + err : ''));
        }

        // speed gate: moving, or no valid speed, means no video
        function applyGate() {
            const wasAllowed = st.parked;
            st.gateOn = settings.get('parkedGate') !== false;
            st.parked = !st.gateOn || (st.speedKmh !== null && st.speedKmh <= DRIVING_KMH);
            if (wasAllowed && !st.parked) stopPlayback(log);
        }

        function requestResolve(pageUrl) {
            st.lastLink = pageUrl;
            if (!isAllowedUrl(pageUrl)) {
                setPhase('ERROR', 'not a YouTube https link');
                return;
            }
            setPhase('RESOLVING', '');
            resolveStream(pageUrl, log, (err, res) => {
                if (err) {
                    setPhase('ERROR', err.message);
                    return;
                }
                st.title = res.title;
                st.streamUrl = res.url;
                setPhase('READY', '');
                if (st.parked) startPlayback(res.url, log);
            });
        }

        // the topic is a secret: it is read from the app's data folder, never from this repository
        let topic = '';
        try {
            topic = String(JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'ntfy.json'), 'utf8')).topic || '');
        } catch (e) { topic = ''; }
        if (!topic) {
            st.sub = 'no topic';
            log.warn('ntfy.json with a "topic" is missing in the app data folder');
        } else {
            startSubscription({ topic: topic, dataDir: ctx.dataDir, log: log, onLink: requestResolve });
        }

        settings.onChange((key) => {
            if (key === 'parkedGate') applyGate();
        });

        Promise.resolve(signals.watch(SIG_VEH, INST, { statusCarSpeed2: (v) => {
            const s = first(v);
            const c = s.speedVehicleCentreOfGravity;
            st.speedKmh = (typeof c === 'number' && c !== SPEED_INVALID_RAW) ? c * CAR_SPEED_KMH_PER_RAW : null;
            applyGate();
        } }, log)).then((r) => {
            // the subscription result carries an error field instead of rejecting (as the other apps read it)
            if (r && r.error) {
                log.warn('speed NOT subscribed: ' + r.error);
                applyGate();
            } else {
                log.info('speed subscribed');
            }
        }, (e) => {
            log.warn('speed NOT subscribed: ' + (e && e.message || e));
            applyGate();
        });

        function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            cv.text('YOUTUBE', 48, 52, 30, t.text, { font: 'bold', spacing: 2 });
            cv.text('link feed: ntfy.sh ' + st.sub, 1552, 52, 22, t.dim, { align: 'right' });
            cv.fillRect(48, 78, 1504, 2, t.track);
            const speedTxt = st.speedKmh === null ? 'speed unknown' : 'speed ' + st.speedKmh.toFixed(0) + ' km/h';
            cv.text(speedTxt, 48, 116, 24, t.dim);
            const gateTxt = !st.gateOn ? 'speed gate OFF: video allowed while moving'
                : (st.parked ? 'video allowed (parked)' : 'video blocked while moving or speed unknown');
            cv.text(gateTxt, 48, 156, 26, st.parked ? t.text : t.dim);
            cv.text('state ' + st.phase, 48, 216, 26, t.text);
            if (st.title) cv.text(st.title.slice(0, 70), 48, 256, 26, t.text);
            if (st.lastError) cv.text(st.lastError.slice(0, 90), 48, 296, 22, t.dim);
            return ctx.ui.image('MAIN_GFX', cv);
        }

        ctx.ui.onClick('BTN_SETTINGS', () => render());
        ctx.ui.onClick('BTN_ACTION', () => {
            st.title = ''; st.streamUrl = ''; st.lastError = '';
            setPhase('IDLE', '');
            stopPlayback(log);
        });

        ctx.loop('MAIN', 1, render);
        log.info('youtube player started');
    },
});
