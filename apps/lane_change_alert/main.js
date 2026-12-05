'use strict';
/**
 * Lane Change Alert (lane_change_alert) 0.1.69 (diagnostic)
 * 0.1.69: the camera link of lane-camera-sidecar (status field 10: off, err, wait, ok, lost) is a Camera row on the
 *       Status page, so a missing camera can be seen from the car.
 * 0.1.68: the lane-camera-sidecar status (state, receive, analyse, phase, mapped, score, warn) is shown on the
 *       Status page and at the bottom of the Lane Warning page, so it can be read without a PC.
 *
 * 0.1.67: the sidecar warning (status warn 1) starts the CWA gong, INTERMITTENT, until warn is 0 (stopGong);
 * the Settings item warnSound (off by default) enables it. The gong identifier and handle are not confirmed on the car.
 * 0.1.67: the control for lane-camera-sidecar is sent every 0.5 s on its command socket ("set <0|1> <left|right|none>":
 * receive while the speed is at or above the Settings value speedThreshold (10..40 km/h, default 25), analyse the turn
 * signal side while receiving); stale after 1 s.
 * 0.1.67: the drive log is written again (0.1.66 had no tags, so it wrote only the start line). It holds the speed
 * (statusCarSpeed2), the turn signal lever byte (IndicatorSteeringColumn, left 0x0C, right 0x03; confirmed on the car)
 * and the blinker side as blk=left|right|none. A state line is written twice a second, and every lever arrival too.
 *
 * 0.1.66: the fused object list, the merged object list and the object assignment (FusedSensorDetectionData objects,
 * DAADataServer ObjectListMerged and ObjectAssignment) are no longer subscribed: no signal arrived on the drive of 2026-12-04.
 * The Live Data page goes with them (the pages are Status, Log, Live Lane, Lane Warning).
 *
 * 0.1.65: the signals of the car's driver assistance (blind-spot and lane-change warning: LateralCollisionAvoidance event
 * and qualifier field, AssistedDrivingViewLateralCollisionAvoidance, the side collision setting, the lateral display
 * arrows and lane markings) are no longer subscribed: this car has no Driving Assistant Plus, so they never arrive.
 * The blink gong is removed with them. The test gong button stays.
 *
 * 0.1.64: the object assignment (DAADataServer event ObjectAssignment: lane assignment, distance to the boundaries, the
 * lateral and longitudinal position and speed in the lane frame) is subscribed, written to drive_log.txt with the speed,
 * and shown on the Live Data page as a third panel.
 *
 * 0.1.63: a Live Data page (page 2): the fused object list and the merged object list, every field of the latest arrival,
 * one row per object. The Log page shows only the signals that are subscribed now. The lanes detection and the lane
 * boundaries are no longer written to the app log or to lane_detail.log (they still feed the Live Lane page).
 *
 * 0.1.62: the side objects (FASuS objectDataSide, ParkingObjects) and the side protection (FASuS statusDistanceSide,
 * the Live Flank page) are removed: they are parking-assistant data, too sparse and too low-speed for a lane change
 * warning. Added: the fused object list (FusedSensorDetectionData, event objects) and the merged object list
 * (DAADataServer, event ObjectListMerged); both are counted on the Status page and written to drive_log.txt with the speed.
 *
 * 0.1.61: a drive log (drive_log.txt in the app data folder): every arrival of objD, objP, protL and protR is one text line
 * with the time, the vehicle speed (Vehicle2 statusCarSpeed2, km/h assumed: raw value and km/h) and the payload, for a
 * drive. Rotated at 10 MB (the old file is kept as drive_log.txt.1).
 * 0.1.60: the Live Flank page (page 2) and the Lane Warning page (page 4) are drawn every 0.1 s (10 fps); the other pages every 0.5 s.
 * 0.1.59: the Live Flank bar assumes 255 = no object and 0 = closest (both assumed, not confirmed).
 * 0.1.58: the Live Flank zones are labelled 1: to 6: under each side.
 * 0.1.57: the Live Ultrasound page is 'Live Flank': the six flank protection zones of each side (protL = Driver side,
 * protR = Passenger side), with a bar for closeness (lower value = closer, assumed).
 * 0.1.56: a signal's value is stored before its log text is made, and the text never throws; the status shows the handler
 * errors of the side objects (errs), so a value that stops can be traced.
 * 0.1.55: the Log tab shows only the DG objD / DG objP lines. Live Ultrasound lists every field of the last signal, one row
 * per object, nearest first; a row is gone when the last signal has no data for it.
 * 0.1.54: the Lane Warning page draws a road in perspective (lane lines, tinted target lane, chevron, our car from behind).
 * 0.1.53: the app needs the GPU renderer (idrive7-renderd, app.json requires). The Lane Warning page draws every 0.1 s.
 * 0.1.52: the Lane Warning page is drawn at 10 fps (every 0.1 s); the other pages every 0.5 s.
 * 0.1.51: a 'Lane Warning' page. The turn lever picks the side (left = Driver side, right = Passenger side). A valid side
 * object on that side is a warning (red); none is a clear lane change (green arrow). The lanes detection draws the lanes.
 * The warning is a page for now, not a cluster or popup.
 * 0.1.50: the turn signal lever decides the highlight on the Live Ultrasound page: left (0x04, 0x08) lights the Driver
 * label, right (0x01, 0x02) lights the Passenger label. The raw lever byte line is gone.
 * 0.1.49: the 'Live Data' page is 'Live Ultrasound'; a new 'Live Lane' page decodes LanesDetection (ego, left, right lane)
 * and LaneBoundaries (front boundary, its properties and recognition). Each arrival is also written, at most once a second,
 * with its full payload to lane_detail.log (its own file, rotated at 4 MB).
 * 0.1.48: the screen is drawn at most every 0.5 s (was 1 s).
 * 0.1.47: the Live Data page also shows the turn signal lever (de.bmw.body.Light IndicatorSteeringColumn, raw byte).
 * 0.1.46: a Live Data page: the side ultrasonic object of the passenger (left) and the driver (right) side, with the
 * object nearest to the car (the first measured point, Corner1). Invalid values (X 4095, Y 2047) are left out.
 * 0.1.45: also subscribes to the LaneBoundaries event (the lane boundaries; before, only LaneChange was subscribed).
 * Its arrivals are logged at the first 5 and then every 50th, so the log file does not fill with them.
 * 0.1.44: the screen is drawn once a second at most (taps, scrolls and tabs still draw at once), as traffic_guidance does.
 * 0.1.43: the Log tab also leaves out the SDK_ERROR, SDK_WARN and renderd: lines.
 * 0.1.42: the Log tab leaves out the platform's 'loop MAIN' errors, 'display:' lines and their stack lines.
 * 0.1.41: the events array restored (0.1.40 on the car was built without it, so the screen stayed empty).
 *
 * 0.1.40: drawn like traffic_guidance: the Drive Recorder look (drTheme), the page shifted up under the tab bar
 * (shifted), frames sent with present() (an unchanged frame is not sent again).
 * 0.1.39: the Log page scrolls (drag up or down; it shows the newest lines first).
 * 0.1.38: page tabs in the car's header: Status (the counters) and Log (the last lines of the app log).
 * 0.1.36: the 1 Hz read of the qualifier field is removed (the unit has no such field; reads only failed).
 * 0.1.35: raw arrival counts from the signal layer (before the handler) are shown on the screen.
 *
 * 0.1.34: the qualifier field is read once a second (signals.get: its value now, logged when it changes) and the power state
 * (Lifecycle.powerStateDetailed) is logged when it changes, so a read can be compared with the car's state.
 *
 * When the blind-spot warning starts to flash on the exterior mirror (LateralCollisionAvoidance event, mirror level 2),
 * the car's warning gong is requested once (IGPCommand.requestGong, single), if the setting "Warning sound" is CWA or WA.
 *
 * 0.1.31 is diagnostic (the lane-change setting is left out; the lateral display fields, laneChange, the fused event, the lanes and the boundaries LaneChange events are counted): besides the blind-spot event and its field, it reads the car's lane-change warning setting and
 * watches the other lane-change and lateral display signals of the catalog, and counts what arrives. The main screen
 * shows the counts; every line also goes to lane_change_alert.log (the newest 512 KB; one old file kept).
 *
 * A separate app on purpose: a fault here must never take the navigation (traffic_guidance) down.
 * Node 8 syntax only. ASCII text only (the car's font has no Korean glyphs).
 */
