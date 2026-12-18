'use strict';
/**
 * Cluster ETA (cluster_eta) 0.1.50.
 *
 * 0.1.50: the ETA comes from traffic_guidance over its socket (pushed on change; no file read, no tick timer). The car
 * signals for the MPG box are subscribed only while the ETA box is shown (no pollMs). The engine unit's fuel figure is
 * asked until 10 answers are in (DME_SAMPLES), then not again this run.
 *
 * Draws the traffic ETA on the instrument cluster (cluster-render, target 'panel') in the box agreed for it:
 * (see BX, BY, BW, BH below). The value comes from traffic_guidance, which publishes /tmp/traffic_guidance_eta.json.
 * The picture is redrawn only when the value changes. Without a destination (or with no data) the box is hidden.
 * Plain text and colour only, no shaders (see apps/redline/README.md). Node 8 syntax, ASCII source.
 */
const mgu = require('./kit/mgu');
const fs = require('fs');
const { ClusterRender } = require('./cluster_render_client.js');
const { Canvas } = require('./kit/canvas');   // plain pixels (ctx.canvas gives a recorder, which has none)
const path = require('path');
const { ReadOnlyDiag } = require('./kit/readonly-diag');   // reads only (the engine unit's fuel figure, for calibration)

const net = require('net');
const ETA_PATH = '/tmp/traffic_guidance_eta.json';   // (0.1.50: not read; the socket carries the value)
const ETA_SOCK = '/dev/shm/traffic_guidance/eta.sock';
const ETA_RETRY_MS = 5000;   // a connection that failed or closed is made again this often
const DME_SAMPLES = 10;      // engine unit answers asked for the fuel calibration, then no more this run
const W = 1600, H = 520;   // the head unit's page size; the page is drawn at this size
const BW = 260, BH = 112;   // the ETA box size; its place (x, y) is the settings boxX / boxY
const AW = 160, AH = 248;   // (was 190 wide: the box keeps its right edge, so its x moves right by the difference)
const AW_WAS = 190;   // the trip average box (on the right, where the stock efficiency gauge was); its place is avgX / avgY
const AVG_UNIT = { VERBRAUCH_IN_MPG_US: 'mpg', VERBRAUCH_IN_MPG_UK: 'mpg UK', VERBRAUCH_IN_L_S_100KM: 'l/100km', VERBRAUCH_IN_KM_S_L: 'km/l' };
const STALE_S = 180;              // no update for this long: show ETA -- instead of the old value
const ETA_MS = 2000;      // the ETA box: redrawn when its values change, checked this often
const LEVEL_C = { free: '#2ecc71', slow: '#f1c40f', heavy: '#e67e22', queue: '#e74c3c' };
// MPG colour: below 16 red, 16 to 20.9 orange, 21 to 25.9 white, 26 to 29.9 sky blue, 30 and more blue
const REGEN_C = '#3498db';   // the regeneration (charging) battery under the live MPG
const MPG_C = { red: '#e74c3c', orange: '#e67e22', white: '#ffffff', sky: '#87ceeb', blue: '#3498db', none: '#9aa0a6' };
function mpgColor(s) {
    const v = parseFloat(s);
    if (isNaN(v)) return MPG_C.none;
    if (v < 16) return MPG_C.red;
    if (v < 21) return MPG_C.orange;
    if (v < 26) return MPG_C.white;
    if (v < 30) return MPG_C.sky;
    return MPG_C.blue;
}

let readErr = '';
let etaLatest = null;   // the last line traffic_guidance pushed ({ active, eta, ... , at }), null when not connected
let etaLinkErr = 'not connected';
function readEta(now) {
    if (!etaLatest) { readErr = etaLinkErr + ' ' + ETA_SOCK; return null; }
    readErr = '';
    return { v: etaLatest, ageS: Math.round(now / 1000 - etaLatest.at) };
}

