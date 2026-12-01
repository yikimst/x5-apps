'use strict';
/**
 * Lane Change Alert (lane_change_alert) 0.1.21 (diagnostic)
 *
 * 0.1.21 adds a GONG tab: while the car reports PLAYING, the page is red with a large blue PLAYING in the middle;
 * NOT_PLAYING gives a yellow page with a large black NOT_PLAYING.
 *
 * 0.1.20 adds two diagnostic watches to find out why the blind-spot event never arrives: the LateralCollisionAvoidance
 * field lateralCollisionAvoidanceQualifiers (change notifier), and the AssistedDrivingViewLateralCollisionAvoidance event
 * assistedDrivingViewLcaInput. Each has its own counter and last payload on the main screen.
 *
 * When the blind-spot warning starts to flash on the exterior mirror (LateralCollisionAvoidance event, mirror level 2),
 * the car's warning gong is requested once (IGPCommand.requestGong, single), if the setting "Warning sound" is CWA or WA.
 *
 * The main screen counts, in order: warning events received, flashing starts (blinks), gong requests sent, accepted
 * and refused by the car (with the last refusal), and the car's own gong status events. Every line also goes to
 * lane_change_alert.log in the app's data folder (the newest 512 KB; one old file kept).
 *
 * A separate app on purpose: a fault here must never take the navigation (traffic_guidance) down.
 * The gong identifier is not in the catalog (GONG_IDENTIFIER, 0 for now); the car's own gong statuses show which
 * identifiers the car uses.
 * Node 8 syntax only. ASCII text only (the car's font has no Korean glyphs).
 */
const mgu = require('./kit/mgu');
const fs = require('fs');
const path = require('path');
const G = require('./kit/gauges');

