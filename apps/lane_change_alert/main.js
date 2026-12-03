'use strict';
/**
 * Lane Change Alert (lane_change_alert) 0.1.35 (diagnostic)
 *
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

        fileLog('app started 0.1.35, log file ' + LOG_FILE);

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
        dgField('arrows', SIG_DISPLAY, 'displayArrows');
        dgField('marks', SIG_DISPLAY, 'displayLaneMarkings');
        dgField('objD', SIG_FASUS, 'objectDataSideDriver');
        dgField('objP', SIG_FASUS, 'objectDataSidePassenger');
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
        function dgHit(name, v) {
            const r = dg[name];
            r.n++;
            r.at = Date.now();
            r.last = trim(JSON.stringify(v), 160);
            fileLog('DG ' + name + ' #' + r.n + ' ' + trim(JSON.stringify(v), 600));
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

        // 0.1.34: the qualifier field is also READ once a second: its value now, whether or not it changed. One call at a time.
        let qualP = null, qualReading = false, qualLastStr = '', qualReadOk = 0, qualReadFail = 0, qualReadErr = '', lastReadAt = 0;
        function readQual() {
            if (qualReading) return;
            qualReading = true;
            Promise.resolve().then(() => qualP || ctx.signals.proxy(SIG_LCA, INST).then((p) => { qualP = p; return p; }))
                .then((p) => ctx.signals.get(p, FIELD_QUAL, 3000))
                .then((v) => {
                    qualReadOk++; lastReadAt = Date.now(); qualReadErr = '';
                    const s = JSON.stringify(v);
                    if (s !== qualLastStr) { qualLastStr = s; fileLog('READ qualifier: ' + trim(s, 600)); }
                })
                .catch((e) => {
                    qualReadFail++; qualP = null;
                    const m = errText(e);
                    if (m !== qualReadErr) { qualReadErr = m; fileLog('READ qualifier failed: ' + m); }
                })
                .then(() => { qualReading = false; });
        }
        setInterval(readQual, 1000);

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

        // ----- screen -----
        function render() {
            const t = ctx.theme();
            const now = Date.now();
            const cv = ctx.canvas(W, H).clear(t.bg);
            cv.text('LANE CHANGE ALERT 0.1.33', 48, 72, 30, t.text, { font: 'bold', spacing: 2 });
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
                ['Qualifier field', (stats.qualSubscribed === false ? 'NOT subscribed ' + stats.qualError + '; ' : '') + stats.qualCount + ', last ' + ago(stats.lastQualAt, now)],
                ['Lane warning', 'left ' + stats.laneL + ', right ' + stats.laneR + ', changes ' + stats.laneChanges + ', last ' + ago(stats.lastLaneAt, now)],
                ['Raw arrivals', 'qual ' + rawQ() + ', warning ' + rawW()],
                ['Read 1 s', qualReadOk + ' ok, ' + qualReadFail + ' failed' + (qualReadErr ? ' (' + qualReadErr.slice(0, 60) + ')' : '') + ', last ' + ago(lastReadAt, now)],
                ['Seen values', Object.keys(stats.laneSeen).map((k) => k + ' x' + stats.laneSeen[k]).join('; ') || '-'],
                ['LC info', 'laneChange ' + dgCount('info') + ', fused ' + dgCount('fused') + ', lanes ' + dgCount('lanes') + ', bound ' + dgCount('bound')],
                ['Display', 'arrows ' + dgCount('arrows') + ', lane marks ' + dgCount('marks')],
                ['FASuS side', 'obj drv ' + dgCount('objD') + ', obj pas ' + dgCount('objP') + ', prot L ' + dgCount('protL') + ', prot R ' + dgCount('protR')],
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
            return ui.image('MAIN_GFX', cv);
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
        ctx.loop('MAIN', 1, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
