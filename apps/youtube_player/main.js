'use strict';
/**
 * YouTube (youtube_player) 0.2.1
 *
 * Receives YouTube links from the iPhone through ntfy.sh. The iPhone Shortcut publishes the link to a topic; the car
 * subscribes to that topic over HTTPS (Server-Sent Events) and only ever opens outgoing connections, so the uplink's
 * inbound firewall does not matter. The topic is a secret; it is hardcoded in NTFY_TOPIC below, so it lives in the repository and the package.
 *
 * A received link is resolved to a direct stream URL with yt-dlp (a child process of this app, so the uplink allows
 * it). Video is shown only while the car is parked: while it moves, or while its speed signal is there but unknown,
 * the player stays stopped and the screen says so. If the speed subscription itself fails, video plays by default.
 * Leaving this app's page pauses the video; coming back resumes it.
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
const { RenderClient } = require('./renderd');
const screens = require('./screens');
const screen = require('./screen');
const playback = require('./playback');
const mgvf = require('./mgvf');

const SIG_VEH = 'de.bmw.infotainment.vehicle.Vehicle2';
const INST = '1';
// statusCarSpeed2 raw -> km/h, as in lane_change_alert (premise: the car's signal is km/h)
const CAR_SPEED_KMH_PER_RAW = 0.015625;
const SPEED_INVALID_RAW = 65535;
const DRIVING_KMH = 3;              // above this the car counts as moving
const NTFY_HOST = 'ntfy.sh';
const NTFY_TOPIC = '94efa01c';   // the iPhone Shortcut posts to https://ntfy.sh/94efa01c
const MSG_MAX_AGE_S = 300;          // a link older than this is not played (a stale message after a restart)
const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 60000;
const RESOLVE_TIMEOUT_MS = 60000;  // yt-dlp that has not answered by then is killed
const NTFY_IDLE_MS = 120000;      // no data (keepalives come about every 45 s) for this long: reconnect
const NTFY_STABLE_MS = 30000;      // a connection held this long resets the retry backoff
const STREAM_MAX_AGE_MS = 30 * 60 * 1000;   // a resolved stream URL is re-resolved when it is older (YouTube expires them)
const FRAME_STALL_MS = 100;        // a frame not yet answered by the renderer's tick: the next one waits this long
const YTDLP = path.join(__dirname, 'yt-dlp.wad');        // yt-dlp's zipapp, run by the unit's Python (mgu-python)
const MGU_PYTHON = '/var/opt/mgu-python/current/bin/python3';   // from the mgu-python tool (app.json requires it)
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
    resolvedAt: 0,         // when streamUrl was resolved
    lastError: '',
    lastLink: '',
    lastMessageAt: 0,
    playing: false,        // the playback is running (playback.js); the screen then shows the video
    speedFailed: false,    // the speed subscription failed: no speed gate, so video plays by default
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
 * Resolves a YouTube page URL to a direct stream URL and a title. Single format, H.264 + AAC, exactly 480p (no
 * fallback to a higher one: a video without a 480p MP4 fails instead of costing the car's CPU), so the car decodes
 * a source that already has the output size (854x480).
 */