const SIG_LCA = 'de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance';
const EV_LCA = 'requestWarningSteeringWheelExteriorMirror';
const SIG_GONG = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';
const EV_GONG = 'gongStatusChangeAndConfirmation';
const FIELD_QUAL = 'lateralCollisionAvoidanceQualifiers';
const SIG_ADAS = 'de.bmw.dass.driverassistanceapplications.AssistedDrivingViewLateralCollisionAvoidance';
const EV_ADAS = 'assistedDrivingViewLcaInput';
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
        const stats = {
            lcaSubscribed: null, lcaError: '',
            lcaEvents: 0, lastLcaAt: 0, lastPayload: '',
            blinks: 0, lastBlinkAt: 0,
            gongSent: 0, gongOk: 0, gongFail: 0, lastGong: '', lastGongAt: 0, lastGongResult: '', lastGongError: '',
            gongStatus: 0, lastGongStatus: '',
            qualSubscribed: null, qualError: '', qualCount: 0, lastQualAt: 0, lastQualPayload: '',
            adasSubscribed: null, adasError: '', adasCount: 0, lastAdasAt: 0, lastAdasPayload: '',
        };
        let warnOn = false;

        function note(s) {
            events.push({ t: Date.now(), s: s });
            if (events.length > EVENTS_MAX) events.shift();
            log.info(s);
            fileLog(s);
        }

        fileLog('app started 0.1.21, log file ' + LOG_FILE);

        // ----- the gong: one place sends every request and counts it -----
        let gongP = null;
        function gongProxy() {
            return gongP ? Promise.resolve(gongP) : ctx.signals.proxy(SIG_GONG, INST).then((p) => { gongP = p; return p; });
        }
        function sendGong(label, method, args, afterMs) {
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

        // ----- diagnostics (0.1.20): does anything else from the blind-spot service arrive? -----
        function onQual(v) {
            stats.qualCount++;
            stats.lastQualAt = Date.now();
            stats.lastQualPayload = trim(JSON.stringify(v), 120);
            fileLog('QUAL field #' + stats.qualCount + ' ' + trim(JSON.stringify(v), 600));
        }
        Promise.resolve(ctx.signals.watch(SIG_LCA, INST, { [FIELD_QUAL]: onQual }, log))
            .then(() => { stats.qualSubscribed = true; note('qualifier field subscribed'); })
            .catch((e) => { stats.qualSubscribed = false; stats.qualError = errText(e); note('qualifier field NOT subscribed: ' + stats.qualError); });

        function onAdas(v) {
            stats.adasCount++;
            stats.lastAdasAt = Date.now();
            stats.lastAdasPayload = trim(JSON.stringify(v), 120);
            fileLog('ADAS event #' + stats.adasCount + ' ' + trim(JSON.stringify(v), 600));
        }
        ctx.signals.proxy(SIG_ADAS, INST)
            .then((p) => ctx.signals.on(p, EV_ADAS, onAdas, log))
            .then(() => { stats.adasSubscribed = true; note('assisted driving LCA event subscribed'); })
            .catch((e) => { stats.adasSubscribed = false; stats.adasError = errText(e); note('assisted driving LCA NOT subscribed: ' + stats.adasError); });

        // ----- the car's own gong status events (any identifier): they come only when a gong plays -----
        ctx.signals.proxy(SIG_GONG, INST)
            .then((p) => { gongP = p; return ctx.signals.on(p, EV_GONG, (v) => {
                stats.gongStatus++;
                gongNow = (v && v.gongStatus) || ''; gongNowAt = Date.now(); render();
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

        // ----- screen: two tabs, LANE CHANGE (diagnostic rows) and GONG (the car's gong status) -----
        const PAGES = ['LANE CHANGE', 'GONG'];
        const RED = '#c0392b', BLUE = '#1f4fff', YELLOW = '#f1c40f';
        let page = 0;
        let gongNow = '', gongNowAt = 0;
        function gongView(cv, t, now) {
            if (gongNow === 'PLAYING') {
                cv.text('PLAYING', 800, 320, 160, BLUE, { align: 'center', font: 'bold' });
            } else if (gongNow === 'NOT_PLAYING') {
                cv.text('NOT_PLAYING', 800, 320, 130, '#000000', { align: 'center', font: 'bold' });
            } else {
                cv.text('GONG', 800, 200, 40, t.text, { align: 'center', font: 'bold', spacing: 2 });
                cv.text(gongNow || 'no gong status yet', 800, 270, 32, t.dim, { align: 'center' });
                cv.text('last change ' + ago(gongNowAt, now), 800, 320, 22, t.dim, { align: 'center' });
            }
            return cv;
        }

        function render() {
            const t = ctx.theme();
            const now = Date.now();
            const gongBg = gongNow === 'PLAYING' ? RED : gongNow === 'NOT_PLAYING' ? YELLOW : t.bg;
            const cv = ctx.canvas(W, H).clear(page === 1 ? gongBg : t.bg);
            G.frame(cv, t, PAGES, page, []);
            if (page === 1) return ui.image('MAIN_GFX', gongView(cv, t, now));
            cv.text('LANE CHANGE ALERT 0.1.21', 48, 72, 30, t.text, { font: 'bold', spacing: 2 });
            cv.text('diagnostic', 1552, 72, 22, t.dim, { align: 'right' });
            cv.fillRect(48, 98, 1504, 2, t.track);
            const sound = settings.get('warnSound');
            // the last refusal's full text, in two lines of 110 characters
            const reason = stats.lastGongError || '';
            const reasonLines = [reason.slice(0, 110), reason.slice(110, 220)];
            const rows = [
                ['App', 'running, up ' + Math.round((now - startedAt) / 1000) + ' s'],
                ['Warning event', stats.lcaSubscribed === null ? 'subscribing' : stats.lcaSubscribed ? 'subscribed' : 'NOT subscribed ' + stats.lcaError],
                ['Events seen', stats.lcaEvents + ', last ' + ago(stats.lastLcaAt, now)],
                ['Last payload', stats.lastPayload || '-'],
                ['Qualifier field', (stats.qualSubscribed === false ? 'NOT subscribed ' + stats.qualError + '; ' : '') + stats.qualCount + ', last ' + ago(stats.lastQualAt, now)],
                ['Qualifier payload', stats.lastQualPayload || '-'],
                ['Assisted LCA event', (stats.adasSubscribed === false ? 'NOT subscribed ' + stats.adasError + '; ' : '') + stats.adasCount + ', last ' + ago(stats.lastAdasAt, now)],
                ['Blinks (gong trigger)', stats.blinks + ', last ' + ago(stats.lastBlinkAt, now)],
                ['Warning sound', sound + (sound === 'off' ? ' (no sound on blinks)' : '')],
                ['Gong requests', 'sent ' + stats.gongSent + ', accepted ' + stats.gongOk + ', refused ' + stats.gongFail],
                ['Last gong', stats.lastGong ? hms(stats.lastGongAt) + '  ' + stats.lastGong + '  ' + stats.lastGongResult : '-'],
                ['Reason', reasonLines[0] || '-'],
                ['', reasonLines[1] || ''],
                ['Car gong status', stats.gongStatus ? stats.gongStatus + ' events, last ' + stats.lastGongStatus : 'none yet'],
            ];
            rows.forEach((row, i) => {
                const y = 128 + i * 25;
                cv.text(row[0], 48, y, 20, t.dim);
                cv.text(row[0] === 'Reason' || row[0] === '' ? row[1] : trim(row[1], 92), row[0] === '' ? 48 : 380, y, row[0] === '' ? 20 : 22, t.text);
            });
            cv.text('Log file: ' + trim(LOG_FILE, 110), 48, 470, 20, t.dim);
            cv.text(events.length ? hms(events[events.length - 1].t) + '  ' + trim(events[events.length - 1].s, 110) : 'no events yet', 48, 500, 20, t.dim);
            return ui.image('MAIN_GFX', cv);
        }

        function resetCounters() {
            stats.lcaEvents = 0; stats.lastLcaAt = 0; stats.lastPayload = '';
            stats.blinks = 0; stats.lastBlinkAt = 0;
            stats.gongSent = 0; stats.gongOk = 0; stats.gongFail = 0;
            stats.lastGong = ''; stats.lastGongAt = 0; stats.lastGongResult = ''; stats.lastGongError = '';
            stats.gongStatus = 0; stats.lastGongStatus = '';
            stats.qualCount = 0; stats.lastQualAt = 0; stats.lastQualPayload = '';
            stats.adasCount = 0; stats.lastAdasAt = 0; stats.lastAdasPayload = '';
            note('counters reset');
        }

        ui.onClick('BTN_ACTION', testGong);
        ui.onClick('BTN_SETTINGS', () => render());
        ctx.onTab((i) => { page = i; render(); });
        settings.onChange((key) => {
            if (key === 'resetStatus' && settings.get('resetStatus')) {
                resetCounters();
                settings.set('resetStatus', false);
            }
            render();
        });
        ctx.loop('MAIN', 1, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