const mgu = require('./kit/mgu');
const fs = require('fs');
const net = require('net');
const path = require('path');
const G = require('./kit/gauges');

const SIG_LIFECYCLE = 'de.bmw.infotainment.lifecycle.lifecycle.Lifecycle';
const SIG_GONG = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';
const EV_GONG = 'gongStatusChangeAndConfirmation';
const SIG_LCI = 'de.bmw.environmentalmodel.LaneChangeInformation';
const EV_LCI = 'laneChange';
const SIG_ROAD = 'de.bmw.environmentalmodel.Road';
const EV_FUSED = 'LaneChangeFused';
const SIG_LANES = 'de.bmw.environmentalmodel.Lanes';
const SIG_LB = 'de.bmw.environmentalmodel.LaneBoundaries';
const SIG_LIGHT = 'de.bmw.body.Light';   // the steering column levers (turn signal lever)
const SIG_VEH = 'de.bmw.infotainment.vehicle.Vehicle2';   // the vehicle speed (statusCarSpeed2)
const INST = '1';
const GONG_HANDLE = 1;
const GONG_LOCATION = 0, GONG_IDENTIFIER = 0;   // not in the catalog: set on the car (see README)
const EVENTS_MAX = 40;
const W = 1600, H = 520;

const pad = (n) => (n < 10 ? '0' : '') + n;
const hms = (t) => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 1000)) + ' s ago' : 'never');
const trim = (s, n) => (String(s).length > n ? String(s).slice(0, n - 3) + '...' : String(s));
const errText = (e) => (e && e.message ? e.message : String(e));