function resolveStream(pageUrl, log, done) {
    if (!fs.existsSync(YTDLP)) return done(new Error('yt-dlp.wad is missing from the app'));
    if (!fs.existsSync(MGU_PYTHON)) return done(new Error('mgu-python is not installed'));
    const args = [
        YTDLP, '--no-cache-dir', '-g', '--get-title', '--no-playlist', '--no-warnings',
        '-f', 'best[ext=mp4][vcodec^=avc1][acodec^=mp4a][height=480]',
        pageUrl,
    ];
    let out = '', err = '', finished = false;
    const p = spawn(MGU_PYTHON, args);
    // done runs once, whatever comes first: the process ends, fails to start, or is killed by the timeout
    const end = (e, res) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        done(e, res);
    };
    const timer = setTimeout(() => { p.kill(); }, RESOLVE_TIMEOUT_MS);
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => end(new Error('yt-dlp cannot start: ' + e.message)));
    p.on('close', (code) => {
        const lines = out.split(/\r?\n/).filter((l) => l.length > 0);
        const streamUrl = lines.filter((l) => /^https:\/\//.test(l))[0];
        const title = lines.filter((l) => !/^https:\/\//.test(l))[0] || '';
        if (code !== 0 || !streamUrl) return end(new Error('yt-dlp exit ' + code + ': ' + err.trim().slice(0, 200)));
        end(null, { url: streamUrl, title: title });
    });
    return p;   // the caller may kill it (a newer link came)
}

/**
 * ntfy subscription over SSE: <https://ntfy.sh/TOPIC/sse>. Events are parsed from the stream's "data:" lines; a blank
 * line ends one event. Reconnects with backoff; after a reconnect the messages missed meanwhile come back through
 * since=<last message id>.
 */
function startSubscription(opts) {
    const log = opts.log;
    let req = null;
    let gen = 0;                 // one number per attempt: callbacks of an older attempt are ignored
    let retryTimer = null, idleTimer = null, stableTimer = null;
    let retryMs = RETRY_MIN_MS;
    let lastId = '';
    // ntfy's clock: the 'open' event carries the server's time; the car's own clock may be wrong by minutes
    let openServer = null, openLocal = 0;

    function serverNowS() {
        return openServer !== null ? openServer + (Date.now() - openLocal) / 1000 : Date.now() / 1000;
    }

    function scheduleRetry(why, myGen) {
        if (myGen !== gen) return;          // this attempt already ended: its late events do nothing
        gen++;
        clearTimeout(idleTimer); clearTimeout(stableTimer);
        if (req) { req.destroy(); req = null; }
        if (retryTimer) return;
        st.sub = 'retrying';
        log.warn('ntfy: ' + why + ', retry in ' + (retryMs / 1000) + ' s');
        retryTimer = setTimeout(() => { retryTimer = null; connect(); }, retryMs);
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    }

    function handleEvent(text, myGen) {
        let msg;
        try { msg = JSON.parse(text); } catch (e) { return; }
        if (!msg) return;
        if (msg.event === 'open') {
            if (typeof msg.time === 'number') { openServer = msg.time; openLocal = Date.now(); }
            return;
        }
        if (msg.event !== 'message') return;                // keepalive and the rest carry nothing to play
        if (msg.id) lastId = msg.id;
        if (typeof msg.time === 'number' && serverNowS() - msg.time > MSG_MAX_AGE_S) {
            log.info('ntfy: old message ignored (' + Math.round(serverNowS() - msg.time) + ' s)');
            return;
        }
        st.lastMessageAt = Date.now();
        opts.onLink(String(msg.message || '').trim());
    }

    function connect() {
        if (req || retryTimer) return;
        const myGen = gen;
        const servers = readDnsServers(opts.dataDir);
        if (!servers.length) {
            st.sub = 'no dns';
            scheduleRetry('no uplink DNS (the uplink is offline)', myGen);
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
        openServer = null;                                   // a new connection has its own open event
        const r = https.request(reqOpts, (res) => {
            if (myGen !== gen) { res.resume(); return; }
            if (res.statusCode !== 200) {
                res.resume();
                return scheduleRetry('HTTP ' + res.statusCode, myGen);
            }
            st.sub = 'subscribed';
            st.subCount++;
            log.info('ntfy: subscribed (' + st.subCount + ')');
            // a silent connection (no data, not even keepalives) is dead: reconnect
            const idle = () => {
                clearTimeout(idleTimer);
                idleTimer = setTimeout(() => scheduleRetry('no data for ' + (NTFY_IDLE_MS / 1000) + ' s', myGen), NTFY_IDLE_MS);
            };
            idle();
            // the backoff resets only after the connection has held for a while (not on every short success)
            clearTimeout(stableTimer);
            stableTimer = setTimeout(() => { retryMs = RETRY_MIN_MS; }, NTFY_STABLE_MS);
            let buf = '';
            let data = [];
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
                if (myGen !== gen) return;
                idle();
                buf += chunk;
                let i;
                while ((i = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, i).replace(/\r$/, '');
                    buf = buf.slice(i + 1);
                    if (line === '') {
                        if (data.length) handleEvent(data.join('\n'), myGen);
                        data = [];
                    } else if (line.indexOf('data:') === 0) {
                        data.push(line.slice(5).replace(/^ /, ''));
                    }
                }
            });
            res.on('end', () => scheduleRetry('stream ended', myGen));
            res.on('error', (e) => scheduleRetry('stream error: ' + (e && e.message), myGen));
        });
        req = r;
        r.on('error', (e) => scheduleRetry('request error: ' + (e && e.message), myGen));
        r.end();
    }

    connect();
}

