'use strict';
/**
 * Lane Change Alert (lane_change_alert) 0.1.90
 * 0.1.84: a short turn lever blink (0x04 / 0x01) keeps its side for 3 s after the lever goes off; a new lever side or a
 *       continuous signal (0x08 / 0x02) takes over at once.
 * 0.1.84: the drive log (drive_log.txt) and its 500 ms timer are off (DRIVE_LOG_ON = false).
 * 0.1.84: the default speedThreshold is 15 km/h (was 25).
 * 0.1.90: the Status page's Camera row also shows the drive recorder's receiver state (mgu-driverec-rx, recd.sock: RECORDING,
 *       WAITING, or down). Read with a short 'status' request every 3 s, only while the Status page is shown; nothing is saved.
 * 0.1.89: an oncoming lane (LanesDetection laneType ONCOMING) on the blinker side: no detection request on that side,
 *       and the Lane Warning page shows that lane in yellow (state 'oncoming').
 * 0.1.88: the log times use the car's local clock (AutoTime current, DST included) and the sidecar gets the same time zone (tz line).
 * 0.1.87: the log times (app log, Status and Log pages) are America/Los_Angeles time (PST/PDT, US daylight saving).
 * 0.1.86: no detection request on the blinker side when the adjacent lane is not there (lane existence probability < 0.4).
 * 0.1.85: the Settings item Sidecar sampling rate (5, 4, 3, 2 fps per camera pair) is sent to the sidecar.
 * 0.1.83: the Gong sound setting lists every GongType value of the catalog (someip-interfaces.json), not four.
 * 0.1.82: the Lane Warning arrow points left (the blinker side) and is cut into a shaft and a head, so the GPU path draws it whole;
 * the Settings item Gong sound picks the gong type (CWA, WA, IWA, SAMPLE_GONG) for the warning and for the Test gong button.
 *
 * 0.1.81: the Lane Warning bottom lines are spaced apart (they overlapped at 500 and 504 px).
 * 0.1.81: the Lane Warning bottom lines are spaced apart (they overlapped at 500 and 504 px).
 * 0.1.80: the pages sit on the traffic_guidance card (panel: rounded, from y 116 under the tab bar): the Status rows in one card with
 *       dividers, the Log and the Lane Warning pages inside a card too. Colours and tabs are unchanged (Drive Recorder look).
 * 0.1.79: no polling of the sidecar. The app sends the control and the speed when the car signal changes, and keeps one
 *       connection to the sidecar's event socket, which pushes each status change and log line as it happens (sidecar 0.1.31).
 * 0.1.78: the Log page text is twice as big (32 px, was 16): 9 rows, 88 characters a row, so it still fits the screen.
 * 0.1.77: * 0.1.77: the Log page shows every line in full: a long line wraps onto more rows (no cut at the right edge).
 * 0.1.83: the Log page wraps at the panel's right edge (measured width), not at a fixed character count.
 * 0.1.76: * 0.1.76: the Status page's Sidecar row is shorter (recv, map), so it fits the row; the Analysis row is the sidecar's short line (sidecar 0.1.27).
 * 0.1.75: * 0.1.75: the speed unit is km/h end to end: the car signal is km/h (premise), the Settings threshold is km/h, the sidecar
 *       speed line is km/h. The raw-to-km/h scale is one named constant (CAR_SPEED_KMH_PER_RAW); no unit conversion is applied.
 * 0.1.74: the car speed goes to the sidecar every 0.5 s (command socket line "speed\t<km/h|na>", sidecar 0.1.22),
 *       for the sidecar's speed-adaptive motion check.
 * 0.1.72 (diagnostic)
 * 0.1.73: the Log page shows the sidecar's own log (its newest lines, from its status socket "log" request, sidecar 0.1.21),
 *       not the app log lines of the subscribed signals.
 * 0.1.72: the Status page: the Lane boundaries row and its LaneBoundaries subscription are removed; a new Analysis row under
 *       Sidecar shows the sidecar's last analysis (status field 11, sidecar 0.1.14) in full; the value column is wider (smaller font).
 * 0.1.71: the Live Lane page is removed; the pages are Status, Log, Lane Warning. The lanes and boundary
 *       subscriptions stay (the Lane Warning page reads the lane probabilities from them).
 * 0.1.70: the Lane Warning page shows an arrow above the blinker-side lane while the turn signal is on: red when the
 *       lane-camera-sidecar status warn is 1, green when it is 0. The side-object input (removed in 0.1.62) is gone from the page.
 * 0.1.69: the camera link of lane-camera-sidecar (status field 10: off, err, wait, ok, lost) is a Camera row on the
 *       Status page, so a missing camera can be seen from the car.
 * 0.1.68: the lane-camera-sidecar status (state, receive, analyse, phase, mapped, score, warn) is shown on the
 *       Status page and at the bottom of the Lane Warning page, so it can be read without a PC.
 *
 * 0.1.67: the sidecar warning (status warn 1) starts the CWA gong, INTERMITTENT, until warn is 0 (stopGong);
 * the Settings item warnSound (off by default) enables it. The gong identifier and handle are not confirmed on the car.
 * 0.1.67: the control for lane-camera-sidecar is sent every 0.5 s on its command socket ("set <0|1> <left|right|none>":
 * receive while the speed is at or above the Settings value speedThreshold (10..40 km/h, default 15), analyse the turn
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
// statusCarSpeed2 raw -> km/h (0.1.75). Premise: the car's signal is km/h. Everything downstream (threshold, sidecar) is km/h.
const CAR_SPEED_KMH_PER_RAW = 0.015625;
const INST = '1';
const GONG_HANDLE = 1;
const GONG_LOCATION = 0, GONG_IDENTIFIER = 0;   // not in the catalog: set on the car (see README)
const EVENTS_MAX = 40;
const W = 1600, H = 520;

const pad = (n) => (n < 10 ? '0' : '') + n;
// 0.1.87: the log times are America/Los_Angeles (PST -08:00 / PDT -07:00 with US daylight saving), whatever zone the unit's clock is in
function laRuleOffsetMin(t) {
    const y = new Date(t).getUTCFullYear();
    // the n-th Sunday of a month (month 0-based), as day of month
    const nthSunday = (m, n) => { const dow = new Date(Date.UTC(y, m, 1)).getUTCDay(); return 1 + ((7 - dow) % 7) + (n - 1) * 7; };
    const dstStart = Date.UTC(y, 2, nthSunday(2, 2), 10);   // 02:00 PST = 10:00 UTC
    const dstEnd = Date.UTC(y, 10, nthSunday(10, 1), 9);    // 02:00 PDT = 09:00 UTC
    return t >= dstStart && t < dstEnd ? -7 * 60 : -8 * 60;
}
// 0.1.88: the car's local clock (AutoTime 'current', DST included) gives the offset; the US Pacific rule is the fallback
let carOffsetMin = null;
const tzOffsetMin = (t) => (carOffsetMin !== null ? carOffsetMin : laRuleOffsetMin(t));
const laIso = (t) => {
    const off = tzOffsetMin(t);
    const a = Math.abs(off);
    return new Date(t + off * 60000).toISOString().replace('Z', (off < 0 ? '-' : '+') + pad(Math.floor(a / 60)) + ':' + pad(a % 60));
};
const hms = (t) => { const d = new Date(t + tzOffsetMin(t) * 60000); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()); };
const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 1000)) + ' s ago' : 'never');
const trim = (s, n) => (String(s).length > n ? String(s).slice(0, n - 3) + '...' : String(s));
const errText = (e) => (e && e.message ? e.message : String(e));

// Look of the Drive Recorder app (black, amber accent, underline tabs, rounded cards), as traffic_guidance.
const DR_STYLE = { bg: '#000000', card: '#16161b', track: '#2b2b33', text: '#ffffff', dim: '#9d9da6', accent: '#ffb000', sel: '#ffb000' };
function drTheme(base) { return Object.assign({}, base, DR_STYLE); }
// The page is drawn SHIFT_UP px higher: the title row is gone, so the rows start right under the tab bar.
// Only text, fills, rounded boxes and clips move; the tab bar is drawn at its own place (cv.raw).
const SHIFT_UP = 56;
const CARD_BOTTOM = 496;   // the card's bottom edge (before the shift), as traffic_guidance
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

// a rounded card from y to the bottom margin, drawn under the page's rows (traffic_guidance's panel)
function panel(cv, x, y, w) { cv.roundRect(x, y, w, CARD_BOTTOM + SHIFT_UP - y, 14, DR_STYLE.card); }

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
                fs.appendFileSync(LOG_FILE, laIso(Date.now()) + ' ' + line + '\n');
                trace('LOG', line);
            } catch (e) {
                log.warn('file log: ' + e);
            }
        }
        // 0.1.124: TRACE = every event, raw, in /tmp on the car (its own file, rotated at 8 MB, the older half kept as .1).
        //          Every fileLog line, every sidecar line on both sockets, every command sent, every lever/speed/lane read,
        //          every setting change and button press.
        const TRACE_FILE = '/tmp/lane_change_alert_trace.log';
        const TRACE_MAX = 8 * 1024 * 1024;
        function trace(tag, text) {
            try {
                let size = 0;
                try { size = fs.statSync(TRACE_FILE).size; } catch (e) { size = 0; }
                if (size > TRACE_MAX) { try { fs.renameSync(TRACE_FILE, TRACE_FILE + '.1'); } catch (e) { /* keep going */ } }
                fs.appendFileSync(TRACE_FILE, laIso(Date.now()) + ' ' + tag + ' ' + text + '\n');
            } catch (e) {
                log.warn('trace: ' + e);
            }
        }

        // ----- counters (main screen) -----
        const events = [];
        const PAGES = ['Status', 'Log', 'Lane Warning'];
        let page = 0;
        let sidecarLines = [], sidecarLinesAt = 0;   // the sidecar's log lines and when they were last read
        let lastDrawAt = 0;   // when the screen was last drawn
        const LOG_ROWS = 9, LOG_LINE_H = 38;   // 0.1.78: 32 px text
        let logY = 0, logDrag = null;   // lines scrolled back from the newest; the drag in progress

        // page tabs in the car's header (only the HMI header takes them)
        function tabs(cv, t) {
            if (!cv.chrome) return;
            G.frame(cv.raw || cv, t, PAGES, page, []);
        }

        // the Log page: the sidecar's own log lines (its newest 200 at each connect, then each line as it is written on log.sock, 0.1.101)
        // 0.1.77: every line in full; a line longer than LOG_CHARS wraps onto the next rows (continuation indented)
        // 0.1.83: wrap by the measured width (the text ends at the panel's right edge), not by a character count
        const LOG_TEXT_X = 76, LOG_TEXT_W = 1452, LOG_SIZE = 30;   // panel 48..1552, text from x 76, 24 px margin
        let logMeasure = null;   // set by drawLog from the canvas's textWidth
        function wrapLogLine(l) {
            const measure = logMeasure || ((str) => str.length * 16);
            const out = [];
            let rest = l, indent = '';
            while (measure(indent + rest) > LOG_TEXT_W) {
                const room = LOG_TEXT_W - measure(indent);
                let n = rest.length;
                while (n > 1 && measure(rest.slice(0, n)) > room) n--;
                let cut = rest.lastIndexOf(' ', n);
                if (cut <= 0) cut = n;
                out.push(indent + rest.slice(0, cut).replace(/ +$/, ''));
                rest = rest.slice(cut).replace(/^ +/, '');
                indent = '    ';
            }
            out.push(indent + rest);
            return out;
        }
        // 0.1.97: the colour of a sidecar log line. 0.1.130: left/right (side pair) WARN lines red, rear WARN lines yellow;
        // FFmpeg lines are the theme's text colour again (white), as are all other lines (null). A wrapped line keeps its colour on every row.
        const LOG_RED = '#ff3b30', LOG_YELLOW = '#ffd60a';
        function logColor(l) {
            if (/ WARN, rear /.test(l)) return LOG_YELLOW;
            if (/ WARN, side /.test(l)) return LOG_RED;
            if (/ WARN, /.test(l)) return LOG_RED;
            return null;
        }
        function logRows() {
            const out = [];
            for (const l of sidecarLines) {
                const c = logColor(l);
                for (const r of wrapLogLine(l)) out.push({ s: r, c: c });
            }
            return out;
        }
        function drawLog(cv, t) {
            panel(cv, 48, 116, 1504);
            logMeasure = (str) => cv.textWidth(str, LOG_SIZE);
            const rows = logRows();
            const n = rows.length, max = Math.max(0, n - LOG_ROWS);
            logY = Math.max(0, Math.min(max, logY));
            const end = n - logY, start = Math.max(0, end - LOG_ROWS);
            const state = sidecarLinesAt ? '' : ' (no answer from the sidecar)';
            cv.text('Sidecar log, rows ' + (start + 1) + '-' + end + ' of ' + n + (logY ? '' : ', newest') + state, 76, 150, 20, t.dim);
            rows.slice(start, end).forEach((row, i) => cv.text(row.s, LOG_TEXT_X, 186 + i * LOG_LINE_H, LOG_SIZE, row.c || t.text));
        }
        const stats = {
            gongSent: 0, gongOk: 0, gongFail: 0, lastGong: '', lastGongAt: 0, lastGongResult: '', lastGongError: '', lastGongMs: -1,
            gongStatus: 0, lastGongStatus: '',
        };
        // the diagnostic signals: name -> { ok, err, n, last, at }
        const dg = {};
        // signals that are subscribed but not written to the app log (too many arrivals; the Live pages still show them)
        const NO_LOG = { lanesDet: true };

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
            stats.lastGongMs = -1;
            // 0.1.115: every gong call goes to the drive log with its time (ms) and its result, so the car's sound can be matched
            const sentAt = Date.now();
            fileLog('gong SEND ' + method + ' (' + label + ') at ' + laIso(sentAt));
            return gongProxy()
                .then((p) => ctx.signals.call(p, method, args, 5000))
                .then(() => { stats.gongOk++; stats.lastGongResult = 'accepted'; stats.lastGongMs = Date.now() - sentAt; fileLog('gong ACCEPTED ' + method + ' after ' + (Date.now() - sentAt) + ' ms'); note(label + ': accepted by the car'); },
                    (e) => { stats.gongFail++; stats.lastGongResult = 'REFUSED'; stats.lastGongMs = Date.now() - sentAt; stats.lastGongError = errText(e); fileLog('gong REFUSED ' + method + ' after ' + (Date.now() - sentAt) + ' ms: ' + errText(e)); note(label + ': REFUSED: ' + errText(e)); });
        }
        // ----- diagnostics: the lane-change information event (step 2 of adding signals back one at a time) -----
        dgEvent('info', SIG_LCI, EV_LCI);
        dgEvent('fused', SIG_ROAD, EV_FUSED);
        dgEvent('lanes', SIG_LANES, 'LaneChange');
        dgEvent('bound', SIG_LB, 'LaneChange');
        dgEvent('lanesDet', SIG_LANES, 'LanesDetection');
        dg.lanesDet.quiet = true;
        // ----- drive log: speed, turn signal lever and blinker side (blk), twice a second and at every lever arrival -----
        const DRIVE_FILE = path.join(ctx.dataDir, 'drive_log.txt');
        const DRIVE_MAX = 10 * 1024 * 1024;
        const DRIVE_LOG_ON = false;   // 0.1.84: off (no file writes; set true to log again)
        const DRIVE_TAGS = { stalk: true };
        let speedRaw = null, speedKmh = null;
        function driveLog(tag, v) {
            if (!DRIVE_LOG_ON) return;
            const blk = leverSide() || 'none';
            try {
                let size = 0;
                try { size = fs.statSync(DRIVE_FILE).size; } catch (e) { size = 0; }
                if (size > DRIVE_MAX) { try { fs.renameSync(DRIVE_FILE, DRIVE_FILE + '.1'); } catch (e) { /* keep going */ } }
                const kmh = speedKmh === null ? 'na' : speedKmh.toFixed(1);
                fs.appendFileSync(DRIVE_FILE, laIso(Date.now()) + ' ' + tag + ' kmh=' + kmh + ' raw=' + speedRaw + ' blk=' + blk + ' ' + showSafe(v, 3000) + '\n');
            } catch (e) {
                log.warn('drive log: ' + e);
            }
        }
        driveLog('start', 'lane_change_alert 0.1.68');

        // ----- lane-camera-sidecar control, every 0.5 s on its command socket:
        //   set <receive 0|1> <analyse left|right|none>
        // receive = speed at or above the threshold; analyse = the turn signal side while receiving.
        // Lever 0x04/0x01 (5 blinks, then off) and 0x08/0x02 (continuous) both count as on.
        // Unknown speed, speed below the threshold, or lever off send 0 / none (stop).
        const SIDECAR_CMD = '/dev/shm/lane-camera-sidecar/cmd.sock';
        // the Settings value (10..40 km/h, step 5); anything else falls back to 25
        function speedThreshold() {
            const v = Number(settings.get('speedThreshold'));
            return [10, 15, 20, 25, 30, 35, 40].indexOf(v) >= 0 ? v : 15;
        }
        // 0.1.126: ONE persistent connection to the sidecar's command socket. The sidecar treats the connection as the app
        // being there, so the app keeps it open and sends a line only when a value changes (no periodic resend).
        // The last value of each setting (set, speed, fps, tz, decoder, runtime) is replayed when the connection is made
        // again; a one-shot line (runtime_clear) is not kept. Lines written while it is down wait (cap 50) and are sent
        // when it is up. The connection is retried once a second only while it is down.
        let cmdSock = null, cmdUp = false, cmdRetry = null;
        const cmdSticky = {};       // first word -> the last line for it
        const cmdPending = [];
        function cmdWrite(line) {
            try { cmdSock.write(line); } catch (e) { log.warn('sidecar: ' + e); }
        }
        function cmdConnect() {
            if (cmdSock) return;
            const c = net.connect(SIDECAR_CMD);
            cmdSock = c;
            c.on('connect', () => {
                cmdUp = true;
                for (const k of Object.keys(cmdSticky)) cmdWrite(cmdSticky[k]);
                while (cmdPending.length) cmdWrite(cmdPending.shift());
                trace('CMD', 'connected');
            });
            c.on('data', () => { /* the sidecar's reply: not needed */ });
            const down = () => {
                if (cmdSock !== c) return;
                cmdSock = null;
                if (cmdUp) trace('CMD', 'disconnected');
                cmdUp = false;
                if (!cmdRetry) cmdRetry = setTimeout(() => { cmdRetry = null; cmdConnect(); }, 1000);
            };
            c.on('error', () => { /* sidecar not running: retried */ });
            c.on('close', down);
        }
        function sendSidecarLine(line) {
            const word = line.split('\t')[0].split(' ')[0];
            if (word === 'runtime_clear') {
                if (cmdUp) cmdWrite(line); else if (cmdPending.length < 50) cmdPending.push(line);
            } else {
                cmdSticky[word] = line;
                if (cmdUp) cmdWrite(line);
            }
            if (!cmdUp && cmdSock === null) cmdConnect();
        }
        // 0.1.84: the turn side the sidecar gets. A short lever blink (0x04 left, 0x01 right: 5 blinks, then off) keeps its
        // side for TURN_HOLD_MS after the lever goes off. A new lever side takes over at once; a continuous signal
        // (0x08 left, 0x02 right) has no hold.
        const TURN_HOLD_MS = 3000;
        let turnShown = null, turnHoldSide = null, turnHoldUntil = 0, turnPrev = null;
        function leverInfo() {
            const v = dg.stalk && dg.stalk.value;
            const o = Array.isArray(v) ? v[0] : v;
            const b = o && typeof o.operationColumnStalks === 'number' ? o.operationColumnStalks : null;
            if (b === null) return null;
            if (b & 0x08) return { side: 'left', short: false };
            if (b & 0x04) return { side: 'left', short: true };
            if (b & 0x02) return { side: 'right', short: false };
            if (b & 0x01) return { side: 'right', short: true };
            return null;
        }
        // updates turnShown; returns true when it changed
        function updateTurnSide() {
            const now = Date.now();
            const l = leverInfo();
            let side;
            if (l) {
                side = l.side;
                turnHoldSide = null;
                turnPrev = l;
            } else {
                if (turnPrev && turnPrev.short) {
                    turnHoldSide = turnPrev.side;
                    turnHoldUntil = now + TURN_HOLD_MS;
                }
                turnPrev = null;
                if (turnHoldSide && now < turnHoldUntil) {
                    side = turnHoldSide;
                } else {
                    turnHoldSide = null;
                    side = null;
                }
            }
            const changed = side !== turnShown;
            if (changed) fileLog('blinker ' + (turnShown || 'none') + ' -> ' + (side || 'none'));   // 0.1.122
            turnShown = side;
            return changed;
        }
        // the lever is read every 200 ms (internal state only; the sidecar is not polled): a change or the end of a hold is sent
        // 0.1.86: no adjacent lane on the blinker side (corner, road edge): no detection request on that side.
        // Lane existence probability below ADJ_LANE_MIN (0.4); no lane data yet: the request is sent as before.
        const ADJ_LANE_MIN = 0.4;
        let sentSide = null, sentRecv = null;
        // 0.1.93: Settings "Lane and speed check" (gateLane, default On). On: receive while the speed is at or above the
        // threshold, and check only the turn side with an adjacent lane (below). Off: no speed and no lane check; the
        // turn signal still decides: the check runs on the signalled side, and nothing is asked without a signal.
        function gateOn() { return settings.get('gateLane') !== false; }
        function wantReceive() { return !gateOn() || (speedKmh !== null && speedKmh >= speedThreshold()); }
        // the side the sidecar is asked to check now: none without receive, without a turn signal, or without an adjacent lane
        function sidecarSide() {
            if (!gateOn()) return turnShown || 'none';
            const receive = wantReceive();
            if (!receive || !turnShown) return 'none';
            const p = laneProb(turnShown === 'left' ? 'laneLeft' : 'laneRight');
            if (typeof p === 'number' && p < ADJ_LANE_MIN) return 'none';
            if (laneOncoming(turnShown === 'left' ? 'laneLeft' : 'laneRight')) return 'none';
            return turnShown;
        }
        // the lane data and the turn signal are checked every 200 ms; a change is sent at once
        setInterval(() => {
            const changed = updateTurnSide();
            if (changed || sidecarSide() !== sentSide || wantReceive() !== sentRecv) sendSidecar();
        }, 200);
        // 0.1.85: the sampling rate (5, 4, 3 or 2 fps per pair) from the Settings. Sent when it changes and every 10 s,
        // so a restarted sidecar gets it again; the sidecar saves it only when it changes.
        let fpsSent = null, fpsSentAt = 0;
        function sendSampleFps() {
            const f = Number(settings.get('sampleFps'));
            const v = [5, 4, 3, 2].indexOf(f) >= 0 ? f : 3;
            // 0.1.127: sent only when it changes (a reconnect replays the last value)
            if (v !== fpsSent) {
                sendSidecarLine('fps\t' + v + '\n');
                fpsSent = v;
            }
        }
        // 0.1.88: the car's local clock: offset in minutes (to 15 min), DST included. Sent to the sidecar as its time zone.
        function setCarClock(v) {
            try {
                const t = v && v.time, d = v && v.date;
                if (!t || !d || !(d.year >= 2024)) return;
                // the car's wall clock read as if it were UTC, minus the real UTC now = the local offset
                const wall = Date.UTC(d.year, d.month - 1, d.day, t.hour, t.minute, t.second);
                const off = Math.round((wall - Date.now()) / (15 * 60000)) * 15;
                if (Math.abs(off) > 14 * 60) return;
                carOffsetMin = off;
            } catch (e) { /* keep the last value */ }
        }
        Promise.resolve(ctx.signals.watch('com.harman.infotainment.systeminfrastructure.autotime.autotime.AutoTime', 'Inst1', {
            current: (v) => setCarClock(v),
        }, log)).then((s2) => note('car clock ' + (s2 && s2.error ? 'error: ' + s2.error : 'subscribed')), (e) => note('car clock NOT subscribed: ' + errText(e)));
        let tzSent = null, tzSentAt = 0;
        function sendTimeZone() {
            if (carOffsetMin === null) return;
            const now = Date.now();
            if (carOffsetMin !== tzSent || now - tzSentAt >= 3600000) {
                sendSidecarLine('tz\t' + carOffsetMin + '\n');
                tzSent = carOffsetMin;
                tzSentAt = now;
            }
        }
        // 0.1.94: the H/W GPU decoder setting (hwDecoder, default On): 1 = the Intel Media SDK (GPU), 0 = software FFmpeg.
        // Sent when it changes and every 10 s, like the sampling rate.
        let hwSent = null, hwSentAt = 0;
        function sendDecoderMode() {
            const v = settings.get('hwDecoder') !== false;
            // 0.1.127: sent only when it changes (a reconnect replays the last value)
            if (v !== hwSent) {
                sendSidecarLine('decoder\t' + (v ? 1 : 0) + '\n');
                hwSent = v;
            }
        }
        // 0.1.111: the detection runtime (Settings detectRuntime: ncnn-int8, ov-fp32 or ov-int8).
        // 0.1.113: sent only when it changes (no periodic resend). The sidecar keeps the choice in a file and uses it on restart.
        let runtimeSent = null;
        function sendDetectRuntime() {
            const m = String(settings.get('detectRuntime') || 'ov-int8');
            const v = ['ncnn-int8', 'ov-fp32', 'ov-int8'].indexOf(m) >= 0 ? m : 'ov-int8';
            if (v !== runtimeSent) {
                sendSidecarLine('runtime\t' + v + '\n');
                runtimeSent = v;
            }
        }
        setInterval(() => { sendSampleFps(); sendTimeZone(); sendDecoderMode(); sendDetectRuntime(); }, 1000);
        // 0.1.109: declared before sendSidecar, which reads them (a let read before its line runs throws at start)
        // 0.1.119: the gong, one rule. The detection flag (sidecarSide() is a side: lane, speed and turn signal conditions
        // as set in Settings) on -> every 1 s look up the sidecar's warn; warn 1 -> requestGong, else stopGong.
        // The flag off -> stopGong (once) and nothing else.
        let gongOn = false;         // a requestGong is out (the car sounds INTERMITTENT)
        let lastSetText = '';       // 0.1.122: the last set line logged (declared before any tick runs)
        function sidecarWarn() { const f = sidecarSeen && sidecarSeen.f; return !!f && f[8] === '1'; }
        function detectionOn() { return sidecarSide() !== 'none'; }
        function sendSidecar() {
            updateTurnSide();
            const receive = wantReceive();
            const side = sidecarSide();
            sentSide = side;
            sentRecv = receive;
            const setText = 'set ' + (receive ? 1 : 0) + ' ' + side;   // 0.1.122: logged when it changes
            if (setText !== lastSetText) { lastSetText = setText; fileLog('sidecar ' + setText + ' (turn ' + (turnShown || 'none') + ', speed ' + (speedKmh === null ? 'na' : speedKmh.toFixed(1)) + ', gate ' + (gateOn() ? 'on' : 'off') + ')'); }
            sendSidecarLine('set\t' + (receive ? 1 : 0) + '\t' + side + '\n');
            // the car speed (km/h, one decimal) for the sidecar's motion check; na when unknown (0.1.74)
            sendSidecarLine('speed\t' + (speedKmh === null ? 'na' : speedKmh.toFixed(1)) + '\n');
            gongRule();   // 0.1.140: a change of the detection inputs is judged at once
        }

        // ----- lane-camera-sidecar warning (0.1.79: pushed, not polled). The sidecar's event socket sends each status
        //       change and each log line as it happens; warn 1 starts the CWA gong (INTERMITTENT, until warn is 0).
        //       A dropped connection (no sidecar) is made again after 1 s. Off unless Settings "warnSound". -----
        const EVENT_SOCK = '/dev/shm/lane-camera-sidecar/event.sock';
        const LOG_KEEP = 400;   // 0.1.109: the newest sidecar log lines kept (restored; the 0.1.104 edit dropped it)
        let sidecarSeen = null;
        let lastStatusKey = '';   // 0.1.122
        const WARN_LATCH_MS = 1000;   // 0.1.123
        let warnLatchUntil = 0;       // 0.1.123: warn 1 seen at this time keeps the gong on until this time
        let latchSide = 'none';       // 0.1.129: the side the latch belongs to; a change of side drops it
        // the last analysis of the sidecar (status field 11, from sidecar 0.1.14): its full text
        function analysisText() {
            if (!sidecarSeen) return 'not read yet';
            if (!sidecarSeen.f) return '-';
            const a = sidecarSeen.f[10];
            if (a === undefined) return 'sidecar too old (no analysis field)';
            return a === 'na' ? 'no analysis yet' : a;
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
        // what the sidecar received from this app, and when (status field 12, sidecar 0.1.31)
        function sidecarInputText() {
            if (!sidecarSeen) return 'not read yet';
            if (!sidecarSeen.f) return 'no sidecar answer';
            if (sidecarSeen.f[11] === undefined) return 'sidecar too old (no input field)';
            return sidecarSeen.f[11];
        }
        // 0.1.96: the decoder and the model, as asked and in use / loaded (status fields 13 and 14, sidecar 0.1.61)
        function decModelText() {
            if (!sidecarSeen) return 'not read yet';
            if (!sidecarSeen.f) return '-';
            if (sidecarSeen.f[12] === undefined) return 'sidecar too old (no decoder/model field)';
            return sidecarSeen.f[12] + '  |  ' + sidecarSeen.f[13];
        }
        function sidecarText() {
            if (!sidecarSeen) return 'not read yet';
            if (!sidecarSeen.f) return 'no answer (not running?), last try ' + ago(sidecarSeen.at, Date.now());
            const f = sidecarSeen.f;
            return 'state ' + f[2] + ', recv ' + f[3] + ', analyse ' + f[4] + ', phase ' + f[5] +
                ', map ' + f[6] + ', score ' + f[7] + ', warn ' + f[8];
        }
        // 0.1.109: the status text helpers (dropped by the 0.1.104 edit; render() read them)     // { at, f }: the last status line; f = its fields, or null when there is no sidecar
        function onSidecarLine(line) {
            if (line.startsWith('status\t')) {
                const f = line.split('\t');
                // 0.1.122: a status change (state, receive, phase, warn) goes to the log with the whole line
                const key = f.length >= 9 ? [f[2], f[3], f[5], f[8]].join('|') : 'no fields';
                if (key !== lastStatusKey) { lastStatusKey = key; fileLog('sidecar status: ' + trim(line, 300)); }
                sidecarSeen = { at: Date.now(), f: f.length >= 9 ? f : null };
                // 0.1.123: a warn 1 rings the gong for at least 1 s, even if the sidecar drops it sooner
                // 0.1.140: the sidecar's warn goes straight to the gong; the latch ends by a one-shot timer (no poll)
                // 0.1.140: a warn starts the gong at once, and the 1 s loop runs only while there is a warn (or its latch)
                if (f.length >= 9 && f[8] === '1') {
                    warnLatchUntil = Date.now() + WARN_LATCH_MS;
                    startWarnLoop();
                }
                gongRule();
            } else if (line.startsWith('log\t')) {
                sidecarLines.push(line.slice(4));
                if (sidecarLines.length > LOG_KEEP) sidecarLines.splice(0, sidecarLines.length - LOG_KEEP);
                sidecarLinesAt = Date.now();
            }
        }
        function connectEvents() {
            let buf = '';
            const c = net.connect(EVENT_SOCK);
            c.on('connect', () => fileLog('sidecar event socket connected'));
            c.on('data', (d) => {
                buf += d.toString();
                let i;
                while ((i = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, i);
                    buf = buf.slice(i + 1);
                    if (line) onSidecarLine(line);
                }
            });
            c.on('error', (e) => fileLog('socket error: ' + errText(e)));   // 0.1.122 (the close below makes the next try)
            c.on('close', () => {
                sidecarSeen = { at: Date.now(), f: null };
                fileLog('sidecar event socket closed');
                setTimeout(connectEvents, 1000);
            });
        }
        connectEvents();
        // 0.1.101: the sidecar's log lines come on their own socket (log.sock), so a busy log never drops the status
        const LOG_SOCK = '/dev/shm/lane-camera-sidecar/log.sock';
        function connectLog() {
            let buf = '';
            const c = net.connect(LOG_SOCK);
            // 0.1.102: the sidecar sends its newest 200 lines at each connect; the list is cleared so they are not doubled
            c.on('connect', () => { sidecarLines = []; });
            c.on('data', (d) => {
                buf += d.toString();
                let i;
                while ((i = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, i);
                    buf = buf.slice(i + 1);
                    if (line) onSidecarLine(line);
                }
            });
            c.on('error', (e) => fileLog('socket error: ' + errText(e)));   // 0.1.122 (the close below makes the next try)
            c.on('close', () => setTimeout(connectLog, 1000));
        }
        connectLog();
        // 0.1.90: the Drive Recorder's receiver daemon (mgu-driverec-rx) over its unix socket: 'status' only, never 'save'.
        // A short connection per read (not held open, so the Drive Recorder app keeps its own). Read only while the Status
        // page is shown (drWantedAt, set when it is drawn).
        const DR_RX_SOCK = '/var/opt/iteriodev-drplay/recd.sock';
        let drRx = null, drWantedAt = 0;   // drRx: { state RECORDING|WAITING|down|no answer, held, fps, at }
        function drText() {
            if (!drRx) return 'not read yet';
            if (drRx.state === 'down') return 'receiver not running';
            if (drRx.state === 'no answer') return 'receiver no answer';
            if (drRx.state === 'RECORDING') return 'receiver RECORDING, ' + drRx.held + ' s held, ' + drRx.fps + ' fps';
            return 'receiver ' + drRx.state + (drRx.state === 'WAITING' ? ' (no camera frames yet)' : '');
        }
        function pollDrRx() {
            if (Date.now() - drWantedAt > 5000) return;
            let buf = '', got = false;
            const c = net.connect(DR_RX_SOCK);
            c.setTimeout(2000);
            c.on('timeout', () => c.destroy());
            c.on('connect', () => c.write('hello\nstatus\n'));
            c.on('data', (d) => {
                buf += d.toString();
                let i;
                while ((i = buf.indexOf('\n')) >= 0) {
                    const f = buf.slice(0, i).split('\t');
                    buf = buf.slice(i + 1);
                    if (f[0] === 'status' && !got) {
                        got = true;
                        drRx = { state: f[1] || 'na', held: Number(f[2]) || 0, fps: Number(f[4]) || 0, at: Date.now() };
                        c.destroy();
                    }
                }
            });
            c.on('error', () => { drRx = { state: 'down', at: Date.now() }; });
            c.on('close', () => { if (!got && (!drRx || drRx.state !== 'down')) drRx = { state: 'no answer', at: Date.now() }; });
        }
        setInterval(pollDrRx, 3000);
        function gongType() { return settings.get('gongSound') || 'CWA'; }
        // 0.1.104: the gong by the warn flag. warn 0 -> 1 sets the flag, sends requestGong and starts the 1 s poll; the poll
        // re-sends requestGong while the flag is 1. The stop is sent only when the blind-spot request has been off for
        // the request goes to none (the turn signal is off): the poll stops, stopGong is sent, and the flag goes to 0.
        let gongReqN = 0;   // 0.1.105: every requestGong goes to the drive log (a re-request restarts the car's gong?)
        function gongRequest() {
            if (settings.get('warnSound') !== true) { fileLog('requestGong skipped: warnSound is off'); return; }   // 0.1.122
            gongReqN++;
            fileLog('requestGong #' + gongReqN + ' ' + gongType() + ' INTERMITTENT');
            sendGong('sidecar requestGong ' + gongType() + ' INTERMITTENT', 'requestGong', {
                location: GONG_LOCATION, identifier: GONG_IDENTIFIER, handle: GONG_HANDLE,
                duration: 'INTERMITTENT', type: gongType(), distance: 0, angle: 0 });
        }
        let gongRuleSeen = '';
        let warnLoop = null;   // 0.1.140: the 1 s loop of the gong rule; it runs only from a warn until the gong is off
        function startWarnLoop() { if (!warnLoop) warnLoop = setInterval(gongRule, 1000); }
        function stopWarnLoop() { if (warnLoop) { clearInterval(warnLoop); warnLoop = null; } }
        // 0.1.140: the gong rule runs at once on each sidecar status line (onSidecarLine) and on each change of the set/speed/stalk
        //          inputs (sendSidecar). A warn also starts a 1 s loop that runs only while the gong is on (or its latch), then stops.
        function gongRule() {
            const on = detectionOn();
            // 0.1.121: the rule's inputs go to the drive log when they change (diagnosis of "no requestGong")
            const ruleState = 'detection ' + (on ? 'on' : 'off') + ', warn ' + (sidecarWarn() ? 1 : 0) +
                ', warnSound ' + (settings.get('warnSound') === true ? 'on' : 'off') + ', blinker ' + (turnShown || 'none') +
                ', sidecar seen ' + (sidecarSeen ? (sidecarSeen.f ? 'yes' : 'no status') : 'never');
            if (ruleState !== gongRuleSeen) { gongRuleSeen = ruleState; fileLog('gong rule: ' + ruleState); }
            // 0.1.122: every 1 s look-up is logged with its decision and inputs
            const sideNow = sidecarSide();
            if (sideNow !== latchSide) { warnLatchUntil = 0; latchSide = sideNow; }   // 0.1.129: a new side starts with no latch
            if (!on) warnLatchUntil = 0;   // 0.1.123: detection flag off -> the latch is dropped (full stop, nothing held over)
            const warnNow = sidecarWarn() || Date.now() < warnLatchUntil;   // 0.1.123
            const decision = on && warnNow ? 'request' : (gongOn ? 'stop' : 'idle');
            if (on && warnNow) {
                gongRequest();
                gongOn = true;
            } else if (gongOn) {
                gongOn = false;
                fileLog('gong off: detection ' + (on ? 'on' : 'off') + ', warn ' + (sidecarWarn() ? 1 : 0) + ': stopGong sent');
                sendGong('sidecar stopGong', 'stopGong', { identifier: GONG_IDENTIFIER, handle: GONG_HANDLE });
            }
            if (!gongOn) stopWarnLoop();
        }
        Promise.resolve(ctx.signals.watch(SIG_VEH, INST, { statusCarSpeed2: (v) => {
            const s = (Array.isArray(v) ? v[0] : v) || {};
            const c = s.speedVehicleCentreOfGravity;
            speedRaw = c === undefined ? null : c;
            speedKmh = typeof c === 'number' && c !== 65535 ? c * CAR_SPEED_KMH_PER_RAW : null;
            sendSidecar();   // 0.1.79: on the change, not on a timer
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
            if (name === 'stalk') sendSidecar();   // 0.1.79: the lever sets the side when it changes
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

        // ----- test button: one gong of the Gong sound setting, then stop after 3 s; the same counters -----
        function testGong() {
            const type = gongType();
            note('test: requestGong ' + type + ' single');
            sendGong('TEST requestGong ' + type, 'requestGong', {
                location: GONG_LOCATION, identifier: GONG_IDENTIFIER, handle: GONG_HANDLE,
                duration: 'SINGLE', type: type, distance: 0, angle: 0 })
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
            if (page === 2) { drawWarn(cv, t); return present(cv.raw); }
            // the last refusal's full text, in two lines of 110 characters
            const reason = stats.lastGongError || '';
            const reasonLines = [reason.slice(0, 90), reason.slice(90, 180)];
            drWantedAt = Date.now();
            const rows = [
                ['App', 'running, up ' + Math.round((now - startedAt) / 1000) + ' s'],
                ['Sidecar', sidecarText()],
                ['Analysis', analysisText()],
                ['Input', sidecarInputText()],
                ['Decoder, model', trim(decModelText(), 105)],
                ['Camera', trim(cameraText() + '  |  DR ' + drText(), 130)],
                ...receivedRows(now),
                ['Gong requests', 'sent ' + stats.gongSent + ', accepted ' + stats.gongOk + ', refused ' + stats.gongFail],
                ['Last gong', stats.lastGong ? hms(stats.lastGongAt) + '  ' + stats.lastGong + '  ' + stats.lastGongResult + (stats.lastGongMs >= 0 ? ' (' + stats.lastGongMs + ' ms)' : '') : '-'],
                ['Reason', reasonLines[0] || '-'],
                ['', reasonLines[1] || ''],
                ['Car gong status', stats.gongStatus ? stats.gongStatus + ' events, last ' + stats.lastGongStatus : 'none yet'],
            ];
            // 10 rows at most: 36 px apart, 26 px text, so the last one stays above the footer lines at 478
            panel(cv, 48, 116, 1504);
            rows.forEach((row, i) => {
                const y = 156 + i * (rows.length > 10 ? 28 : 30);   // 0.1.96: 11 rows fit at 28 px
                const second = row[0] === '';   // the second line of the reason
                if (!second) cv.text(row[0], 76, y, 20, t.dim);
                cv.text(row[1] === '-' || row[0] === 'Reason' || second ? row[1] : trim(row[1], 100), second ? 76 : 300, y, 22, t.text);
                if (!second && i < rows.length - 1 && rows[i + 1][0] !== '') cv.fillRect(76, y + 12, 1428, 1, t.track);
            });
            cv.text('Log file: ' + trim(LOG_FILE, 110), 76, 490, 20, t.dim);
            cv.text(events.length ? hms(events[events.length - 1].t) + '  ' + trim(events[events.length - 1].s, 110) : 'no events yet', 76, 520, 20, t.dim);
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
        let warnState = '';
        // ----- Lane Warning: a road in perspective; the shapes are the recorder's (quad, line, fill), so their y is offset by SHIFT_UP here -----
        // shared drawing of the Lane Warning page: a road in perspective, the target lane tinted, a chevron, our car from behind
        const WARN_GREEN = '#33d17a', WARN_RED = '#ff3b30', WARN_DIM = '#3a3a44', WARN_YELLOW = '#ffd60a';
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
        // the arrow as two convex pieces (a shaft and a head): the GPU path cuts polygons itself, and a concave
        // one came out wrong there. dir -1 = left (the blinker side), +1 = right.
        function arrowPoly(cv, cx, cy, dir, c) {
            const p = (dx, dy) => [cx + dir * dx, cy + dy - SHIFT_UP];
            cv.raw.fill([p(-60, -16), p(10, -16), p(10, 16), p(-60, 16)], c);     // shaft
            cv.raw.fill([p(10, -44), p(60, 0), p(10, 44)], c);                    // head
        }
        function paintWarn(cv, t, inp) {
            const lever = inp.lever;
            const oncomingHere = lever === 'left' ? !!inp.ocl : (lever === 'right' ? !!inp.ocr : false);
            const state = !lever ? 'idle' : (oncomingHere ? 'oncoming' : (inp.warn ? 'warn' : 'clear'));
            const hot = state === 'warn' ? WARN_RED : (state === 'clear' ? WARN_GREEN : (state === 'oncoming' ? WARN_YELLOW : t.text));
            const tint = state === 'warn' ? '#3a1412' : (state === 'clear' ? '#0f2619' : (state === 'oncoming' ? '#2e2a0c' : null));
            const tgt = lever === 'left' ? [-520, -190] : (lever === 'right' ? [190, 520] : null);
            const lightL = inp.ocl ? WARN_YELLOW : (inp.pl >= 0.5 ? t.text : WARN_DIM), lightR = inp.ocr ? WARN_YELLOW : (inp.pr >= 0.5 ? t.text : WARN_DIM);
            // the road, the target lane tinted, then the lines
            wquad(cv, -520, 520, '#0d0d12');
            if (tgt && tint) wquad(cv, tgt[0], tgt[1], tint);
            wline(cv, -520, 9, 4, lever === 'left' ? hot : lightL);
            wline(cv, -190, 8, 3, lever === 'left' ? hot : t.text);
            wline(cv, 190, 8, 3, lever === 'right' ? hot : t.text);
            wline(cv, 520, 9, 4, lever === 'right' ? hot : lightR);
            // the chevron and, on a warning, the vehicle in the target lane
            // the arrow above the blinker-side lane: red = warning, green = clear
            if (tgt && state !== 'idle') {
                const mid = (tgt[0] + tgt[1]) / 2;
                arrowPoly(cv, roadX(mid, 215), 215, lever === 'left' ? -1 : 1, hot);
            }
            // our car from behind
            cv.roundRect(716, 344, 168, 96, 28, '#2b2b33');
            cv.roundRect(740, 356, 120, 36, 12, '#0b0b0e');
            cv.roundRect(724, 404, 40, 14, 6, '#ff3b30');
            cv.roundRect(836, 404, 40, 14, 6, '#ff3b30');
            // the text
            const head = state === 'warn' ? 'WARNING: vehicle in the ' + lever.toUpperCase() + ' lane'
                : state === 'oncoming' ? 'Oncoming lane on the ' + lever.toUpperCase() + ': not checked'
                : state === 'clear' ? 'Clear to change ' + lever
                : 'No turn signal: lane change not requested';
            cv.text(head, 76, 150, 32, state === 'warn' ? WARN_RED : (state === 'clear' ? WARN_GREEN : (state === 'oncoming' ? WARN_YELLOW : t.text)), { font: 'bold' });
            cv.text('Red arrow = lane-camera-sidecar warn 1; green = warn 0 (read every 0.5 s)', 76, 478, 22, t.dim);
            const n2 = (x) => (typeof x === 'number' ? x.toFixed(2) : '--');
            cv.text('Lane left p ' + n2(inp.pl) + ', right p ' + n2(inp.pr), 76, 506, 22, t.dim);
            return state;
        }

        function laneProb(name) {
            const ld = one(dg.lanesDet && dg.lanesDet.value);
            const l = one(pk(ld, name));
            const v = l ? pk(l, 'lane_existence_probability') : undefined;
            return v;
        }
        // 0.1.89: the neighbour lane is the oncoming direction (laneType ONCOMING = 3) with a type probability of at least 0.4
        const ONCOMING_TYPE = 3, ADJ_TYPE_MIN = 0.4;
        function laneOncoming(name) {
            const ld = one(dg.lanesDet && dg.lanesDet.value);
            const l = one(pk(ld, name));
            if (!l) return false;
            const lt = pk(l, 'laneType');
            const tp = pk(l, 'lane_type_existence_probability');
            if (typeof tp === 'number' && tp < ADJ_TYPE_MIN) return false;
            return lt === ONCOMING_TYPE || (typeof lt === 'string' && lt.indexOf('ONCOMING') >= 0);
        }
        function drawWarn(cv, t) {
            panel(cv, 48, 116, 1504);
            const lever = leverSide();
            const state = paintWarn(cv, t, { lever: lever, warn: detectionOn() && sidecarWarn(), pl: laneProb('laneLeft'), pr: laneProb('laneRight'), ocl: laneOncoming('laneLeft'), ocr: laneOncoming('laneRight') });
            cv.text('Sidecar: ' + trim(sidecarText(), 110), 76, 532, 20, t.dim);
            if (state !== warnState) {
                warnState = state;
                fileLog('LANE WARN ' + state + ' lever ' + (lever || '-') + ' sidecar warn ' + (sidecarWarn() ? 1 : 0));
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

        ui.onClick('BTN_ACTION', () => { trace('CLICK', 'BTN_ACTION'); testGong(); });   // 0.1.124
        // 0.1.120: the Log page's Clear log button clears the screen's log (sidecar lines and events); the file log is kept
        ui.onClick('BTN_CLEAR_LOG', () => {
            trace('CLICK', 'BTN_CLEAR_LOG');   // 0.1.124
            sidecarLines = [];
            events.length = 0;
            logY = 0;
            fileLog('screen log cleared (the file log is kept)');
            render();
        });
        ui.onClick('BTN_SETTINGS', () => { trace('CLICK', 'BTN_SETTINGS'); render(); });   // 0.1.124
        settings.onChange((key) => {
            trace('SETTING', key + ' = ' + JSON.stringify(settings.get(key)));   // 0.1.124
            if (key === 'clearModel' && settings.get('clearModel') === true) {
                // 0.1.114: back to the default runtime (ncnn INT8); the sidecar removes its saved choice
                sendSidecarLine('runtime_clear\n');
                runtimeSent = 'ov-int8';
                settings.set('detectRuntime', 'ov-int8');
                settings.set('clearModel', false);
                fileLog('clear model: detectRuntime set to ov-int8, sidecar saved runtime cleared');
            }
            if (key === 'resetStatus' && settings.get('resetStatus')) {
                resetCounters();
                settings.set('resetStatus', false);
            }
            render();
        });
        ctx.onTab((i) => { page = i; laneFastSync(); render(); });
        // the Log page: a drag scrolls it (down = older lines); the other pages take no touch
        if (ctx.onTouch) ctx.onTouch((phase, x, y) => {
            if (page !== 1) return false;
            if (phase === 1) { logDrag = { y: y, start: logY }; return true; }
            if (phase === 2 && logDrag) {
                const max = Math.max(0, logRows().length - LOG_ROWS);
                logY = Math.max(0, Math.min(max, logDrag.start + Math.round((y - logDrag.y) / LOG_LINE_H)));
                render();
                return true;
            }
            if (phase === 3) logDrag = null;
            return true;
        });
        // 4 ticks a second; the screen is drawn when 1 s has passed since the last draw (taps, scrolls and tabs draw at once)
        // the loop is paced by the renderer (up to 60 fps); Lane Warning draws every 0.1 s (10 fps), the other pages every 0.5 s
        // 0.1.137: the main loop runs at 2 Hz (a draw every 0.5 s); the Lane Warning page (page 2) gets its 10 fps
        // from a timer that runs only while that page is shown on the MAIN screen
        ctx.loop('MAIN', 2, async () => {
            if (Date.now() - lastDrawAt < 500) return;
            await render();
        });
        let mainShown = !!(ui.isVisible && ui.isVisible('MAIN')), laneFast = null;
        function laneFastSync() {
            const want = mainShown && page === 2;
            if (want && !laneFast) {
                laneFast = setInterval(() => {
                    if (Date.now() - lastDrawAt < 100) return;
                    try { render(); } catch (e) { log.warn('lane fast: ' + e); }
                }, 100);
            } else if (!want && laneFast) { clearInterval(laneFast); laneFast = null; }
        }
        // 0.1.138: the sidecar is told when the MAIN screen shows (1) or not (0): it works its status only while shown
        function sendUiShown() { sendSidecarLine('ui\t' + (mainShown ? 1 : 0) + '\n'); }
        ui.onVisible((name, v) => { if (name === 'MAIN') { mainShown = !!v; sendUiShown(); laneFastSync(); } });
        sendUiShown();
        laneFastSync();
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