// local time = UTC + the offset traffic_guidance publishes (the app's own clock is UTC)
let tzOffsetH = -8;
function clock(ms) {
    const d = new Date(ms + tzOffsetH * 3600000);
    const h = d.getUTCHours();
    const mm = ('0' + d.getUTCMinutes()).slice(-2);
    return ('0' + (h % 12 || 12)).slice(-2) + ':' + mm + (h < 12 ? ' am' : ' pm');
}

/**
 * Instant fuel consumption, as live_data does it (apps/live_data/signals.js, Flow): the fuel injection
 * signal is taken as a counter of injected fuel (16 bit, it wraps); its rate in counts a second times k
 * is l/h. k is learned from the engine unit's own fuel figure (OBD 5E, l/h), read with the read-only link:
 * the median of the ratios once they agree (spread <= 1.3), kept in the app's data folder.
 */
class Flow {
    constructor(k) { this.k = k || null; this.last = null; this.acc = 0; this.accT = 0; this.rate = null; this.rateT = 0; this.ratios = []; this.spread = null; }
    feed(raw, t) {
        if (typeof raw !== 'number' || !isFinite(raw)) return;
        if (this.last && t > this.last.t) {
            const d = (raw - this.last.raw + 65536) % 65536, dt = t - this.last.t;
            if (dt > 5000 || d > 40000) { this.acc = 0; this.accT = 0; }
            else {
                this.acc += d; this.accT += dt;
                if (this.accT >= 1000) { this.rate = this.acc / this.accT * 1000; this.rateT = t; this.acc = 0; this.accT = 0; }
            }
        }
        this.last = { raw: raw, t: t };
    }
    /** counts a second now (0 once the signal stopped changing for 3 s: engine off) */
    rateAt(now) {
        if (!this.last) return null;
        if (now - this.last.t > 3000) return 0;
        return this.rate;
    }
    /** the engine unit's l/h at about the same time: true when k changed by more than 2 % */
    learn(lph, now) {
        const r = this.rateAt(now);
        if (!(r > 0) || !(lph > 0.5) || now - (this.rateT || 0) > 1500) return false;
        this.ratios.push(lph / r);
        if (this.ratios.length > 30) this.ratios.shift();
        if (this.ratios.length < 10) return false;
        const s = this.ratios.slice().sort((a, b) => a - b), q1 = s[Math.floor(s.length / 4)], q3 = s[Math.floor(s.length * 3 / 4)];
        this.spread = q3 / q1;
        if (this.spread > 1.3) return false;
        const k = s[Math.floor(s.length / 2)], old = this.k;
        this.k = k;
        return !old || Math.abs(k - old) / old > 0.02;
    }
}
const FUEL_FILE = 'fuel.json';

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        let BX = Number(settings.get('boxX')), BY = Number(settings.get('boxY'));
        const cr = new ClusterRender('cluster_eta');
        let ready = false, ref = null, avgRef = null, shown = false, lastKey = '', lastText = '-';
        let AX = Number(settings.get('avgX')) + (AW_WAS - AW), AY = Number(settings.get('avgY'));
        let last = null;   // { key, eta, delay, worst, ageS, active }
        let lastErr = '';  // the last error in tick or render (shown on the screen)

        cr.on('ready', () => { ready = true; log.info('cluster-render ready'); tick(); });
        cr.on('layer', (r, state, reason) => log.info('layer ' + state + (reason ? ' (' + reason + ')' : '')));
        cr.on('target', (name, state, holder, reason, guideDisabled, disabled) => log.info('target ' + name + ' ' + state + (reason ? ' (' + reason + ')' : '') + ' guideDisabled ' + guideDisabled + ' disabled ' + disabled));
        cr.connect();

        // the trip average (Settings: trip 2 or trip 1): the car's own bordcomputer figure, in tenths of the unit
        const avg = { t1: null, t2: null, unit: null };
        const first = (v) => (Array.isArray(v) ? v[0] : v) || {};
        const subKombi = () => sub(ctx.signals.watch('de.bmw.infotainment.KombiIF', '1', {
            statusBordcomputerAverage: (v) => {
                const e = first(v);
                avg.t1 = e.consumptionAverage1BC1; avg.t2 = e.consumptionAverage2BC2; avg.unit = e.statusUnitOfMeasurementConsumptionBC;
            },
        }, log)).then(() => log.info('trip average subscribed'))
            .catch((e) => log.info('trip average NOT subscribed: ' + (e && e.message ? e.message : e)));
        // the figure shown: '18.9' and its unit, or '--' while the car sends none (65535 is "no value")
        function avgShown() {
            const trip2 = settings.get('trip2') === true;
            const raw = trip2 ? avg.t2 : avg.t1;
            const unit = AVG_UNIT[avg.unit] || '';
            if (typeof raw !== 'number' || raw === 65535) return { trip: trip2 ? 2 : 1, v: '--', u: unit };
            return { trip: trip2 ? 2 : 1, v: (raw / 10).toFixed(1), u: unit };
        }

        // ----- instant consumption: the fuel injection counter (CDS2), the engine state (CDS), the speed (Vehicle2)
        let fuelK = null;
        try { fuelK = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, FUEL_FILE), 'utf8')).k || null; } catch (e) { fuelK = null; }
        const flow = new Flow(fuelK);
        const car = { eng: false, speed: null };
        const link = new ReadOnlyDiag(ctx.signals, log);
        link.init().catch((e) => log.warn('diagnostic link: ' + e));
        const subCds2 = () => sub(ctx.signals.watch('de.bmw.infotainment.vehicle.CDS2', '1', {
            statusInjectionVolume: (v) => { flow.feed(first(v).injectionVolumeFuelEngine, Date.now()); },
        }, log)).then(() => log.info('fuel injection signal subscribed'))
            .catch((e) => log.info('fuel injection signal NOT subscribed: ' + (e && e.message ? e.message : e)));
        const subCds = () => sub(ctx.signals.watch('de.bmw.infotainment.vehicle.CDS', '1', {
            statusEngineStatus: (v) => { const e = first(v).statusEngineRunDrive; car.eng = e === 'MOTOR_LAEUFT' || e === 'MOTOR_STARTET' || e === 2 || e === 1; },
            // 0.1.56: the 12 V battery's charge in %, sent by the car without a request (the edrive app reads it the same way)
            statusBattery2: (v) => { const c = first(v).conditionBatteryChargingCondition; bat12 = typeof c === 'number' && c >= 0 && c <= 100 ? c : null; },
        }, log)).then(() => log.info('engine status subscribed'))
            .catch((e) => log.info('engine status NOT subscribed: ' + (e && e.message ? e.message : e)));
        let regen = false, bat12 = null;   // bat12: the 12 V battery's charge (%), null until the car sends it
        const subRegen = () => sub(ctx.signals.watch('de.bmw.infotainment.drivingexcitement.Efficiencytainment', '1', {
            // 0 or 10 only: 10 while the car recovers energy (the cluster's charging bar)
            statusPowerRelativRecuperation: (v) => { const e = first(v).displayECOActualValuePowerRelativeRecuperation; regen = typeof e === 'number' && e > 0; },
        }, log)).then(() => log.info('regen subscribed'))
            .catch((e) => log.info('regen NOT subscribed: ' + (e && e.message ? e.message : e)));
        const subVehicle2 = () => sub(ctx.signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
            statusCarSpeed2: (v) => { const s = first(v).speedVehicleCentreOfGravity; car.speed = typeof s === 'number' && s !== 65535 ? s * 0.015625 : null; },
        }, log)).then(() => log.info('speed subscribed'))
            .catch((e) => log.info('speed NOT subscribed: ' + (e && e.message ? e.message : e)));
        // the car's signals are held only while the ETA box is shown: subscribed when it is drawn, shut down when hidden
        const CAR_SUBS = [subKombi, subCds2, subCds, subRegen, subVehicle2];
        let carOn = false, carRes = [];
        function sub(p) {
            return p.then((r) => { if (carOn) carRes.push(r); else if (r && r.shutdown) r.shutdown(); return r; });
        }
        function carSubscribe() { if (carOn) return; carOn = true; CAR_SUBS.forEach((f) => f()); }
        function carUnsubscribe() {
            if (!carOn) return;
            carOn = false;
            carRes.splice(0).forEach((r) => { if (r.shutdown) r.shutdown(); });
        }
        // the engine unit's fuel figure (OBD 5E: (A * 256 + B) / 20 l/h), asked once a second while the engine runs and the ETA box is shown
        const dme = { busy: false, lph: null, msg: 'waiting for the engine', wokenT: 0, pids: null, okCount: 0 };
        // the engine unit's fuel figure, as live_data reads it: DID 5656 (DME8FF_R: u16 x 0.00119209 ml/s, the car's own
        // figure), else OBD-II PID 5E (engine fuel rate, (A * 256 + B) / 20 l/h)
        const LPH_PER_RAW_5656 = 0.00119209 * 3.6;
        async function dmeTick() {
            if (dme.busy || !shown || !clusterOn() || !car.eng || flow.k) return;     // as live_data's trip computer: only while the engine runs and k is not learned
            dme.busy = true;
            try {
                // a unit that missed 5 requests in a row is skipped until woken: try it again every 10 s
                if (Date.now() - dme.wokenT > 10000) { dme.wokenT = Date.now(); link.wake(0x12); }
                let lph = null, src = '';
                const d = await link.read(0x12, 0x5656, 1500);
                if (d && d[0] === 0x62 && d[1] === 0x56 && d[2] === 0x56 && d.length >= 5) {
                    lph = ((d[3] << 8) | d[4]) * LPH_PER_RAW_5656; src = 'DID 5656';
                } else {
                    if (dme.pids === null) {
                        // which OBD-II PIDs the engine unit has (bit maps 00, 20, 40), as live_data asks them first
                        const have = [];
                        for (let base = 0x00; base <= 0x40; base += 0x20) {
                            const b = await link.physical(0x12, 0x01, [base], 1500, (x) => (x[0] === 0x41 && x[1] === base) || (x[0] === 0x7F && x[1] === 0x01));
                            if (!b) { dme.msg = 'no answer from the engine unit (PID list)'; return; }
                            if (b[0] !== 0x41 || b.length < 6) break;
                            for (let i = 0; i < 32; i++) if (b[2 + (i >> 3)] & (0x80 >> (i & 7))) have.push(base + 1 + i);
                            if (have.indexOf(base + 0x20) < 0) break;
                        }
                        dme.pids = have;
                        log.info('fuel: engine unit OBD-II PIDs ' + (have.length ? have.map((p) => p.toString(16).toUpperCase()).join(' ') : 'none'));
                    }
                    if (dme.pids.indexOf(0x5E) < 0) { dme.msg = 'no DID 5656 and no OBD PID 5E from the engine unit'; return; }
                    const r = await link.physical(0x12, 0x01, [0x5E], 1500, (b) => (b[0] === 0x41 && b[1] === 0x5E) || (b[0] === 0x7F && b[1] === 0x01));
                    if (r && r[0] === 0x41 && r.length >= 4) { lph = (r[2] * 256 + r[3]) / 20; src = 'OBD 5E'; }
                }
                if (lph !== null) {
                    dme.lph = lph;
                    dme.okCount += 1;
                    if (dme.okCount >= DME_SAMPLES) { clearInterval(dmeTimer); log.info('fuel: ' + DME_SAMPLES + ' engine unit answers taken, not asked again this run'); }
                    dme.msg = 'engine unit answers (' + src + ')';
                    if (!dme.logged) { dme.logged = true; log.info('fuel: engine unit answers (' + src + '), ' + lph.toFixed(2) + ' l/h'); }
                    if (flow.learn(dme.lph, Date.now())) {
                        log.info('fuel: ' + flow.rate.toFixed(1) + ' counts/s at ' + dme.lph.toFixed(2) + ' l/h -> ' + flow.k.toPrecision(4) + ' l/h per count/s (spread ' + flow.spread.toFixed(2) + ')');
                        try { fs.writeFileSync(path.join(ctx.dataDir, FUEL_FILE), JSON.stringify({ at: Date.now(), k: flow.k })); } catch (e) { log.warn('save fuel: ' + e); }
                    }
                } else {
                    dme.msg = 'no answer from the engine unit';
                    if (!dme.loggedNo) { dme.loggedNo = true; log.info('fuel: no answer from the engine unit (DID 5656, OBD 5E)'); }
                }
            } catch (e) { dme.msg = 'error: ' + (e && e.message ? e.message : e); }
            finally { dme.busy = false; }
        }
        const dmeTimer = setInterval(dmeTick, 1000);
        // the instant figure: { mpg } or { idle: true } below 5 km/h, null while not known
        function nowShown() {
            if (!flow.k || car.speed === null) return { v: '--' };
            const r = flow.rateAt(Date.now());
            if (r === null) return { v: '--' };
            if (car.speed < 5) return { v: 'idle' };
            const lph = r * flow.k;
            // no fuel injected (overrun / fuel cut-off while rolling): the consumption is nil, so the mpg is above the cap
            if (!(lph > 0)) return { v: '90.0' };
            // the live figure is shown up to 90 mpg (a low speed would give huge numbers)
            return { v: Math.min(90, 235.215 / (lph / car.speed * 100)).toFixed(1) };
        }

        // 0.1.60: text with a black outline (8 offsets, then the text on top), so it reads on any picture
        function outlineText(cv, s, x, y, size, c, o) {
            const d = Math.max(1, Math.round(size / 16));
            for (const [dx, dy] of [[-d, 0], [d, 0], [0, -d], [0, d], [-d, -d], [d, -d], [-d, d], [d, d]]) cv.text(s, x + dx, y + dy, size, '#000000', o);
            return cv.text(s, x, y, size, c, o);
        }
        function draw(st) {
            // the ETA box (boxX / boxY)
            const cv = new Canvas(BW, BH).clear([0, 0, 0, 0]);   // 0.1.59: no background either
            const big = st.eta === null ? 'ETA: --' : 'ETA: ' + st.eta + ' mins';
            // the colour is the worst traffic level on the route (green, yellow, orange, red): the edge and the value
            const col = st.eta === null ? '#9aa0a6' : (LEVEL_C[st.worst] || '#ffffff');
            cv.fillRect(0, 0, 5, BH, col);
            outlineText(cv, big, 16, 42, 40, col, { font: 'bold' });
            outlineText(cv, st.eta !== null && st.arrive ? 'Arrive at ' + st.arrive : (st.stale ? 'data old' : ''), 16, 88, 32, st.stale ? '#ffb000' : '#ffffff');
            if (!ref) {
                ref = cr.image({ target: 'panel', klass: 'overlay', x: BX, y: BY, w: BW, h: BH, iw: BW, ih: BH });
                if (!ref) { log.warn('image not made'); return; }
            }
            cr.pixels(ref, null, bufOf(cv));
            cr.set(ref, { visible: true });
            shown = true;
            carSubscribe();
            lastText = big;
            drawAvg(true);
        }

        // the MPG box (Trip and Live) on its own rate (Settings: mpgRefresh, 0.5 to 2 s). Drawn only while the ETA box is shown.
        let lastAvgKey = '', mpgTimer = null;
        const mpgMs = () => Math.round((parseFloat(settings.get('mpgRefresh')) || 0.5) * 1000);
        function startMpg() {
            if (mpgTimer) clearInterval(mpgTimer);
            mpgTimer = setInterval(() => drawAvg(), mpgMs());
        }
        function drawAvg(force) {
            if (!shown) return;
            const a = avgShown(), n = nowShown();
            const key = JSON.stringify([a.v, a.u, a.trip, n.v, regen, bat12]);
            if (key === lastAvgKey && !force) return;
            lastAvgKey = key;
            // the trip average (as before), then the live figure underneath
            // 0.1.59: no background (fully transparent); the text and the battery are drawn on the cluster as they are
            const av = new Canvas(AW, AH).clear([0, 0, 0, 0]);
            av.fillRect(0, 0, AW, 3, '#ffb000');
            outlineText(av, a.u.toUpperCase() + ' Trip', 16, 40, 22, '#ffb000');
            outlineText(av, a.v, 16, 92, 52, mpgColor(a.v), { font: 'bold' });
            outlineText(av, a.u.toUpperCase() + ' Live', 16, 140, 22, '#ffb000');
            outlineText(av, n.v, 16, 190, 44, mpgColor(n.v), { font: 'bold' });
            // the battery under the live figure: blue with a bolt while the car charges (regeneration); else white with the 12 V charge in %
            const bc = regen ? REGEN_C : '#ffffff';
            av.strokeRoundRect(14, 208, 54, 30, 6, 5, '#000000');   // 0.1.60: black edge under the icon
            av.fillRect(64, 215, 8, 16, '#000000');
            av.strokeRoundRect(16, 210, 50, 26, 4, 3, bc);
            av.fillRect(66, 217, 4, 12, bc);
            const bars = regen ? 3 : bat12 == null ? 0 : Math.min(3, Math.ceil(bat12 / 33.4));
            for (let i = 0; i < bars; i++) av.fillRect(22 + i * 14, 215, 10, 14, bc);
            if (regen) {
                av.polyline([[84, 212], [79, 224], [85, 224], [80, 236]], 7, '#000000');
                av.polyline([[84, 212], [79, 224], [85, 224], [80, 236]], 3, REGEN_C);   // the charging bolt
            } else {
                // 0.1.58: two spaces after the battery, one space before the %; the box is 160 px wide now (its right edge kept)
                // 0.1.61: the % text is 26 px (was 18), the height of the 26 px battery icon; its baseline (y 232) puts the capitals on the icon's middle
                outlineText(av, '  ' + (bat12 == null ? '--' : String(Math.round(bat12))) + ' %', 68, 232, 26, '#ffffff', { font: 'bold' });
            }
            if (!avgRef) {
                avgRef = cr.image({ target: 'panel', klass: 'overlay', x: AX, y: AY, w: AW, h: AH, iw: AW, ih: AH });
                if (!avgRef) { log.warn('average image not made'); return; }
            }
            cr.pixels(avgRef, null, bufOf(av));
            cr.set(avgRef, { visible: true });
        }

        function bufOf(cv) {
            const raw = cv.d;
            return Buffer.from(raw.buffer, raw.byteOffset, raw.length);
        }

        function hide() {
            if (ref && shown) cr.set(ref, { visible: false });
            if (avgRef && shown) cr.set(avgRef, { visible: false });
            shown = false;
            carUnsubscribe();
            bat12 = null;   // (read again when shown: no old value)
            lastAvgKey = '';
            lastText = 'hidden';
        }


        // the setting 'clusterOn' (Settings): off = the box is hidden and nothing is drawn
        const clusterOn = () => settings.get('clusterOn') !== false;

        function tickInner() {
            if (!ready) return;
            if (!clusterOn()) {
                if (shown) hide();
                lastKey = '';
                return;
            }
            const now = Date.now();
            const r = readEta(now);
            if (!r || !r.v.active) {
                if (lastKey !== 'off') { lastKey = 'off'; hide(); }
                last = { active: false };
                return;
            }
            const v = r.v;
            if (typeof r.v.tzOffsetH === 'number') tzOffsetH = r.v.tzOffsetH;
            const stale = r.ageS > STALE_S;
            const st = {
                eta: stale ? null : v.eta, delay: v.delay, worst: v.worst,
                arrive: stale ? null : clock(now + v.eta * 60000), stale: stale,
            };
            // redraw only when what is shown changes (the arrival time changes once a minute)
            const key = JSON.stringify([st.eta, st.delay, st.worst, st.arrive, st.stale]);
            last = { active: true, eta: st.eta, delay: v.delay, worst: v.worst, ageS: r.ageS, key: key };
            if (key === lastKey) return;
            lastKey = key;
            draw(st);
        }

        function renderInner() {
            const cv = ctx.canvas(W, H).clear('#000000');
            cv.roundRect(48, 60, 1504, 436, 14, '#16161b');
            const rows = [
                ['Cluster renderer', ready ? 'connected' : 'not connected (cluster-render installed?)'],
                ['Data', readErr && !(last && last.active) ? 'cannot read: ' + readErr : (last ? (last.active ? 'from traffic_guidance, ' + last.ageS + ' s old' : 'no destination') : 'no file yet')],
                ['Shown', lastErr ? 'error: ' + lastErr : (!clusterOn() ? 'off (Settings)' : shown ? lastText : 'hidden')],
            ];
            rows.forEach((row, i) => {
                const y = 130 + i * 120;
                cv.text(row[0], 84, y, 22, '#9d9da6');
                cv.text(row[1], 360, y, 24, '#ffffff');
                if (i < rows.length - 1) cv.fillRect(84, y + 50, 1432, 1, '#2b2b33');
            });
            return ui.image('MAIN_GFX', cv);
        }

        // an error in here is shown on the screen (Shown row) and does not end the app
        settings.onChange((key) => {
            if (key === 'clusterOn' || key === 'trip2') {
                lastKey = '';                       // on again: the picture is drawn at the next tick
                if (!clusterOn() && shown) hide();
                tick();
                render();
            }
        });
        function tick() { try { tickInner(); lastErr = ''; } catch (e) { lastErr = 'tick ' + (e && e.message ? e.message : e); log.info(lastErr); } }
        function render() { try { return renderInner(); } catch (e) { lastErr = 'render ' + (e && e.message ? e.message : e); log.info(lastErr); } }

                // the same picture layer moves (cluster-render's set takes x and y), so no layer is left behind
        function moveBox() {
            BX = Number(settings.get('boxX')); BY = Number(settings.get('boxY'));
            AX = Number(settings.get('avgX')) + (AW_WAS - AW); AY = Number(settings.get('avgY'));
            if (ref) cr.set(ref, { x: BX, y: BY });
            if (avgRef) cr.set(avgRef, { x: AX, y: AY });
            lastKey = '';
            tick(); render();
        }
        settings.onChange((key) => { if (key === 'boxX' || key === 'boxY' || key === 'avgX' || key === 'avgY') moveBox(); });
        settings.onChange((key) => { if (key === 'mpgRefresh') startMpg(); });

        ui.onClick('BTN_ACTION', () => { lastKey = ''; tick(); render(); });
        // a tap on the title or a tab of the head unit's screen redraws the page (it went blank before)
        ctx.onTab(() => { render(); });
        ctx.onTap(() => { render(); });
        // the ETA socket: traffic_guidance pushes each change; a closed or failed connection is made again every ETA_RETRY_MS
        function connectEta() {
            let buf = '';
            const c = net.connect(ETA_SOCK);
            c.on('connect', () => { etaLinkErr = 'connected to'; });
            c.on('data', (d) => {
                buf += d.toString();
                let i;
                while ((i = buf.indexOf('\n')) >= 0) {
                    const line = buf.slice(0, i);
                    buf = buf.slice(i + 1);
                    if (!line) continue;
                    try { etaLatest = JSON.parse(line); } catch (e) { etaLatest = null; etaLinkErr = 'bad line from'; }
                    tick();
                }
            });
            c.on('error', (e) => { etaLinkErr = (e && e.code) || 'error'; });
            c.on('close', () => { etaLatest = null; etaLinkErr = 'not connected to'; tick(); setTimeout(connectEta, ETA_RETRY_MS); });
        }
        connectEta();
        startMpg();
        ctx.loop('MAIN', 1, render);
        render();
    },
});
