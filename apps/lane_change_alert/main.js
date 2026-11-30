'use strict';
/**
 * Lane Change Alert (lane_change_alert) 0.1.17 - diagnostic stage (instance '1', events under _broadcasts)
 *
 * A separate app on purpose: a fault here must never take the navigation (traffic_guidance) down.
 *
 * Stage 1 (now): subscribes to the blind-spot warning event of LateralCollisionAvoidance and logs what arrives
 * (payload, time, count). The sound is off unless the setting "Warning sound" is CWA or WA AND the payload has been
 * decoded: isWarningActive() returns null until then, so nothing sounds.
 *
 * Gong: IGPCommand.requestGong / stopGong (BMW's warning gong player). GongType CWA = 1, WA = 2 (catalog).
 * Node 8 syntax only. ASCII text only (the car's font has no Korean glyphs).
 */
const mgu = require('./kit/mgu');
const fs = require('fs');
const path = require('path');

const SIG_LCA = 'de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance';
const EV_LCA = 'requestWarningSteeringWheelExteriorMirror';
const SIG_GONG = 'de.bmw.infotainment.gp.gongplayer.IGPCommand';
const EV_GONG = 'gongStatusChangeAndConfirmation';
const INST = '1';
const GONG_TYPE = { CWA: 1, WA: 2 };     // GongType enum (catalog)
const GONG_DURATION_INTERMITTENT = 1;    // GongDuration: SINGLE 0, INTERMITTENT 1
const GONG_HANDLE = 1;
// Location and identifier of the gong are not in the catalog; set on the car (see README).
const GONG_LOCATION = 0, GONG_IDENTIFIER = 0;
const EVENTS_MAX = 40;
const W = 1600, H = 520;

const pad = (n) => (n < 10 ? '0' : '') + n;
const hms = (t) => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 1000)) + ' s ago' : 'never');
const trim = (s, n) => (String(s).length > n ? String(s).slice(0, n - 3) + '...' : String(s));

/**
 * The payload of the warning event -> true (warning on), false (off), or null (not decoded yet).
 * Stays null until the car logs show the payload layout; then it is filled in here.
 */
/**
 * Flashing (blink) warning on? Levels from the BMW warning-request spec (the catalog only gives UInt8 with
 * default 15): 0 no warning, 1 steady on (vehicle in the blind spot), 2 flashing (blind spot and turn signal),
 * 3 invalid / error, 15 default. Only 2 counts: the gong plays when the flashing starts.
 * Returns null when the payload has no mirror fields (then nothing sounds). Check on the car: see "Other signals"
 * and the LCA event lines in the log.
 */
