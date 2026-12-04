'use strict';
/**
 * Lane Change Alert (lane_change_alert) 0.1.61 (diagnostic)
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
const path = require('path');
const G = require('./kit/gauges');

const SIG_LCA = 'de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance';
const SIG_LIFECYCLE = 'de.bmw.infotainment.lifecycle.lifecycle.Lifecycle';
const EV_LCA = 'requestWarningSteeringWheelExteriorMirror';
const FIELD_QUAL = 'lateralCollisionAvoidanceQualifiers';
const SIG_ADAS = 'de.bmw.dass.driverassistanceapplications.AssistedDrivingViewLateralCollisionAvoidance';
const EV_ADAS = 'assistedDrivingViewLcaInput';
const SIG_GONG = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';
const EV_GONG = 'gongStatusChangeAndConfirmation';
const SIG_LCI = 'de.bmw.environmentalmodel.LaneChangeInformation';
const EV_LCI = 'laneChange';
const SIG_ROAD = 'de.bmw.environmentalmodel.Road';
const EV_FUSED = 'LaneChangeFused';
const SIG_LANES = 'de.bmw.environmentalmodel.Lanes';
const SIG_LB = 'de.bmw.environmentalmodel.LaneBoundaries';
const SIG_DISPLAY = 'de.bmw.dass.driverassistanceapplications.DisplayDriverAssistanceLateralCoordinated';
const SIG_FASUS = 'de.bmw.infotainment.fasus.FASuS';
const SIG_LIGHT = 'de.bmw.body.Light';   // the steering column levers (turn signal lever)
const SIG_VEH = 'de.bmw.infotainment.vehicle.Vehicle2';   // the vehicle speed (statusCarSpeed2)
const SIG_SDAF = 'de.bmw.dass.settingsdriverassistancefunctions.SettingsDriverAssistanceFunctions';
const INST = '1';
const LVL_FLASH = 2;                     // mirror warning level 2 = flashing (blind spot and turn signal)
const GONG_HANDLE = 1;
const GONG_LOCATION = 0, GONG_IDENTIFIER = 0;   // not in the catalog: set on the car (see README)
const PULSE_MIN_MS = 800;                // a minimum gap between two gong requests
const EVENTS_MAX = 40;
const W = 1600, H = 520;

const pad = (n) => (n < 10 ? '0' : '') + n;
const hms = (t) => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 1000)) + ' s ago' : 'never');
const trim = (s, n) => (String(s).length > n ? String(s).slice(0, n - 3) + '...' : String(s));
const errText = (e) => (e && e.message ? e.message : String(e));

/**
 * The warning payload -> true (flashing), false (no flashing), or null (no mirror fields: nothing sounds).
 * Levels from the BMW warning-request spec: 0 none, 1 steady, 2 flashing, 3 invalid, 15 default.
 */
function isWarningActive(v) {
    if (!v || typeof v !== 'object') return null;
    const l = v.requestExteriorMirrorDisplayWarningLeftHand, r = v.requestExteriorMirrorDisplayWarningRightHand;
    if (typeof l !== 'number' && typeof r !== 'number') return null;
    return l === LVL_FLASH || r === LVL_FLASH;
}