// Look of the Drive Recorder app (black, amber accent, underline tabs, rounded cards), as traffic_guidance.
const DR_STYLE = { bg: '#000000', card: '#16161b', track: '#2b2b33', text: '#ffffff', dim: '#9d9da6', accent: '#ffb000', sel: '#ffb000' };
function drTheme(base) { return Object.assign({}, base, DR_STYLE); }
// The page is drawn SHIFT_UP px higher: the title row is gone, so the rows start right under the tab bar.
// Only text, fills, rounded boxes and clips move; the tab bar is drawn at its own place (cv.raw).
const SHIFT_UP = 56;
function shifted(cv) {
    return new Proxy(cv, {
        get(t, k) {
            if (k === 'raw') return t;
            const v = t[k];
            if (typeof v !== 'function') return v;
            if (k === 'text') return (str, x, y, ...r) => t.text(str, x, y - SHIFT_UP, ...r);
            if (k === 'fillRect') return (x, y, w, h, c) => t.fillRect(x, y - SHIFT_UP, w, h, c);
            if (k === 'roundRect') return (x, y, w, h, r, c) => t.roundRect(x, y - SHIFT_UP, w, h, r, c);
            if (k === 'clip') return (x, y, w, h) => t.clip(x, y - SHIFT_UP, w, h);
            return v.bind(t);
        },
    });
}

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const startedAt = Date.now();

        // ----- log file: every line below, timestamped -----
        const LOG_FILE = path.join(ctx.dataDir, 'lane_change_alert.log');
        const LOG_MAX = 512 * 1024;
        function fileLog(line) {
            try {
                let size = 0;
                try { size = fs.statSync(LOG_FILE).size; } catch (e) { size = 0; }
                if (size > LOG_MAX) { try { fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch (e) { /* keep going */ } }
                fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' ' + line + '\n');
            } catch (e) {
                log.warn('file log: ' + e);
            }
        }

        // ----- counters (main screen) -----
        const events = [];
        const PAGES = ['Status', 'Log', 'Live Lane', 'Lane Warning'];
        let page = 0;
        let logCache = null, logCacheAt = 0;
        let lastDrawAt = 0;   // when the screen was last drawn
        const LOG_ROWS = 18, LOG_LINE_H = 19;
        let logY = 0, logDrag = null;   // lines scrolled back from the newest; the drag in progress

        // the last n lines of the app log (reads only the end of the file, at most 32 KB)
        function tailLog(file, n) {
            try {
                const fd = fs.openSync(file, 'r');
                const size = fs.fstatSync(fd).size, len = Math.min(size, 32768);
                const buf = Buffer.alloc(len);
                fs.readSync(fd, buf, 0, len, size - len);
                fs.closeSync(fd);
                return buf.toString('utf8').split('\n').filter(Boolean).slice(-n);
            } catch (e) {
                return ['(no log file yet: ' + (e && e.code ? e.code : e) + ')'];
            }
        }

        // page tabs in the car's header (only the HMI header takes them)
        function tabs(cv, t) {
            if (!cv.chrome) return;
            G.frame(cv.raw || cv, t, PAGES, page, []);
        }

        // the Log page: only the DG lines of the signals that are subscribed now (NO_LOG signals are never written)
        function loggedLine(l) {
            const tags = Object.keys(dg).filter((k) => dg[k].ok === true && !NO_LOG[k]);
            return tags.length > 0 && new RegExp('DG (' + tags.join('|') + ') ').test(l);
        }
        // the Log page: the app log's last lines, re-read at most every 2 s
        function drawLog(cv, t) {
            const now = Date.now();
            if (!logCache || now - logCacheAt > 2000) { logCache = tailLog(LOG_FILE, 400).filter(loggedLine); logCacheAt = now; }
            const n = logCache.length, max = Math.max(0, n - LOG_ROWS);
            logY = Math.max(0, Math.min(max, logY));
            const end = n - logY, start = Math.max(0, end - LOG_ROWS);
            cv.text('App log, lines ' + (start + 1) + '-' + end + ' of ' + n + (logY ? '' : ', newest'), 48, 124, 20, t.dim);
            logCache.slice(start, end).forEach((l, i) => cv.text(trim(l, 150), 48, 150 + i * LOG_LINE_H, 16, t.text));
        }
        const stats = {
            gongSent: 0, gongOk: 0, gongFail: 0, lastGong: '', lastGongAt: 0, lastGongResult: '', lastGongError: '',
            gongStatus: 0, lastGongStatus: '',
        };
        // the diagnostic signals: name -> { ok, err, n, last, at }
        const dg = {};
        // signals that are subscribed but not written to the app log (too many arrivals; the Live pages still show them)
        const NO_LOG = { lanesDet: true, bounds: true };

        function note(s) {
            events.push({ t: Date.now(), s: s });
            if (events.length > EVENTS_MAX) events.shift();
            log.info(s);
            fileLog(s);
        }

        fileLog('app started 0.1.46, log file ' + LOG_FILE);

        // ----- the gong: one place sends every request and counts it -----
        let gongP = null;
        function gongProxy() {
            return gongP ? Promise.resolve(gongP) : ctx.signals.proxy(SIG_GONG, INST).then((p) => { gongP = p; return p; });
        }
        function sendGong(label, method, args) {
            stats.gongSent++;
            stats.lastGong = label;
            stats.lastGongAt = Date.now();
            stats.lastGongResult = 'waiting for the car';
            stats.lastGongError = '';
            return gongProxy()
                .then((p) => ctx.signals.call(p, method, args, 5000))
                .then(() => { stats.gongOk++; stats.lastGongResult = 'accepted'; note(label + ': accepted by the car'); },
                    (e) => { stats.gongFail++; stats.lastGongResult = 'REFUSED'; stats.lastGongError = errText(e); note(label + ': REFUSED: ' + errText(e)); });
        }
        // ----- diagnostics: the lane-change information event (step 2 of adding signals back one at a time) -----
        dgEvent('info', SIG_LCI, EV_LCI);
        dgEvent('fused', SIG_ROAD, EV_FUSED);
        dgEvent('lanes', SIG_LANES, 'LaneChange');
        dgEvent('bound', SIG_LB, 'LaneChange');
        dgEvent('bounds', SIG_LB, 'LaneBoundaries');
        dgEvent('lanesDet', SIG_LANES, 'LanesDetection');
        dg.lanesDet.quiet = true;
        if (dg.bounds) dg.bounds.quiet = true;
        // ----- drive log: speed, turn signal lever and blinker side (blk), twice a second and at every lever arrival -----
        const DRIVE_FILE = path.join(ctx.dataDir, 'drive_log.txt');
        const DRIVE_MAX = 10 * 1024 * 1024;
        const DRIVE_TAGS = { stalk: true };
        let speedRaw = null, speedKmh = null;
        function driveLog(tag, v) {
            const blk = leverSide() || 'none';
            try {
                let size = 0;
                try { size = fs.statSync(DRIVE_FILE).size; } catch (e) { size = 0; }
                if (size > DRIVE_MAX) { try { fs.renameSync(DRIVE_FILE, DRIVE_FILE + '.1'); } catch (e) { /* keep going */ } }
                const kmh = speedKmh === null ? 'na' : speedKmh.toFixed(1);
                fs.appendFileSync(DRIVE_FILE, new Date().toISOString() + ' ' + tag + ' kmh=' + kmh + ' raw=' + speedRaw + ' blk=' + blk + ' ' + showSafe(v, 3000) + '\n');
            } catch (e) {
                log.warn('drive log: ' + e);
            }
        }
        driveLog('start', 'lane_change_alert 0.1.68');
        setInterval(() => driveLog('state', (dg.stalk && dg.stalk.value) || null), 500);

        // ----- lane-camera-sidecar control, every 0.5 s on its command socket:
        //   set <receive 0|1> <analyse left|right|none>
        // receive = speed at or above the threshold; analyse = the turn signal side while receiving.
        // Lever 0x04/0x01 (5 blinks, then off) and 0x08/0x02 (continuous) both count as on.
        // Unknown speed, speed below the threshold, or lever off send 0 / none (stop).
        const SIDECAR_CMD = '/dev/shm/lane-camera-sidecar/cmd.sock';
        // the Settings value (10..40 km/h, step 5); anything else falls back to 25
        function speedThreshold() {
            const v = Number(settings.get('speedThreshold'));
            return [10, 15, 20, 25, 30, 35, 40].indexOf(v) >= 0 ? v : 25;
        }
        function sendSidecar() {
            const receive = speedKmh !== null && speedKmh >= speedThreshold();
            const side = receive ? (leverSide() || 'none') : 'none';
            try {
                const c = net.connect(SIDECAR_CMD);
                c.on('error', () => { /* sidecar not running: ignore */ });
                c.end('set\t' + (receive ? 1 : 0) + '\t' + side + '\n');
            } catch (e) {
                log.warn('sidecar: ' + e);
            }
        }
        setInterval(sendSidecar, 500);

        // ----- lane-camera-sidecar warning: read its status every 0.5 s; warn 1 starts the CWA gong
        //       (INTERMITTENT, repeats until stopGong), warn 0 stops it. Off unless Settings "warnSound". -----
        const STATUS_SOCK = '/dev/shm/lane-camera-sidecar/ctl.sock';
        let sidecarWarn = false, gongPlaying = false;
        let sidecarSeen = null;   // { at, f }: the last read; f = the fields of the status line, or null when no answer
        function sidecarText() {
            if (!sidecarSeen) return 'not read yet';
            if (!sidecarSeen.f) return 'no answer (not running?), last try ' + ago(sidecarSeen.at, Date.now());
            const f = sidecarSeen.f;
            return 'state ' + f[2] + ', receive ' + f[3] + ', analyse ' + f[4] + ', phase ' + f[5] +
                ', mapped ' + f[6] + ', score ' + f[7] + ', warn ' + f[8];
        }
        // the camera link (status field 10, from sidecar 0.1.3): off, err, wait, ok, lost; an older sidecar has none
        function cameraText() {
            if (!sidecarSeen) return 'not read yet';
            if (!sidecarSeen.f) return 'no sidecar answer';
            const c = sidecarSeen.f[9];
            const names = {
                off: 'off (not used)',
                err: 'refused by the bridge (see the sidecar journal)',
                wait: 'joined the stream, no picture data yet',
                ok: 'receiving picture data',
                lost: 'joined, but no picture data for over 1 s',
                na: 'unknown',
            };
            return names[c] || 'unknown (sidecar too old?)';
        }
        function readSidecarWarn() {
            return new Promise((resolve) => {
                let buf = '';
                const c = net.connect(STATUS_SOCK);
                const done = (line) => { resolve(line); c.destroy(); };
                c.setTimeout(400, () => done(null));
                c.on('data', (d) => { buf += d.toString(); });
                c.on('end', () => done(buf));
                c.on('error', () => done(null));
            }).then((line) => {
                const f = line && line.trim() ? line.trim().split('\t') : null;
                const ok = !!f && f.length >= 9 && f[0] === 'status';
                sidecarSeen = { at: Date.now(), f: ok ? f : null };
                return ok && f[8] === '1';   // no sidecar, or no answer: no warning
            });
        }
        function updateGong(warn) {
            const want = warn && settings.get('warnSound') === true;
            if (want && !gongPlaying) {
                gongPlaying = true;
                sendGong('sidecar requestGong CWA INTERMITTENT', 'requestGong', {
                    location: GONG_LOCATION, identifier: GONG_IDENTIFIER, handle: GONG_HANDLE,
                    duration: 'INTERMITTENT', type: 'CWA', distance: 0, angle: 0 })
                    .then(() => { if (stats.lastGongResult === 'REFUSED') gongPlaying = false; });   // sendGong reports its own errors
            } else if (!want && gongPlaying) {
                gongPlaying = false;
                sendGong('sidecar stopGong', 'stopGong', { identifier: GONG_IDENTIFIER, handle: GONG_HANDLE });
            }
        }
        let warnBusy = false;
        setInterval(() => {
            if (warnBusy) return;
            warnBusy = true;
            readSidecarWarn().then((w) => { sidecarWarn = w; updateGong(sidecarWarn); }).then(() => { warnBusy = false; }, () => { warnBusy = false; });
        }, 500);
        Promise.resolve(ctx.signals.watch(SIG_VEH, INST, { statusCarSpeed2: (v) => {
            const s = (Array.isArray(v) ? v[0] : v) || {};
            const c = s.speedVehicleCentreOfGravity;
            speedRaw = c === undefined ? null : c;
            speedKmh = typeof c === 'number' && c !== 65535 ? c * 0.015625 : null;
        } }, log)).then(() => note('speed subscribed'), (e) => note('speed NOT subscribed: ' + errText(e)));
        dgField('stalk', SIG_LIGHT, 'IndicatorSteeringColumn');

        // ----- diagnostics: the blind-spot field and the other lane-change signals; each arrival is counted and logged -----
        function dgInit(name) { dg[name] = { ok: null, err: '', n: 0, last: '', at: 0 }; }
        // the value is stored first, and the text for the log never throws (a BigInt or a cycle would stop the value otherwise)
        function showSafe(x, n) {
            try { return trim(JSON.stringify(x, (k, val) => (typeof val === 'bigint' ? val.toString() : val)), n); } catch (e) { return '<unprintable: ' + e + '>'; }
        }
        function dgHit(name, v) {
            const r = dg[name];
            r.n++;
            r.at = Date.now();
            r.value = v;
            r.last = showSafe(v, 160);
            if (DRIVE_TAGS[name]) driveLog(name, v);
            if (NO_LOG[name]) return;
            if (r.quiet && r.n > 5 && r.n % 50 !== 0) return;
            fileLog('DG ' + name + ' #' + r.n + ' ' + showSafe(v, 600));
        }
        function dgDone(name, ok, e) {
            dg[name].ok = ok;
            dg[name].err = ok ? '' : errText(e);
            note(name + (ok ? ' subscribed' : ' NOT subscribed: ' + dg[name].err));
        }
        function dgField(name, iface, field) {
            dgInit(name);
            Promise.resolve(ctx.signals.watch(iface, INST, { [field]: (v) => dgHit(name, v) }, log))
                .then(() => dgDone(name, true), (e) => dgDone(name, false, e));
        }
        function dgEvent(name, iface, ev) {
            dgInit(name);
            ctx.signals.proxy(iface, INST)
                .then((p) => ctx.signals.on(p, ev, (v) => dgHit(name, v), log))
                .then(() => dgDone(name, true), (e) => dgDone(name, false, e));
        }
        function dgCount(name) { return dg[name] ? dg[name].n : 0; }
        // the diagnostic signals on the Status page: only the ones that arrive (a signal that never came is not shown)
        function receivedRows(now) {
            const out = [];
            if (dgCount('bounds') > 0) out.push(['Lane boundaries', 'arrived ' + dgCount('bounds') + ', last ' + (dg.bounds && dg.bounds.at ? ago(dg.bounds.at, now) : 'never')]);
            const lc = [['laneChange', 'info'], ['fused', 'fused'], ['lanes', 'lanes'], ['bound', 'bound']]
                .filter((q) => dgCount(q[1]) > 0).map((q) => q[0] + ' ' + dgCount(q[1]));
            if (lc.length) out.push(['LC info', lc.join(', ')]);
            return out;
        }
        // the power state, logged when it changes: the reads above can be compared with the car's state
        let powerState = '';
        ctx.signals.watch(SIG_LIFECYCLE, 'Front', {
            powerStateDetailed: (v) => { const s = JSON.stringify(v); if (s !== powerState) { powerState = s; fileLog('POWER ' + trim(s, 300)); } },
        }, log).then((r) => { if (r && r.error) note('power state NOT subscribed: ' + r.error); }).catch((e) => note('power state NOT subscribed: ' + errText(e)));

        // ----- the car's own gong status events (any identifier): they come only when a gong plays -----
        ctx.signals.proxy(SIG_GONG, INST)
            .then((p) => { gongP = p; return ctx.signals.on(p, EV_GONG, (v) => {
                stats.gongStatus++;
                const raw = JSON.stringify(v);
                stats.lastGongStatus = trim(raw, 100);
                fileLog('gong status #' + stats.gongStatus + ' ' + trim(raw, 400));
                if (stats.gongStatus <= 5) log.info('gong status #' + stats.gongStatus + ' ' + trim(raw, 400));
            }, log); })
            .then(() => note('gong status subscribed'))
            .catch((e) => note('gong status NOT subscribed: ' + errText(e)));

        // ----- test button: one CWA gong, then stop after 3 s; the same counters -----
        function testGong() {
            note('test: requestGong CWA single');
            sendGong('TEST requestGong CWA', 'requestGong', {
                location: GONG_LOCATION, identifier: GONG_IDENTIFIER, handle: GONG_HANDLE,
                duration: 'SINGLE', type: 'CWA', distance: 0, angle: 0 })
                .then(() => setTimeout(() => {
                    sendGong('TEST stopGong', 'stopGong', { identifier: GONG_IDENTIFIER, handle: GONG_HANDLE });
                }, 3000));
        }

        // the frame goes to the car only when it changed (traffic_guidance's present)
        let lastFrame = null;
        function present(raw) {
            let now = null;
            if (raw && typeof raw.words === 'function') { const w = raw.words(); now = Buffer.from(w.buffer, w.byteOffset, w.byteLength); }
            else if (raw && raw.d) now = Buffer.from(raw.d.buffer, raw.d.byteOffset, raw.d.length);
            if (!now) return ui.image('MAIN_GFX', raw);
            if (lastFrame && Buffer.compare(lastFrame, now) === 0) return Promise.resolve();
            const snap = Buffer.from(now);
            return Promise.resolve(ui.image('MAIN_GFX', raw)).then(() => { lastFrame = snap; });
        }

        // ----- screen -----
        function render() {
            lastDrawAt = Date.now();
            const t = drTheme(ctx.theme());
            const now = Date.now();
            const cv = shifted(ctx.canvas(W, H).clear(t.bg));
            tabs(cv, t);
            if (page === 1) { drawLog(cv, t); return present(cv.raw); }
            if (page === 2) { drawLane(cv, t); return present(cv.raw); }
            if (page === 3) { drawWarn(cv, t); return present(cv.raw); }
            cv.fillRect(48, 98, 1504, 2, t.track);
            // the last refusal's full text, in two lines of 110 characters
            const reason = stats.lastGongError || '';
            const reasonLines = [reason.slice(0, 90), reason.slice(90, 180)];
            const rows = [
                ['App', 'running, up ' + Math.round((now - startedAt) / 1000) + ' s'],
                ['Sidecar', sidecarText()],
                ['Camera', cameraText()],
                ...receivedRows(now),
                ['Gong requests', 'sent ' + stats.gongSent + ', accepted ' + stats.gongOk + ', refused ' + stats.gongFail],
                ['Last gong', stats.lastGong ? hms(stats.lastGongAt) + '  ' + stats.lastGong + '  ' + stats.lastGongResult : '-'],
                ['Reason', reasonLines[0] || '-'],
                ['', reasonLines[1] || ''],
                ['Car gong status', stats.gongStatus ? stats.gongStatus + ' events, last ' + stats.lastGongStatus : 'none yet'],
            ];
            // 10 rows at most: 36 px apart, 26 px text, so the last one stays above the footer lines at 478
            rows.forEach((row, i) => {
                const y = 124 + i * 36;
                const second = row[0] === '';   // the second line of the reason
                if (!second) cv.text(row[0], 48, y, 26, t.dim);
                cv.text(row[1] === '-' || row[0] === 'Reason' || second ? row[1] : trim(row[1], 80), second ? 48 : 330, y, 26, t.text);
            });
            cv.text('Log file: ' + trim(LOG_FILE, 110), 48, 478, 20, t.dim);
            cv.text(events.length ? hms(events[events.length - 1].t) + '  ' + trim(events[events.length - 1].s, 110) : 'no events yet', 48, 504, 20, t.dim);
            return present(cv.raw);
        }

        // a field of a decoded struct, by its catalog name (exact, else the key that ends with it)
        const pk = (o, name) => {
            if (!o || typeof o !== 'object') return undefined;
            if (name in o) return o[name];
            const k = Object.keys(o).find((key) => key.endsWith(name));
            return k ? o[k] : undefined;
        };
        const one = (v) => (Array.isArray(v) ? v[0] : v) || null;
        const num = (x, d) => (typeof x === 'number' ? x.toFixed(d) : '--');
        const str = (x) => (x === undefined || x === null ? '--' : String(x));
        function laneLine(label, l) {
            if (!l || typeof l !== 'object') return label + ': --';
            return label + ': type ' + str(pk(l, 'laneType')) + ', p ' + num(pk(l, 'lane_existence_probability'), 2) + ', type p ' + num(pk(l, 'lane_type_existence_probability'), 2);
        }
        function drawLane(cv, t) {
            const now = Date.now();
            const ld = one(dg.lanesDet && dg.lanesDet.value);
            const bd = one(dg.bounds && dg.bounds.value);
            const bf = one(pk(bd, 'laneBoundaryFront'));
            const rec = one(pk(bd, 'laneRecognitionFront'));
            const prop = one(pk(bd, 'laneBoundaryPropertiesFront'));
            const pt = one(pk(bf, 'pointSegment1')), base = one(pk(bf, 'baseSegment1')), par1 = one(pk(bf, 'parametersSegment1'));
            cv.text('Live lane: lanes detection and the front lane boundary (decoded)', 48, 124, 24, t.dim);
            cv.roundRect(48, 170, 732, 330, 14, t.card);
            cv.roundRect(820, 170, 732, 330, 14, t.card);
            cv.text('Lanes (LanesDetection)', 76, 220, 36, t.text, { font: 'bold' });
            cv.text(laneLine('Ego', pk(ld, 'laneEgo')), 76, 280, 28, t.text);
            cv.text(laneLine('Left', pk(ld, 'laneLeft')), 76, 325, 28, t.text);
            cv.text(laneLine('Right', pk(ld, 'laneRight')), 76, 370, 28, t.text);
            cv.text('Ego lane width ' + num(pk(rec, 'widthEgoLane'), 2), 76, 415, 28, t.text);
            cv.text('arrivals ' + (dg.lanesDet ? dg.lanesDet.n : 0) + (dg.lanesDet && dg.lanesDet.at ? ', last ' + ago(dg.lanesDet.at, now) : ''), 76, 470, 22, t.dim);
            cv.text('Lane boundary (LaneBoundaries)', 848, 220, 36, t.text, { font: 'bold' });
            cv.text('id ' + str(pk(bf, 'id')) + ', model ' + str(pk(bf, 'modelQualifier')) + ', p ' + num(pk(bf, 'existenceProbability'), 2), 848, 280, 28, t.text);
            cv.text('point x ' + num(pk(pt, 'x'), 2) + ', y ' + num(pk(pt, 'y'), 2), 848, 325, 28, t.text);
            cv.text('angle ' + num(pk(base, 'angle'), 3) + ', curvature ' + num(pk(base, 'curvature'), 4), 848, 370, 28, t.text);
            cv.text('curv change ' + num(pk(par1, 'curvatureChange'), 5) + ', length ' + num(pk(par1, 'validLength'), 1) + ', width ' + num(pk(prop, 'width'), 2), 848, 415, 28, t.text);
            cv.text('arrivals ' + (dg.bounds ? dg.bounds.n : 0) + (dg.bounds && dg.bounds.at ? ', last ' + ago(dg.bounds.at, now) : ''), 848, 470, 22, t.dim);
        }

        let warnState = '';
        // ----- Lane Warning: a road in perspective; the shapes are the recorder's (quad, line, fill), so their y is offset by SHIFT_UP here -----
        // shared drawing of the Lane Warning page: a road in perspective, the target lane tinted, a chevron, our car from behind
        const WARN_GREEN = '#33d17a', WARN_RED = '#ff3b30', WARN_DIM = '#3a3a44';
        const VY = 110, YB = 440, YT = 170;            // vanishing point height, road bottom, road top (page coordinates)
        const roadX = (off, y) => 800 + off * (y - VY) / (YB - VY);   // a lateral offset at the bottom edge, at height y
        function wquad(cv, a, b, c) {                  // the road strip between two lateral offsets
            cv.raw.quad([[roadX(a, YB), YB - SHIFT_UP], [roadX(b, YB), YB - SHIFT_UP], [roadX(b, YT), YT - SHIFT_UP], [roadX(a, YT), YT - SHIFT_UP]], c);
        }
        function wline(cv, off, wB, wT, c) {           // a straight lane line, wide at the bottom, narrow at the top
            const N = 14;
            for (let i = 0; i < N; i++) {
                const y0 = YB - (YB - YT) * i / N, y1 = YB - (YB - YT) * (i + 1) / N;
                const w = wB + (wT - wB) * (i + 0.5) / N;
                cv.raw.line(roadX(off, y0), y0 - SHIFT_UP, roadX(off, y1), y1 - SHIFT_UP, w, c);
            }
        }
        function arrowPoly(cv, cx, cy, dir, c) {       // a chevron-style arrow pointing dir (-1 left, +1 right)
            const p = (dx, dy) => [cx + dir * dx, cy + dy - SHIFT_UP];
            cv.raw.fill([p(-60, -16), p(10, -16), p(10, -44), p(60, 0), p(10, 44), p(10, 16), p(-60, 16)], c);
        }
        function paintWarn(cv, t, inp) {
            const lever = inp.lever, near = inp.near;
            const state = !lever ? 'idle' : (!inp.objectsKnown ? 'nodata' : (near ? 'warn' : 'clear'));
            const hot = state === 'warn' ? (inp.flashOn ? WARN_RED : WARN_DIM) : (state === 'clear' ? WARN_GREEN : t.text);
            const tint = state === 'warn' ? (inp.flashOn ? '#3a1412' : '#18181e') : (state === 'clear' ? '#0f2619' : null);
            const tgt = lever === 'left' ? [-520, -190] : (lever === 'right' ? [190, 520] : null);
            const lightL = inp.pl >= 0.5 ? t.text : WARN_DIM, lightR = inp.pr >= 0.5 ? t.text : WARN_DIM;
            // the road, the target lane tinted, then the lines
            wquad(cv, -520, 520, '#0d0d12');
            if (tgt && tint) wquad(cv, tgt[0], tgt[1], tint);
            wline(cv, -520, 9, 4, lever === 'left' ? hot : lightL);
            wline(cv, -190, 8, 3, lever === 'left' ? hot : t.text);
            wline(cv, 190, 8, 3, lever === 'right' ? hot : t.text);
            wline(cv, 520, 9, 4, lever === 'right' ? hot : lightR);
            // the chevron and, on a warning, the vehicle in the target lane
            if (tgt) {
                const mid = (tgt[0] + tgt[1]) / 2;
                if (state !== 'idle') arrowPoly(cv, roadX(mid, 300), 300, lever === 'left' ? -1 : 1, hot);
                if (state === 'warn') {
                    const x = roadX(mid, 250);
                    cv.roundRect(x - 30, 236, 60, 40, 10, WARN_RED);
                    cv.roundRect(x - 24, 242, 48, 26, 8, '#0d0d12');
                }
            }
            // our car from behind
            cv.roundRect(716, 344, 168, 96, 28, '#2b2b33');
            cv.roundRect(740, 356, 120, 36, 12, '#0b0b0e');
            cv.roundRect(724, 404, 40, 14, 6, '#ff3b30');
            cv.roundRect(836, 404, 40, 14, 6, '#ff3b30');
            // the text
            const head = state === 'warn' ? 'WARNING: vehicle on the ' + lever.toUpperCase() + ' side'
                : state === 'clear' ? 'Clear to change ' + lever
                : state === 'nodata' ? 'Turn signal on: no side object data in this build'
                : 'No turn signal: lane change not requested';
            cv.text(head, 48, 124, 32, state === 'warn' ? WARN_RED : (state === 'clear' ? WARN_GREEN : t.text), { font: 'bold' });
            cv.text('Side objects: no input since 0.1.62 (the parking side objects were removed; see Status, Object lists)', 48, 470, 22, t.dim);
            const n2 = (x) => (typeof x === 'number' ? x.toFixed(2) : '--');
            cv.text('Lane left p ' + n2(inp.pl) + ', right p ' + n2(inp.pr), 48, 500, 22, t.dim);
            return state;
        }

        function laneProb(name) {
            const ld = one(dg.lanesDet && dg.lanesDet.value);
            const l = one(pk(ld, name));
            return l ? pk(l, 'lane_existence_probability') : undefined;
        }
        function drawWarn(cv, t) {
            const lever = leverSide();
            const near = null;   // no side object input since 0.1.62
            const state = paintWarn(cv, t, { lever: lever, near: near, objectsKnown: false, pl: laneProb('laneLeft'), pr: laneProb('laneRight'), flashOn: (Date.now() % 1000) < 500 });
            cv.text('Sidecar: ' + trim(sidecarText(), 110), 48, 504, 20, t.dim);
            if (state !== warnState) {
                warnState = state;
                fileLog('LANE WARN ' + state + ' lever ' + (lever || '-') + ' near ' + (near ? 'X ' + near.x + ' Y ' + near.y : '-'));
            }
        }

        // the turn signal lever byte: 0x04 and 0x08 are left, 0x01 and 0x02 are right (confirmed on the car)
        function leverSide() {
            const v = dg.stalk && dg.stalk.value;
            const o = Array.isArray(v) ? v[0] : v;
            const b = o && typeof o.operationColumnStalks === 'number' ? o.operationColumnStalks : null;
            if (b === null) return null;
            if (b & 0x0C) return 'left';
            if (b & 0x03) return 'right';
            return null;
        }
        function resetCounters() {
            stats.gongSent = 0; stats.gongOk = 0; stats.gongFail = 0;
            stats.lastGong = ''; stats.lastGongAt = 0; stats.lastGongResult = ''; stats.lastGongError = '';
            stats.gongStatus = 0; stats.lastGongStatus = '';
            Object.keys(dg).forEach((k) => { dg[k].n = 0; dg[k].at = 0; });
            note('counters reset');
        }

        ui.onClick('BTN_ACTION', testGong);
        ui.onClick('BTN_SETTINGS', () => render());
        settings.onChange((key) => {
            if (key === 'resetStatus' && settings.get('resetStatus')) {
                resetCounters();
                settings.set('resetStatus', false);
            }
            render();
        });
        ctx.onTab((i) => { page = i; render(); });
        // the Log page: a drag scrolls it (down = older lines); the other pages take no touch
        if (ctx.onTouch) ctx.onTouch((phase, x, y) => {
            if (page !== 1) return false;
            if (phase === 1) { logDrag = { y: y, start: logY }; return true; }
            if (phase === 2 && logDrag) {
                const max = Math.max(0, (logCache ? logCache.length : 0) - LOG_ROWS);
                logY = Math.max(0, Math.min(max, logDrag.start + Math.round((y - logDrag.y) / LOG_LINE_H)));
                render();
                return true;
            }
            if (phase === 3) logDrag = null;
            return true;
        });
        // 4 ticks a second; the screen is drawn when 1 s has passed since the last draw (taps, scrolls and tabs draw at once)
        // the loop is paced by the renderer (up to 60 fps); Lane Warning draws every 0.1 s (10 fps), the other pages every 0.5 s
        ctx.loop('MAIN', 10, async () => {
            if (Date.now() - lastDrawAt < (page === 3 ? 100 : 500)) return;
            await render();
        });
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