mgu.run({
    async start(ctx) {
        const { signals, log, settings } = ctx;
        // ---- the video: the renderer draws the screen (screens.js) with the frame file of the playback (playback.js)
        // PLACE: where the app's surface sits on the screen (screen px) and the scale of its logical design.
        // NOT YET CONFIRMED on the car: until it is, the surface sits at the origin at the design's own size.
        const PLACE = { x: 0, y: 0, w: screens.DESIGN.w, h: screens.DESIGN.h, scale: 1, ox: 0, oy: 0 };
        const VIDEO_ID = screens.VIDEO.id;
        const TEXT_MS = 250;                       // the status text is drawn 4 times a second; the video every frame
        const rlog = { info: (m) => log.info(m), warn: (m) => log.warn(m), error: (m) => log.warn(m) };
        const gpu = new RenderClient('youtube_player', rlog);
        gpu.on('ready', () => { gpu.place(PLACE); gpu.maxFps(playback.FPS); });
        gpu.connect();
        let play = null;
        let paused = false;      // the playback is paused: the app's page was left (ctx.ui.onVisible)

        function pausePlayback() {
            if (!play || paused) return;
            paused = true;
            play.pause();
            gpu.show(false);
        }

        function resumePlayback() {
            if (!play || !paused) return;
            paused = false;
            play.resume();
            gpu.show(true);
        }

        function startPlayback(streamUrl) {
            if (play) return;
            const ffmpegBin = path.join(__dirname, 'ffmpeg.wad');   // the static ffmpeg (kit/youtube-ffmpeg/build.sh), copied to the app root
            if (!fs.existsSync(ffmpegBin)) {
                setPhase('ERROR', 'ffmpeg.wad is missing (see kit/youtube-ffmpeg/README.md)');
                return;
            }
            const servers = readDnsServers(ctx.dataDir);
            if (!servers.length) {
                setPhase('ERROR', 'no uplink DNS for the stream');
                return;
            }
            let handle;
            try {
                handle = playback.start({
                    url: streamUrl,
                    ffmpegBin: ffmpegBin,
                    lookup: makeLookup(servers),
                    log: log,
                    onEnd: (why) => {
                        log.warn('playback ended: ' + why);
                        if (play !== handle) return;             // a playback that ended earlier must not stop a newer one
                        stopPlayback();
                        // a normal end of the video keeps READY; a failure is shown on the page
                        if (why !== 'ffmpeg ended') setPhase('ERROR', 'playback: ' + why);
                    },
                });
            } catch (e) {
                setPhase('ERROR', 'playback: ' + (e && e.message));
                return;
            }
            play = handle;
            paused = false;
            st.playing = true;
            gpu.video(VIDEO_ID, mgvf.videoPath(playback.VIDEO_NAME));
            gpu.show(true);
            if (!ctx.ui.isVisible('MAIN')) pausePlayback();     // started while another app's page is up
            log.info('playback started');
        }

        function stopPlayback() {
            if (play) play.stop();
            play = null;
            paused = false;
            st.playing = false;
            gpu.video(VIDEO_ID, null);
            gpu.show(false);
        }

        // the screen goes to the renderer only while a video plays; the status text stays on the app's own page.
        // The renderer ticks when it is ready for the next frame (renderd.js waiting): while a frame is still waiting
        // for that tick, the next one is skipped, so frames never pile up in the socket. A missing tick is covered
        // after FRAME_STALL_MS.
        let lastSent = 0;
        function drawFrame() {
            if (!play || paused || !gpu.ready) return;
            const now = Date.now();
            if (gpu.waiting && now - lastSent < FRAME_STALL_MS) return;
            lastSent = now;
            gpu.frame(screen.draw(st));
        }
        function setPhase(p, err) {
            st.phase = p;
            st.lastError = err || '';
            log.info('phase ' + p + (err ? ' ' + err : ''));
        }

        // speed gate: moving, or no valid speed, means no video
        function applyGate() {
            const wasAllowed = st.parked;
            st.gateOn = settings.get('parkedGate') !== false;
            // no speed signal at all (the subscription failed): video plays by default; a signal that is
            // there but unknown (invalid value, or not yet received) blocks it
            st.parked = !st.gateOn || st.speedFailed || (st.speedKmh !== null && st.speedKmh <= DRIVING_KMH);
            if (wasAllowed && !st.parked) stopPlayback();
            // the car parked with a link ready that was not played yet: play it now (resolved again when it is old)
            if (!wasAllowed && st.parked && st.phase === 'READY' && st.streamUrl && !play) {
                if (Date.now() - st.resolvedAt > STREAM_MAX_AGE_MS) requestResolve(st.lastLink);
                else startPlayback(st.streamUrl);
            }
        }

        let resolving = null;     // the yt-dlp process of the newest link
        let linkId = 0;           // a result counts only when its link is still the newest

        function requestResolve(message) {
            // the link is the first word of the message ("https://youtu.be/... a note" still plays)
            const pageUrl = String(message || '').trim().split(/\s+/)[0] || '';
            // a message that is not an https link (a test word, a note) is skipped: no state change, no error
            if (pageUrl.indexOf('https://') !== 0) {
                log.info('ntfy: skipped, not an https link');
                return;
            }
            st.lastLink = pageUrl;
            if (!isAllowedUrl(pageUrl)) {
                setPhase('ERROR', 'not a YouTube https link');
                return;
            }
            const id = ++linkId;
            if (resolving) resolving.kill();
            stopPlayback();
            setPhase('RESOLVING', '');
            resolving = resolveStream(pageUrl, log, (err, res) => {
                if (id !== linkId) return;
                resolving = null;
                if (err) {
                    setPhase('ERROR', err.message);
                    return;
                }
                st.title = res.title;
                st.streamUrl = res.url;
                st.resolvedAt = Date.now();
                setPhase('READY', '');
                if (st.parked) startPlayback(res.url);
            });
        }

        startSubscription({ topic: NTFY_TOPIC, dataDir: ctx.dataDir, log: log, onLink: requestResolve });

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
                st.speedFailed = true;
                applyGate();
            } else {
                log.info('speed subscribed');
            }
        }, (e) => {
            log.warn('speed NOT subscribed: ' + (e && e.message || e));
            st.speedFailed = true;
            applyGate();
        });

        function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            // no title row: the screen's own title bar is shown by the head unit (app.json "title"), and the rows
            // start right under the tab bar, as lane_change_alert does
            cv.text('link feed: ntfy.sh ' + st.sub, 48, 54, 22, t.dim);
            const speedTxt = st.speedKmh === null ? 'speed unknown' : 'speed ' + st.speedKmh.toFixed(0) + ' km/h';
            cv.text(speedTxt, 48, 100, 24, t.dim);
            const gateTxt = !st.gateOn ? 'speed gate OFF: video allowed while moving'
                : st.speedFailed ? 'no speed signal: video allowed'
                : (st.parked ? 'video allowed (parked)' : 'video blocked while moving or speed unknown');
            cv.text(gateTxt, 48, 150, 26, st.parked ? t.text : t.dim);
            cv.text('state ' + st.phase, 48, 200, 26, t.text);
            if (st.title) cv.text(st.title.slice(0, 70), 48, 240, 26, t.text);
            if (st.lastError) cv.text(st.lastError.slice(0, 90), 48, 280, 22, t.dim);
            return ctx.ui.image('MAIN_GFX', cv);
        }

        // leaving this page pauses the video; coming back resumes it
        ctx.ui.onVisible((name, v) => {
            if (name !== 'MAIN') return;
            if (v) resumePlayback(); else pausePlayback();
        });
        ctx.ui.onClick('BTN_SETTINGS', () => render());
        ctx.ui.onClick('BTN_ACTION', () => {
            if (resolving) { resolving.kill(); resolving = null; }
            linkId++;                              // a resolve still under way is ignored when it ends
            st.title = ''; st.streamUrl = ''; st.lastError = '';
            setPhase('IDLE', '');
            stopPlayback();
        });

        // ctx.loop(name, fps, fn): the second argument is frames per second (kit/runtime/mgu.js), not milliseconds.
        // Runs at the playback's rate, so a video frame goes out every tick; the text is redrawn every TEXT_MS.
        let lastText = 0;
        function tick() {
            drawFrame();
            const now = Date.now();
            if (now - lastText >= TEXT_MS) {
                lastText = now;
                render();
            }
        }
        ctx.loop('MAIN', playback.FPS, tick);
        log.info('youtube player started');
    },
});