// The side ultrasonic object (dataUltrasoundSensor...Driver / ...Passenger). The struct holds one object; an array is
// taken as several. Measurable only when the availability is AVAILABLE; X 4095 and Y 2047 are the 'no value' codes seen
// when nothing is there. Distance = the first measured point (Corner1) from the origin, taken as the car's own origin.
const SIDE_UNSET_X = 4095, SIDE_UNSET_Y = 2047;
function sideObjects(v, side) {
    const list = Array.isArray(v) ? v : (v && typeof v === 'object' ? [v] : []);
    const pick = (o, pre) => { const k = Object.keys(o).find((key) => key.startsWith(pre) && key.endsWith(side)); return k ? o[k] : undefined; };
    return list.map((o) => {
        const x = pick(o, 'dataUltrasoundSensorXPositionCorner1'), y = pick(o, 'dataUltrasoundSensorYPositionCorner1');
        const id = pick(o, 'dataUltrasoundSensorObjectID'), av = pick(o, 'dataUltrasoundSensorObjectMeasurementAvailibility');
        const ty = pick(o, 'dataUltrasoundSensorObjectType');
        const ok = av === 'AVAILABLE' && typeof x === 'number' && typeof y === 'number' && x !== SIDE_UNSET_X && y !== SIDE_UNSET_Y;
        return { x: x, y: y, id: id, avail: av, type: ty, ok: ok, dist: ok ? Math.hypot(x, y) : Infinity };
    });
}
function nearestObject(objs) { return objs.filter((o) => o.ok).sort((a, b) => a.dist - b.dist)[0] || null; }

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
        const PAGES = ['Status', 'Log', 'Live Flank', 'Live Lane', 'Lane Warning'];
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

        // the Log page: the app log's last lines, re-read at most every 2 s
        function drawLog(cv, t) {
            const now = Date.now();
            if (!logCache || now - logCacheAt > 2000) { logCache = tailLog(LOG_FILE, 400).filter((l) => /DG obj[DP] /.test(l)); logCacheAt = now; }
            const n = logCache.length, max = Math.max(0, n - LOG_ROWS);
            logY = Math.max(0, Math.min(max, logY));
            const end = n - logY, start = Math.max(0, end - LOG_ROWS);
            cv.text('App log, lines ' + (start + 1) + '-' + end + ' of ' + n + (logY ? '' : ', newest'), 48, 124, 20, t.dim);
            logCache.slice(start, end).forEach((l, i) => cv.text(trim(l, 150), 48, 150 + i * LOG_LINE_H, 16, t.text));
        }
        const stats = {
            lcaSubscribed: null, lcaError: '',
            lcaEvents: 0, lastLcaAt: 0, lastPayload: '',
            blinks: 0, lastBlinkAt: 0,
            gongSent: 0, gongOk: 0, gongFail: 0, lastGong: '', lastGongAt: 0, lastGongResult: '', lastGongError: '',
            gongStatus: 0, lastGongStatus: '',
            qualSubscribed: null, qualError: '', qualCount: 0, lastQualAt: 0,
            adasSubscribed: null, adasError: '', adasCount: 0, lastAdasAt: 0,
            laneL: '-', laneR: '-', laneChanges: 0, lastLaneAt: 0, laneSeen: {},
        };
        // the diagnostic signals: name -> { ok, err, n, last, at }
        const dg = {};
        let warnOn = false;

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
        let lastPulse = 0;
        function gongForBlink() {
            const sound = settings.get('warnSound');
            if (sound !== 'CWA' && sound !== 'WA') return;   // Warning sound: off
            const now = Date.now();
            if (now - lastPulse < PULSE_MIN_MS) return;
            lastPulse = now;
            sendGong('requestGong ' + sound + ' (blink)', 'requestGong', {
                location: GONG_LOCATION, identifier: GONG_IDENTIFIER, handle: GONG_HANDLE,
                duration: 'SINGLE', type: sound, distance: 0, angle: 0 });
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
        dgField('arrows', SIG_DISPLAY, 'displayArrows');
        dgField('marks', SIG_DISPLAY, 'displayLaneMarkings');
        // ----- drive log: one text line per arrival of the side objects and the flank protection, with the speed -----
        const DRIVE_FILE = path.join(ctx.dataDir, 'drive_log.txt');
        const DRIVE_MAX = 10 * 1024 * 1024;
        const DRIVE_TAGS = { objD: true, objP: true, protL: true, protR: true };
        let speedRaw = null, speedKmh = null;
        function driveLog(tag, v) {
            try {
                let size = 0;
                try { size = fs.statSync(DRIVE_FILE).size; } catch (e) { size = 0; }
                if (size > DRIVE_MAX) { try { fs.renameSync(DRIVE_FILE, DRIVE_FILE + '.1'); } catch (e) { /* keep going */ } }
                const kmh = speedKmh === null ? 'na' : speedKmh.toFixed(1);
                fs.appendFileSync(DRIVE_FILE, new Date().toISOString() + ' ' + tag + ' kmh=' + kmh + ' raw=' + speedRaw + ' ' + showSafe(v, 3000) + '\n');
            } catch (e) {
                log.warn('drive log: ' + e);
            }
        }
        driveLog('start', 'lane_change_alert 0.1.61');
        Promise.resolve(ctx.signals.watch(SIG_VEH, INST, { statusCarSpeed2: (v) => {
            const s = (Array.isArray(v) ? v[0] : v) || {};
            const c = s.speedVehicleCentreOfGravity;
            speedRaw = c === undefined ? null : c;
            speedKmh = typeof c === 'number' && c !== 65535 ? c * 0.015625 : null;
        } }, log)).then(() => note('speed subscribed'), (e) => note('speed NOT subscribed: ' + errText(e)));
        dgField('objD', SIG_FASUS, 'objectDataSideDriver');
        dgField('objP', SIG_FASUS, 'objectDataSidePassenger');
        dgField('stalk', SIG_LIGHT, 'IndicatorSteeringColumn');
        dgField('protL', SIG_FASUS, 'statusDistanceSideProtectionLeft');
        dgField('protR', SIG_FASUS, 'statusDistanceSideProtectionRight');
        dgField('sdaf', SIG_SDAF, 'settingSideCollisionWarning');

        // ----- the blind-spot warning event -----
        function onWarning(v) {
            stats.lcaEvents++;
            stats.lastLcaAt = Date.now();
            stats.lastPayload = trim(JSON.stringify(v), 120);
            fileLog('LCA event #' + stats.lcaEvents + ' ' + trim(JSON.stringify(v), 600));
            const active = isWarningActive(v);
            if (active === null) {
                if (stats.lcaEvents === 1) note('warning event without mirror fields: no sound');
                return;
            }
            // one gong when the flashing starts; nothing while it keeps flashing or when it stops
            if (active && !warnOn) {
                warnOn = true;
                stats.blinks++;
                stats.lastBlinkAt = Date.now();
                note('warning blink #' + stats.blinks + ': gong');
                gongForBlink();
            } else if (!active && warnOn) {
                warnOn = false;
                note('warning off');
            }
        }

        ctx.signals.proxy(SIG_LCA, INST)
            .then((p) => ctx.signals.on(p, EV_LCA, onWarning, log))
            .then(() => { stats.lcaSubscribed = true; note('warning event subscribed'); })
            .catch((e) => { stats.lcaSubscribed = false; stats.lcaError = errText(e); note('warning event NOT subscribed: ' + stats.lcaError); });

        // ----- the lane-change warning in the qualifier field: left and right values, every value seen -----
        function onQual(v) {
            stats.qualCount++; stats.lastQualAt = Date.now();
            fileLog('QUAL field #' + stats.qualCount + ' ' + trim(JSON.stringify(v), 600));
            const s = v && typeof v === 'object' ? v.statusLaneChangeWarning : null;
            if (!s || typeof s !== 'object') return;
            const L = String(s.statusLaneChangeWarningLeft), R = String(s.statusLaneChangeWarningRight);
            const key = 'L ' + L + ' / R ' + R;
            stats.laneSeen[key] = (stats.laneSeen[key] || 0) + 1;
            if (L !== stats.laneL || R !== stats.laneR) { stats.laneChanges++; fileLog('LANE WARNING left ' + L + ', right ' + R); }
            stats.laneL = L; stats.laneR = R; stats.lastLaneAt = Date.now();
        }

        // ----- diagnostics: the blind-spot field and the other lane-change signals; each arrival is counted and logged -----
        function dgInit(name) { dg[name] = { ok: null, err: '', n: 0, last: '', at: 0 }; }
        // the value is stored first, and the text for the log never throws (a BigInt or a cycle would stop the value otherwise)
        function showSafe(x, n) {
            try { return trim(JSON.stringify(x, (k, val) => (typeof val === 'bigint' ? val.toString() : val)), n); } catch (e) { return '<unprintable: ' + e + '>'; }
        }
        // handler errors of a signal, as the signal layer counts them (the value is then not updated)
        function errsOf(field) { const a = ctx.signals.arrivals[SIG_FASUS + '.' + field]; return a ? a.errs : 0; }
        function dgHit(name, v) {
            const r = dg[name];
            r.n++;
            r.at = Date.now();
            r.value = v;
            r.last = showSafe(v, 160);
            if (DRIVE_TAGS[name]) driveLog(name, v);
            if (name === 'lanesDet' || name === 'bounds') laneDetail(name, v);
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
        // raw arrivals as the signal layer counts them, before any handler: n arrived, errs = handler threw
        const rawOf = (k) => { const a = ctx.signals.arrivals[k]; return a ? a.n + (a.errs ? ' (' + a.errs + ' handler errors)' : '') : '0'; };
        function rawQ() { return rawOf(SIG_LCA + '.' + FIELD_QUAL); }
        function rawW() { return rawOf(EV_LCA); }


        ctx.signals.proxy(SIG_LCA, INST)
            .then((p) => ctx.signals.watch(SIG_LCA, INST, { [FIELD_QUAL]: onQual }, log))
            .then(() => { stats.qualSubscribed = true; note('qualifier field subscribed'); })
            .catch((e) => { stats.qualSubscribed = false; stats.qualError = errText(e); note('qualifier field NOT subscribed: ' + stats.qualError); });

        // the power state, logged when it changes: the reads above can be compared with the car's state
        let powerState = '';
        ctx.signals.watch(SIG_LIFECYCLE, 'Front', {
            powerStateDetailed: (v) => { const s = JSON.stringify(v); if (s !== powerState) { powerState = s; fileLog('POWER ' + trim(s, 300)); } },
        }, log).then((r) => { if (r && r.error) note('power state NOT subscribed: ' + r.error); }).catch((e) => note('power state NOT subscribed: ' + errText(e)));

        ctx.signals.proxy(SIG_ADAS, INST)
            .then((p) => ctx.signals.on(p, EV_ADAS, (v) => { stats.adasCount++; stats.lastAdasAt = Date.now(); fileLog('ADAS event #' + stats.adasCount + ' ' + trim(JSON.stringify(v), 600)); }, log))
            .then(() => { stats.adasSubscribed = true; note('assisted driving LCA event subscribed'); })
            .catch((e) => { stats.adasSubscribed = false; stats.adasError = errText(e); note('assisted driving LCA NOT subscribed: ' + stats.adasError); });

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
            if (page === 2) { drawLive(cv, t); return present(cv.raw); }
            if (page === 3) { drawLane(cv, t); return present(cv.raw); }
            if (page === 4) { drawWarn(cv, t); return present(cv.raw); }
            cv.fillRect(48, 98, 1504, 2, t.track);
            const sound = settings.get('warnSound');
            // the last refusal's full text, in two lines of 110 characters
            const reason = stats.lastGongError || '';
            const reasonLines = [reason.slice(0, 110), reason.slice(110, 220)];
            const rows = [
                ['App', 'running, up ' + Math.round((now - startedAt) / 1000) + ' s'],
                ['Warning event', stats.lcaSubscribed === null ? 'subscribing' : stats.lcaSubscribed ? 'subscribed' : 'NOT subscribed ' + stats.lcaError],
                ['Events seen', stats.lcaEvents + ', last ' + ago(stats.lastLcaAt, now)],
                ['Qualifier field', (stats.qualSubscribed === false ? 'NOT subscribed ' + stats.qualError + '; ' : '') + stats.qualCount + ', last ' + ago(stats.lastQualAt, now)],
                ['Lane warning', 'left ' + stats.laneL + ', right ' + stats.laneR + ', changes ' + stats.laneChanges + ', last ' + ago(stats.lastLaneAt, now)],
                ['Raw arrivals', 'qual ' + rawQ() + ', warning ' + rawW()],
                ['Seen values', Object.keys(stats.laneSeen).map((k) => k + ' x' + stats.laneSeen[k]).join('; ') || '-'],
                ['Lane boundaries', 'arrived ' + dgCount('bounds') + (dg.bounds && dg.bounds.ok === false ? ' (NOT subscribed)' : '') + ', last ' + (dg.bounds && dg.bounds.at ? ago(dg.bounds.at, now) : 'never')],
                ['LC info', 'laneChange ' + dgCount('info') + ', fused ' + dgCount('fused') + ', lanes ' + dgCount('lanes') + ', bound ' + dgCount('bound')],
                ['Display', 'arrows ' + dgCount('arrows') + ', lane marks ' + dgCount('marks')],
                ['FASuS side', 'obj drv ' + dgCount('objD') + ' (errs ' + errsOf('objectDataSideDriver') + '), obj pas ' + dgCount('objP') + ' (errs ' + errsOf('objectDataSidePassenger') + '), prot L ' + dgCount('protL') + ', prot R ' + dgCount('protR')],
                ['Side setting', (dg.sdaf && dg.sdaf.ok === false ? 'NOT subscribed; ' : '') + 'changes ' + dgCount('sdaf') + ', last ' + (dg.sdaf && dg.sdaf.last ? dg.sdaf.last : '-')],
                ['Warning sound', sound + (sound === 'off' ? ' (no sound on blinks)' : '')],
                ['Gong requests', 'sent ' + stats.gongSent + ', accepted ' + stats.gongOk + ', refused ' + stats.gongFail],
                ['Last gong', stats.lastGong ? hms(stats.lastGongAt) + '  ' + stats.lastGong + '  ' + stats.lastGongResult : '-'],
                ['Reason', reasonLines[0] || '-'],
                ['', reasonLines[1] || ''],
                ['Car gong status', stats.gongStatus ? stats.gongStatus + ' events, last ' + stats.lastGongStatus : 'none yet'],
            ];
            rows.forEach((row, i) => {
                const y = 124 + i * 22;
                cv.text(row[0], 48, y, 20, t.dim);
                cv.text(row[0] === 'Reason' || row[0] === '' ? row[1] : trim(row[1], 92), row[0] === '' ? 48 : 380, y, row[0] === '' ? 20 : 22, t.text);
            });
            cv.text('Log file: ' + trim(LOG_FILE, 110), 48, 478, 20, t.dim);
            cv.text(events.length ? hms(events[events.length - 1].t) + '  ' + trim(events[events.length - 1].s, 110) : 'no events yet', 48, 504, 20, t.dim);
            return present(cv.raw);
        }

        // Live Flank: the six flank protection zones per side (statusDistanceSideProtection); lower value = closer (assumed, not confirmed)
        function flankZones(r) {
            const v = r && r.value;
            const o = Array.isArray(v) ? v[0] : v;
            const side = r === dg.protL ? 'Left' : 'Right';
            const out = [];
            for (let i = 1; i <= 6; i++) {
                const k = o && typeof o === 'object' ? Object.keys(o).find((key) => key.startsWith('flankProtection') && key.endsWith(side + 'Hand' + i)) : undefined;
                out.push(k !== undefined && typeof o[k] === 'number' ? o[k] : null);
            }
            return out;
        }
        function flankPanel(cv, t, x, side, r) {
            const now = Date.now();
            const lit = leverSide() === (side === 'Driver' ? 'left' : 'right');
            const z = flankZones(r);
            const known = z.filter((q) => q !== null);
            const min = known.length ? Math.min.apply(null, known) : null;
            cv.roundRect(x, 170, 732, 330, 14, t.card);
            cv.text(side, x + 24, 212, 34, lit ? t.accent : t.text, { font: 'bold' });
            cv.text('min ' + str(min) + ' at zone ' + (min === null ? '--' : z.indexOf(min) + 1), x + 708, 212, 22, t.dim, { align: 'right' });
            const barX = x + 150, barW = 540;
            z.forEach((q, i) => {
                const y = 246 + i * 40;
                cv.text((i + 1) + ':', x + 24, y + 22, 22, t.dim);
                cv.fillRect(barX, y + 4, barW, 18, t.track);
                if (q !== null) {
                    const f = Math.max(0, Math.min(1, (255 - q) / 255));   // assumed: 255 = no object, 0 = closest
                    cv.fillRect(barX, y + 4, Math.round(barW * f), 18, f > 0.2 ? t.accent : t.dim);
                }
                cv.text(q === null ? '--' : String(q), barX + barW + 16, y + 22, 22, t.text);
            });
            cv.text(r && r.at ? 'arrivals ' + r.n + ', last ' + ago(r.at, now) : 'arrivals 0', x + 24, 488, 20, t.dim);
        }
        // ----- Live Lane: the lanes detection and the lane boundaries, decoded; each arrival is also written, at most once a second, to lane_detail.log -----
        const LANE_LOG = path.join(ctx.dataDir, 'lane_detail.log');
        const LANE_LOG_MAX = 4 * 1024 * 1024;
        const laneLogAt = {};
        function laneFileLog(line) {
            try {
                let size = 0;
                try { size = fs.statSync(LANE_LOG).size; } catch (e) { size = 0; }
                if (size > LANE_LOG_MAX) { try { fs.renameSync(LANE_LOG, LANE_LOG + '.1'); } catch (e) { /* keep going */ } }
                fs.appendFileSync(LANE_LOG, new Date().toISOString() + ' ' + line + '\n');
            } catch (e) {
                log.warn('lane log: ' + e);
            }
        }
        function laneDetail(name, v) {
            const now = Date.now();
            if (laneLogAt[name] && now - laneLogAt[name] < 1000) return;
            laneLogAt[name] = now;
            laneFileLog(name + ' #' + dg[name].n + ' ' + showSafe(v, 6000));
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
            const state = !lever ? 'idle' : (near ? 'warn' : 'clear');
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
                : state === 'clear' ? 'Clear to change ' + lever : 'No turn signal: lane change not requested';
            cv.text(head, 48, 124, 32, state === 'warn' ? WARN_RED : (state === 'clear' ? WARN_GREEN : t.text), { font: 'bold' });
            const f = (o) => (o ? 'X ' + o.x + ', Y ' + o.y : '--');
            cv.text('Left (Driver) object: ' + f(inp.nearL), 48, 470, 22, t.dim);
            cv.text('Right (Passenger) object: ' + f(inp.nearR), 1552, 470, 22, t.dim, { align: 'right' });
            const n2 = (x) => (typeof x === 'number' ? x.toFixed(2) : '--');
            cv.text('Lane left p ' + n2(inp.pl) + ', right p ' + n2(inp.pr), 48, 500, 22, t.dim);
            return state;
        }

        function sideNearest(label) {
            const r = label === 'Driver' ? dg.objD : dg.objP;
            return nearestObject(sideObjects(r && r.value, label));
        }
        function laneProb(name) {
            const ld = one(dg.lanesDet && dg.lanesDet.value);
            const l = one(pk(ld, name));
            return l ? pk(l, 'lane_existence_probability') : undefined;
        }
        function drawWarn(cv, t) {
            const lever = leverSide();
            const nearL = sideNearest('Driver'), nearR = sideNearest('Passenger');
            const near = lever === 'left' ? nearL : (lever === 'right' ? nearR : null);
            const state = paintWarn(cv, t, { lever: lever, near: near, nearL: nearL, nearR: nearR, pl: laneProb('laneLeft'), pr: laneProb('laneRight'), flashOn: (Date.now() % 1000) < 500 });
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
        function drawLive(cv, t) {
            cv.text('Side flank protection: six zones per side, bar = closeness (lower value = closer, assumed)', 48, 124, 24, t.dim);
            flankPanel(cv, t, 48, 'Driver', dg.protL);
            flankPanel(cv, t, 820, 'Passenger', dg.protR);
        }

        function resetCounters() {
            stats.lcaEvents = 0; stats.lastLcaAt = 0; stats.lastPayload = '';
            stats.blinks = 0; stats.lastBlinkAt = 0;
            stats.gongSent = 0; stats.gongOk = 0; stats.gongFail = 0;
            stats.lastGong = ''; stats.lastGongAt = 0; stats.lastGongResult = ''; stats.lastGongError = '';
            stats.gongStatus = 0; stats.lastGongStatus = '';
            stats.qualCount = 0; stats.lastQualAt = 0;
            stats.adasCount = 0; stats.lastAdasAt = 0;
            stats.laneChanges = 0; stats.lastLaneAt = 0; stats.laneSeen = {};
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
        // the loop is paced by the renderer (up to 60 fps); Live Flank and Lane Warning draw every 0.1 s (10 fps), the other pages every 0.5 s
        ctx.loop('MAIN', 10, async () => {
            if (Date.now() - lastDrawAt < (page === 2 || page === 4 ? 100 : 500)) return;
            await render();
        });
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