const LVL_FLASH = 2;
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

        // Log file: every line below also goes to <app data folder>/lane_change_alert.log (timestamped). When it
        // passes LOG_MAX it is moved to lane_change_alert.log.1 (one old file kept). A write error only warns.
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
        fileLog('app started, log file ' + LOG_FILE);
        const events = [];
        const stats = { lcaEvents: 0, lcaSubscribed: null, lcaError: '', lastLcaAt: 0, lastPayload: '',
            gongCalls: 0, gongFail: 0, gongLastAt: 0, gongLast: '', gongPlaying: false, gongStatusEvents: 0, gongLastStatus: '' };

        function note(s) {
            events.push({ t: Date.now(), s: s });
            if (events.length > EVENTS_MAX) events.shift();
            log.info(s);
            fileLog(s);
        }

        // ----- the car's warning gong -----
        // One single (not intermittent) gong per blink, the sound from the setting. A minimum gap stops rapid repeats.
        const PULSE_MIN_MS = 800;
        let lastPulse = 0;
        function pulse() {
            const sound = settings.get('warnSound');
            if (sound !== 'CWA' && sound !== 'WA') return;
            const now = Date.now();
            if (now - lastPulse < PULSE_MIN_MS) return;
            lastPulse = now;
            stats.gongCalls++;
            stats.gongLastAt = now;
            stats.gongLast = 'requestGong ' + sound + ' (blink)';
            gongProxy().then((p) => ctx.signals.call(p, 'requestGong', {
                location: GONG_LOCATION, identifier: GONG_IDENTIFIER, handle: GONG_HANDLE,
                duration: 'SINGLE', type: sound, distance: 0, angle: 0 }, 5000))
                .then(() => note(stats.gongLast + ' sent'), (e) => {
                    stats.gongFail++;
                    stats.gongLast += ' FAILED';
                    note(stats.gongLast + ': ' + (e && e.message ? e.message : e));
                });
        }

        let gongP = null;
        function gongProxy() {
            return gongP ? Promise.resolve(gongP) : ctx.signals.proxy(SIG_GONG, INST).then((p) => { gongP = p; return p; });
        }
        function gong(on) {
            if (on === stats.gongPlaying) return;
            const sound = settings.get('warnSound');
            if (on && (sound !== 'CWA' && sound !== 'WA')) return;
            stats.gongPlaying = on;
            stats.gongCalls++;
            stats.gongLastAt = Date.now();
            stats.gongLast = (on ? 'requestGong ' : 'stopGong ') + (on ? sound : '');
            const call = on
                ? gongProxy().then((p) => ctx.signals.call(p, 'requestGong', {
                    location: GONG_LOCATION, identifier: GONG_IDENTIFIER, handle: GONG_HANDLE,
                    duration: 'SINGLE', type: sound, distance: 0, angle: 0 }, 5000))
                : gongProxy().then((p) => ctx.signals.call(p, 'stopGong', {
                    identifier: GONG_IDENTIFIER, handle: GONG_HANDLE }, 5000));
            call.then(() => note(stats.gongLast + ' sent'), (e) => {
                stats.gongFail++;
                stats.gongLast += ' FAILED';
                note(stats.gongLast + ': ' + (e && e.message ? e.message : e));
            });
        }

        // ----- the blind-spot warning event -----
        function onWarning(v) {
            stats.lcaEvents++;
            stats.lastLcaAt = Date.now();
            stats.lastPayload = trim(JSON.stringify(v), 120);
            // every payload goes to the log file (the layout is still unknown); the app log gets the first 5 and every 20th
            const raw = JSON.stringify(v);
            fileLog('LCA event #' + stats.lcaEvents + ' ' + String(raw).slice(0, 600));
            if (stats.lcaEvents <= 5 || stats.lcaEvents % 20 === 0) {
                log.info('LCA event #' + stats.lcaEvents + ' ' + String(raw).slice(0, 600));
            }
            const active = isWarningActive(v);
            if (active === null) {
                if (stats.lcaEvents === 1) note('warning event arrived, payload not decoded yet: no sound');
                return;
            }
            // Sounds on each blink, not while the mirror stays lit: one short gong when the warning turns on
            // (a new blink), nothing while it stays on or when it goes off.
            if (active && !stats.warnOn) {
                stats.warnOn = true;
                note('warning blink: gong');
                pulse();
            } else if (!active && stats.warnOn) {
                stats.warnOn = false;
                note('warning off');
            }
        }

        // ----- diagnostics: other driver-assistance signals, written to the log file only when they change -----
        // (to see which of them moves when the blind-spot warning or a collision warning is on)
        const DIAG_MAX = 300;
        const diagLast = {}, diagCount = {};
        function diag(name, v) {
            let s;
            try { s = JSON.stringify(v); } catch (e) { s = String(v); }
            if (diagLast[name] === s) return;
            diagLast[name] = s;
            diagCount[name] = (diagCount[name] || 0) + 1;
            if (diagCount[name] > DIAG_MAX) return;
            fileLog('DIAG ' + name + ' #' + diagCount[name] + ' ' + String(s).slice(0, 600));
        }
        const errText = (e) => (e && e.message ? e.message : String(e));
        // side objects of the parking assistant (ParkingObjects): diagnostic only
        ctx.signals.watch('de.bmw.sensors.objects.ParkingObjects', '1', {
            objectDataSideDriver: (v) => diag('sideDriver', v),
            objectDataSidePassenger: (v) => diag('sidePassenger', v),
        }, log, { pollMs: 1000 }).then((r) => note('diag side objects ' + (r && r.error ? 'NOT subscribed: ' + r.error : 'subscribed')),
            (e) => note('diag side objects NOT subscribed: ' + errText(e)));
        ctx.signals.proxy('de.bmw.dass.driverassistanceapplications.AssistedDrivingViewLateralCollisionAvoidance', '1')
            .then((p) => ctx.signals.on(p, 'assistedDrivingViewLcaInput', (v) => diag('advLcaInput', v), log))
            .then(() => note('diag assisted-driving LCA subscribed'), (e) => note('diag assisted-driving LCA NOT subscribed: ' + errText(e)));
        ctx.signals.proxy('de.bmw.dass.driverassistanceapplications.KeepDistanceObjectsLegacy', '1')
            .then((p) => {
                ctx.signals.on(p, 'keepDistanceObjects1', (v) => diag('keepDist1', v), log);
                return ctx.signals.on(p, 'keepDistanceObjects2', (v) => diag('keepDist2', v), log);
            })
            .then(() => note('diag keep-distance subscribed'), (e) => note('diag keep-distance NOT subscribed: ' + errText(e)));

        ctx.signals.proxy(SIG_LCA, INST)
            .then((p) => ctx.signals.on(p, EV_LCA, onWarning, log))
            .then(() => { stats.lcaSubscribed = true; note('warning event subscribed'); })
            .catch((e) => { stats.lcaSubscribed = false; stats.lcaError = String(e && e.message ? e.message : e); note('warning event NOT subscribed: ' + stats.lcaError); });

        ctx.signals.proxy(SIG_GONG, INST)
            .then((p) => { gongP = p; return ctx.signals.on(p, EV_GONG, (v) => {
                stats.gongStatusEvents++;
                stats.gongLastStatus = trim(JSON.stringify(v), 100);
                const raw = String(JSON.stringify(v));
                fileLog('gong status #' + stats.gongStatusEvents + ' ' + raw.slice(0, 400));
                if (stats.gongStatusEvents <= 5) log.info('gong status #' + stats.gongStatusEvents + ' ' + raw.slice(0, 400));
            }, log); })
            .then(() => note('gong status subscribed'))
            .catch((e) => note('gong status NOT subscribed: ' + (e && e.message ? e.message : e)));


        // ----- screen: one line each, redrawn once a second while shown -----
        function render() {
            const t = ctx.theme();
            const now = Date.now();
            const cv = ctx.canvas(W, H).clear(t.bg);
            cv.text('LANE CHANGE ALERT', 48, 72, 30, t.text, { font: 'bold', spacing: 2 });
            cv.text('diagnostic', 1552, 72, 22, t.dim, { align: 'right' });
            cv.fillRect(48, 98, 1504, 2, t.track);
            const rows = [
                ['App', 'running, up ' + Math.round((now - startedAt) / 1000) + ' s'],
                ['Warning event', stats.lcaSubscribed === null ? 'subscribing' : stats.lcaSubscribed ? 'subscribed' : 'NOT subscribed ' + stats.lcaError],
                ['Events seen', stats.lcaEvents + ', last ' + ago(stats.lastLcaAt, now)],
                ['Other signals', ['advLcaInput', 'keepDist1', 'keepDist2', 'sideDriver', 'sidePassenger'].map((k) => k + ' ' + (diagCount[k] || 0)).join(', ') + ' (changes)'],
                ['Last payload', stats.lastPayload || '-'],
                ['Warning sound', settings.get('warnSound') + (settings.get('warnSound') === 'off' ? ' (no sound)' : '')],
                ['Gong', (stats.gongPlaying ? 'playing' : 'idle') + ', calls ' + stats.gongCalls + ', failed ' + stats.gongFail],
                ['Gong status', stats.gongStatusEvents ? stats.gongStatusEvents + ' events, last ' + stats.gongLastStatus : 'none yet'],
            ];
            rows.forEach((row, i) => {
                const y = 132 + i * 46;
                cv.text(row[0], 48, y, 22, t.dim);
                cv.text(trim(row[1], 90), 360, y, 24, t.text);
            });
            cv.text('Log file: ' + trim(LOG_FILE, 110), 48, 470, 20, t.dim);
            cv.text('Data folder: ' + trim(ctx.dataDir, 110), 48, 490, 20, t.dim);
            cv.text(events.length ? hms(events[events.length - 1].t) + '  ' + trim(events[events.length - 1].s, 110) : 'no events yet', 48, 512, 20, t.dim);
            return ui.image('MAIN_GFX', cv);
        }

        // Test button (MAIN): sends one CWA gong, single (not intermittent), regardless of the Warning sound setting,
        // then stops it after 3 s. Shows whether the platform lets this app call requestGong at all.
        function testCwa() {
            // a new test starts with clear gong status counters
            stats.gongStatusEvents = 0;
            stats.gongLastStatus = '';
            stats.gongLast = 'TEST requestGong CWA';
            note('test: requestGong CWA single');
            gongProxy().then((p) => ctx.signals.call(p, 'requestGong', {
                location: GONG_LOCATION, identifier: GONG_IDENTIFIER, handle: GONG_HANDLE,
                duration: 'SINGLE', type: 'CWA', distance: 0, angle: 0 }, 5000))
                .then(() => {
                    note('test: requestGong CWA sent');
                    setTimeout(() => gongProxy().then((p) => ctx.signals.call(p, 'stopGong', {
                        identifier: GONG_IDENTIFIER, handle: GONG_HANDLE }, 5000))
                        .then(() => note('test: stopGong sent'), (e) => note('test: stopGong FAILED: ' + (e && e.message ? e.message : e))), 3000);
                }, (e) => note('test: requestGong FAILED: ' + (e && e.message ? e.message : e)));
        }
        ui.onClick('BTN_ACTION', testCwa);
        ui.onClick('BTN_SETTINGS', () => render());
        settings.onChange((key) => {
            if (key === 'resetStatus' && settings.get('resetStatus')) {
                // clear the counters and the last values; the setting goes back to off
                stats.lcaEvents = 0; stats.lastLcaAt = 0; stats.lastPayload = '';
                stats.gongStatusEvents = 0; stats.gongLastStatus = ''; stats.gongCalls = 0; stats.gongFail = 0;
                Object.keys(diagLast).forEach((k) => { delete diagLast[k]; delete diagCount[k]; });
                note('status counters reset');
                settings.set('resetStatus', false);
                return render();
            }
            if (key === 'warnSound' && settings.get('warnSound') === 'off') gong(false);
            render();
        });
        ctx.loop('MAIN', 1, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
