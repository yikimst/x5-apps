'use strict';
/**
 * Traffic ETA (traffic_guidance) 0.6.44
 *
 * Starts with the car (autostart). With no destination in BMW navigation it stays idle: the Guidance signal is the only
 * one watched, Positioning is off, no route is kept and nothing asks the API.
 *
 * Pages (BTN_PAGE / BTN_PREV):
 *   ROUTE   the route: TomTom's (LIVE: TomTom route) or BMW navigation's own (LIVE: BMW navigation); demo routes when none runs
 *   STATUS  running time, guidance and position, the destination, the route, API calls and results, KML, last error
 *   LOG     the last events (guidance, destination, route requests, failures, KML)
 * BTN_ACTION: on the ROUTE page the demo cycle (Demo, Next demo, Next demo, Live route); ask TomTom now on the other pages.
 * The page tabs sit in the car's header (ROUTE, STATUS, LOG).
 * Redraw: every 1 s with a destination, every 5 s without one, and only while this screen is shown.
 *
 * Text is ASCII only (the car's font has no Korean glyphs). Node 8 syntax only.
 */
const mgu = require('./kit/mgu');
const fs = require('fs');
const https = require('https');
const path = require('path');
const TG = require('./traffic');
const KMLPRETTY = require('./kml-pretty');
const G = require('./kit/gauges');
const INC = require('./incidents');
const GEO = require('./geocode');
const { ScaledCanvas } = require('./kit/canvas');
const { Recorder, play } = require('./kit/record');

const SIG_GUIDANCE = 'de.bmw.infotainment.navigation.guiding.Guidance';
const SIG_POSITION = 'de.bmw.infotainment.navigation.positioning.Positioning';
const DUMM_IFACE = 'de.bmw.infotainment.telematic.dumm.DUMM';
const KML_IFACE = 'de.bmw.infotainment.navigation.mapkmlcontent.MapKMLContent';
const KML_PATH = '/tmp/traffic_guidance_route.kml';
const INST = 'Main_Instance';
const W = 1600, H = 520;
const SYNC_MS = 10000;
const VIA_MAX = 150;  // TomTom Calculate Route: at most 150 intermediate waypoints per request
const PAGES = ['ROUTE', 'STATUS', 'LOG', 'KML', 'EVENTS'];
const PAGE_EVENTS = 4, PAGE_KML = 3;
const KML_ROWS = 17;
// the last KML text sent to the car (the KML page shows it)
let lastKml = '', lastKmlAt = 0, kmlTop = 0, kmlRowsCache = null, kmlRowsFor = '';
const STATE_NAME = { 0: 'INACTIVE', 1: 'CALCULATING', 2: 'ACTIVE' };
const DELAY_NAME = { 1: 'GREEN', 2: 'YELLOW', 3: 'RED' };
// DistanceUnit (CommonTypes): NONE 0, KM 1, MILE_UK 2, MILE_US 3, METER 4, YARD 5, FEET 6
const UNIT_TO_M = { KM: 1000, 1: 1000, MILE_UK: 1609.344, 2: 1609.344, MILE_US: 1609.344, 3: 1609.344,
    METER: 1, 4: 1, YARD: 0.9144, 5: 0.9144, FEET: 0.3048, 6: 0.3048 };

const LEVEL = {
    free: { c: '#2ecc71', name: 'FREE', rank: 0 },
    slow: { c: '#f1c40f', name: 'SLOW', rank: 1 },
    heavy: { c: '#e67e22', name: 'HEAVY', rank: 2 },
    queue: { c: '#e74c3c', name: 'QUEUING', rank: 3 },
    stop: { c: '#8e1b2a', name: 'STATIONARY', rank: 4 },
};

// Demo routes (used while no route runs in BMW navigation): free-flow minutes and sections
const DEMO = [
    { label: 'light traffic', freeMin: 30, segs: [
        { km: 4.2, lv: 'free', min: 0, road: 'Olympic-daero' },
        { km: 3.8, lv: 'free', min: 0, road: 'Teheran-ro' },
        { km: 2.1, lv: 'free', min: 0, road: 'Gangnam-daero' },
    ] },
    { label: 'heavy traffic', freeMin: 30, segs: [
        { km: 4.2, lv: 'free', min: 0, road: 'Olympic-daero' },
        { km: 3.8, lv: 'heavy', min: 6, road: 'Teheran-ro' },
        { km: 2.1, lv: 'slow', min: 3, road: 'Gangnam-daero' },
    ] },
    { label: 'queue', freeMin: 30, segs: [
        { km: 4.2, lv: 'slow', min: 2, road: 'Olympic-daero' },
        { km: 3.8, lv: 'queue', min: 14, road: 'Teheran-ro' },
        { km: 2.1, lv: 'stop', min: 6, road: 'Gangnam-daero' },
    ] },
];

const pad = (n) => (n < 10 ? '0' : '') + n;
// The app's clock is UTC; the time shown is the local time = UTC + the 'utcOffset' setting (hours).
let tzOffsetMs = 0;
const localDate = (ms) => new Date(ms + tzOffsetMs);
const clock = (d) => { const x = localDate(d.getTime()); return pad(x.getUTCHours()) + ':' + pad(x.getUTCMinutes()); };
const hms = (t) => { const d = localDate(t); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()); };
const up = (ms) => { const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + 'h ' : '') + m + 'm ' + x + 's'; };
const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 1000)) + ' s ago' : 'never');
const trim = (s, n) => (String(s).length > n ? String(s).slice(0, n - 3) + '...' : String(s));
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
/** A distance in km shown in the chosen unit: miles (default, US roads) or km. */
const fmtDist = (km, imperial) => (imperial ? (km / 1.609344).toFixed(1) + ' mi' : km.toFixed(1) + ' km');

/** A field of a decoded SOME/IP struct, also inside its parent structs. */
function field(o, name, depth) {
    if (!o || typeof o !== 'object') return undefined;
    if (o[name] !== undefined) return o[name];
    const d = depth || 0;
    if (d >= 4) return undefined;
    const keys = Object.keys(o);
    for (let i = 0; i < keys.length; i++) {
        const v = o[keys[i]];
        if (v && typeof v === 'object') {
            const r = field(v, name, d + 1);
            if (r !== undefined) return r;
        }
    }
    return undefined;
}

/** An enum as a name: the struct may carry the name or the number. */
function enumName(v, names) {
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return names[v] || null;
    return null;
}

/** The numbers the screen shows, from one route. */
function summarise(route) {
    const km = route.segs.reduce((s, g) => s + g.km, 0);
    const delay = route.segs.reduce((s, g) => s + g.min, 0);
    const worst = route.segs.reduce((w, g) => (LEVEL[g.lv].rank > LEVEL[w].rank ? g.lv : w), 'free');
    // a route with etaMin counts down from the time it was received; the others show the fixed free-flow + delay
    const eta = typeof route.etaMin === 'number' ? Math.max(0, Math.round(route.etaMin)) : route.freeMin + delay;
    return { km, delay, worst, eta: eta, congested: route.segs.filter((g) => g.lv !== 'free') };
}

/** Publishes the current ETA for the cluster app (cluster_eta) to ETA_PATH: only when the value changes, or every 60 s. */
const ETA_PATH = '/tmp/traffic_guidance_eta.json';
// the LOG line writer; set in start() once the controller exists (publishEta runs outside start())
let note = () => {};
let etaKey = '', etaWrittenAt = 0, etaPub = 'not yet';   // etaPub: the last write to the cluster's file, for STATUS
function publishEta(ttFn) {
    try {
        const now = Date.now();
        // only the TomTom route's numbers go to the cluster: without them (no TomTom route, or the request
        // failed) the file says inactive, and the cluster hides its box (BMW navigation data is not sent)
        const tt = ttFn(now);   // ttFn is null-safe: TomTom off -> null (set up in start())
        let v = { active: false };
        if (tt) {
            const m = summarise(tt);
            v = { active: true, eta: m.eta, delay: m.delay, worst: m.worst, source: 'tomtom' };
        }
        const key = JSON.stringify(v);
        if (key === etaKey && now - etaWrittenAt < 60000) return;
        etaKey = key; etaWrittenAt = now;
        const out = JSON.stringify(Object.assign({ at: Math.round(now / 1000), tzOffsetH: tzOffsetMs / 3600000 }, v));
        fs.writeFileSync(ETA_PATH + '.tmp', out);
        fs.renameSync(ETA_PATH + '.tmp', ETA_PATH);
        fs.chmodSync(ETA_PATH, 0o644);
        etaPub = 'written, active ' + v.active;
    } catch (e) {
        // the cluster app keeps its last value; the failure is shown on STATUS and in the LOG
        const m = e && e.message ? e.message : String(e);
        if (etaPub.indexOf('FAILED') !== 0) note('ETA file FAILED: ' + m);
        etaPub = 'FAILED: ' + m;
    }
}

/** Latest values from BMW navigation and the car position. */
const live = { state: null, stateAt: 0, dest: null, destAt: 0, pos: null, posAt: 0 };

/** Raw messages: the first few of each signal, then one in 300, so units and shapes show up in the app log. */
const seen = {};
function rawLog(log, key, v) {
    seen[key] = (seen[key] || 0) + 1;
    if (seen[key] <= 3 || seen[key] % 300 === 0) log.info(key + ' #' + seen[key] + ' ' + JSON.stringify(v).slice(0, 700));
}

/** The route BMW navigation runs, as the screen shows it; null when none runs. */
// UInt32 durations: 4294967295 means "no value" on the head unit (it showed up as +71582788 min)
const secs = (x) => (typeof x === 'number' && x >= 0 && x < 4294967295 ? x : null);
function liveRoute() {
    if (live.state !== 'ACTIVE' || !live.dest) return null;
    const travelS = secs(field(live.dest, 'travelTime'));
    if (travelS === null) return null;
    const delayS = secs(field(live.dest, 'delayTime')) || 0;
    const rawDist = num(field(live.dest, 'rawDistance'));
    const unit = field(live.dest, 'unit');
    const factor = unit === undefined ? 1 : (UNIT_TO_M[unit] || 1);
    const km = rawDist === null ? 0.1 : Math.max(0.1, rawDist * factor / 1000);
    const status = enumName(field(live.dest, 'delayStatus'), DELAY_NAME);
    const lv = status === 'RED' ? 'queue' : status === 'YELLOW' ? 'slow' : 'free';
    const delayMin = Math.round(delayS / 60);
    return {
        label: 'BMW navigation', native: true,
        etaMin: Math.max(0, travelS / 60 - (Date.now() - live.destAt) / 60000),
        freeMin: Math.max(1, Math.round(travelS / 60) - delayMin),
        segs: [{ km: km, lv: lv, min: delayMin, road: 'route in BMW navigation' }],
    };
}

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const startedAt = Date.now();
        const keyFile = path.join(ctx.dataDir, 'tomtom.key');
        const keyPresent = () => fs.existsSync(keyFile);
        // where tomtom.key must be: the app's data folder, and what is in it now (checked when the STATUS page draws)
        function keyInfo() {
            const dir = ctx.dataDir;
            let dirExists = false, files = [];
            try { dirExists = fs.statSync(dir).isDirectory(); } catch (e) { dirExists = false; }
            if (dirExists) {
                try { files = fs.readdirSync(dir).slice(0, 12); } catch (e) { files = []; }
            }
            return { file: keyFile, dir: dir, dirExists: dirExists, files: files, present: keyPresent() };
        }
        // demoIdx: -1 = the real route (default); 0..2 = demo routes 1..3. Demo button: real -> 1 -> 2 -> 3 -> real.
        let demoIdx = -1, demoAt = Date.now(), page = 0;
        let lastState = null;

        // proxies are made on first use (the car's services); the key is a file in the app's data folder
        let dummP = null, kmlP = null;
        const callDumm = (method, params, ms) => (dummP ? Promise.resolve(dummP)
            : ctx.signals.proxy(DUMM_IFACE, '1').then((p) => { dummP = p; return p; }))
            .then((p) => ctx.signals.call(p, method, params, ms));
        const callKml = (method, params) => (kmlP ? Promise.resolve(kmlP)
            : ctx.signals.proxy(KML_IFACE, INST).then((p) => { kmlP = p; return p; }))
            .then((p) => ctx.signals.call(p, method, params, 8000));
        const controller = new TG.TrafficController({
            key: () => { try { return fs.readFileSync(keyFile, 'utf8').trim(); } catch (e) { return ''; } },
            callDumm: sendHttp,   // TomTom goes out over the uplink (HTTPS), not DUMM
            callKml: callKml,
            writeKml: (txt) => { lastKml = String(txt); lastKmlAt = Date.now(); fs.writeFileSync(KML_PATH + '.tmp', txt); fs.renameSync(KML_PATH + '.tmp', KML_PATH); fs.chmodSync(KML_PATH, 0o644); },
            kmlPath: KML_PATH,
            sendKml: false,   // OFF: no KML to the car's navigation (the route is still fetched and shown in the app)
            layer: () => Number(settings.get('kmlLayer')) || 100,
            focus: () => String(settings.get('focusMode') || 'REDUCED'),
            now: () => Date.now(),
            log: log,
        });
        note = (m) => controller.note(m);
        controller.note('app started');
        (function logKeyInfo() {
            const k = keyInfo();
            controller.note('key file ' + (k.present ? 'present' : 'MISSING') + ' at ' + k.file +
                ' (folder ' + (k.dirExists ? 'found' : 'not found') + ')');
        })();

        // Positioning is watched only while a route runs (idle: off)
        let posActive = false, posRes = null, posGen = 0;
        // a Positioning subscription that answers after it was switched off (or off and on again) is dropped
        function startPosition() {
            if (posActive) return;
            posActive = true;
            const gen = ++posGen;
            ctx.signals.watch(SIG_POSITION, INST, {
                currentLocation: (v) => {
                    if (!posActive || gen !== posGen) return;
                    rawLog(log, 'currentLocation', v);
                    const lat = num(field(v, 'latitude')), lon = num(field(v, 'longitude'));
                    const valid = field(v, 'coordinatesValid');
                    if (lat !== null && lon !== null && valid !== false) {
                        live.pos = { lat: lat, lon: lon };
                        live.posAt = Date.now();
                        if (liveRoute()) { controller.onGps(lat, lon); maybeRoute(); }
                    }
                },
            }, log).then((r) => {
                if (gen !== posGen || !posActive) { r.shutdown(); return; }
                posRes = r;
                controller.note('position on' + (r.error ? ' (error: ' + r.error + ')' : ''));
            });
        }
        function stopPosition() {
            if (!posActive) return;
            posActive = false;
            posGen++;
            if (posRes) { posRes.shutdown(); posRes = null; }
            live.pos = null;
            controller.note('position off');
        }

        // the route is wanted while BMW navigation guides to a destination and the car's position is known
        // the stopovers BMW navigation still has to pass, in driving order, without the final destination
        function viaPoints(dlat, dlon) {
            const all = Array.isArray(live.allDest) ? live.allDest : [];
            const out = [];
            all.forEach((d, i) => {
                const la = num(field(d, 'latitude')), lo = num(field(d, 'longitude'));
                if (la === null || lo === null) return;
                if (field(d, 'coordinatesValid') === false) return;   // BMW marks the position as not valid
                if (Math.abs(la - dlat) < 1e-5 && Math.abs(lo - dlon) < 1e-5) return;
                const n = num(field(d, 'stopOverNumber'));
                out.push({ lat: la, lon: lo, order: n === null ? i : n, i: i });
            });
            out.sort((a, b) => (a.order - b.order) || (a.i - b.i));
            if (out.length > VIA_MAX) controller.note('too many stopovers (' + out.length + '), only the first ' + VIA_MAX + ' are used');
            return out.slice(0, VIA_MAX).map((p) => ({ lat: p.lat, lon: p.lon }));
        }

        function maybeRoute() {
            if (!tomtomOn() || !liveRoute() || !live.pos || !live.dest) return;
            const dlat = num(field(live.dest, 'latitude')), dlon = num(field(live.dest, 'longitude'));
            if (dlat === null || dlon === null) return;
            if (field(live.dest, 'coordinatesValid') === false) return;   // the destination position is not valid yet
            controller.setTarget(live.pos, { lat: dlat, lon: dlon }, viaPoints(dlat, dlon));
        }

        // the mode follows BMW navigation: guiding -> position on and the route kept; otherwise idle
        function syncMode() {
            if (liveRoute() && tomtomOn()) {
                startPosition();
                controller.tick();
                controller.refreshLabel();
            } else {
                stopPosition();
                if (controller.dest || controller.route) controller.reset();
            }
        }

        // the TomTom route's numbers, when one is on the car's map
        function ttRoute(now) {
            const e = controller.eta();
            if (!e) return null;
            const ratio = e.delayS / Math.max(1, e.travelS);
            return {
                label: 'TomTom route', native: false,
                etaMin: Math.max(0, e.travelS / 60 - Math.max(0, (now - controller.routedAt) / 60000)),
                freeMin: Math.max(1, Math.round((e.travelS - e.delayS) / 60)),
                segs: [{ km: Math.max(0.1, e.lengthM / 1000), lv: ratio < 0.05 ? 'free' : ratio < 0.15 ? 'slow' : 'queue',
                    min: Math.round(e.delayS / 60), road: 'TomTom route' }],
            };
        }

        // the next two turns ahead of the car on the TomTom route (distance along the route, km)
        function nextSteps(tt) {
            if (!tt || !tt.steps || !tt.steps.length || !live.pos) return [];
            const along = INC.aheadM(tt.points || tt.refPoints, live.pos.lat, live.pos.lon);
            return tt.steps.filter((s) => s.at >= along - 30).slice(0, 2)
                .map((s) => ({ km: Math.max(0, s.at - along) / 1000, text: INC.plain(s.text) }));   // the car's font has no umlauts
        }

        const imperial = () => settings.get('distUnit') !== 'km';
        // the TomTom route on the car's map (and the ETA label): off = no TomTom calls, no KML, no position
        const tomtomOn = () => settings.get('tomtomRoute') !== 'off';

        // page tabs in the car's header (G.frame; only the HMI header takes them, so the emulator shows none)
        function tabs(cv, t) {
            if (!cv.chrome) return;
            G.frame(cv, t, PAGES, page, [demoIdx >= 0 ? { text: 'DEMO' } : null]);
        }

        function header(cv, t, title, right, now) {
            tabs(cv, t);
            cv.text(title, 48, 72, 30, t.text, { font: 'bold', spacing: 2 });
            cv.text(right, 1552, 72, 22, t.dim, { align: 'right' });
            cv.fillRect(48, 98, 1504, 2, t.track);
            return now;
        }

        // real mode with no destination: say so, and how to see the demo routes
        async function renderNoRoute(now) {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            tabs(cv, t);
            cv.text('TRAFFIC ETA', 48, 72, 30, t.text, { font: 'bold', spacing: 2 });
            cv.fillRect(48, 98, 1504, 2, t.track);
            cv.text('No destination in BMW navigation', 48, 200, 40, t.text);
            cv.text('Set a destination there and the traffic ETA appears here.', 48, 260, 28, t.dim);
            cv.text('Press "Demo" to look at the demo routes.', 48, 310, 28, t.dim);
            await ui.image('MAIN_GFX', cv);
        }

        async function renderRoute() {
            const t = ctx.theme();
            const now = Date.now();
            const nav = liveRoute();
            const tt = nav ? ttRoute(now) : null;
            const showDemo = demoIdx >= 0;
            const route = showDemo ? DEMO[demoIdx] : (tt || nav);
            if (!route) return renderNoRoute(now);
            const m = summarise(route);
            const dataAt = showDemo ? demoAt : tt ? controller.routedAt : Math.max(live.destAt, live.stateAt);
            // STALE: the data is older than the setting AND, for the TomTom route, the last request failed.
            // (A route that is only older than the setting, with the refresh still working, is not stale.)
            const overdue = Math.round((now - dataAt) / 1000) > Number(settings.get('staleMin') || 3) * 60;
            const stale = overdue && (tt ? controller.stats.lastOk === false : true);
            const ageS = Math.round((now - dataAt) / 1000);
            const cv = ctx.canvas(W, H).clear(t.bg);
            tabs(cv, t);

            cv.text('TRAFFIC ETA', 48, 72, 30, t.text, { font: 'bold', spacing: 2 });
            if (showDemo) {
                cv.text('DEMO ' + (demoIdx + 1) + '/' + DEMO.length + ': ' + route.label, 420, 72, 22, t.dim);
            } else {
                cv.text(tt ? 'LIVE: TomTom route' : 'LIVE: BMW navigation', 420, 72, 22, LEVEL.free.c);
            }
            cv.text(stale ? 'STALE: last data ' + ageS + ' s old' : 'updated ' + ageS + ' s ago',
                1552, 52, 22, stale ? LEVEL.heavy.c : t.dim, { align: 'right' });
            cv.fillRect(48, 98, 1504, 2, t.track);

            const arrive = new Date(now + m.eta * 60000);
            cv.text('ARRIVAL', 48, 130, 22, t.dim, { spacing: 2 });
            cv.text(clock(arrive), 48, 290, 150, t.text, { font: 'bold' });
            cv.text('in ' + m.eta + ' min', 48, 350, 40, t.text);
            cv.text('Route ' + fmtDist(m.km, imperial()), 48, 402, 26, t.dim);
            cv.text('Free flow ' + route.freeMin + ' min', 48, 440, 26, t.dim);
            if (tt && !showDemo) {
                if (!live.pos) cv.text('Next turn: waiting for position', 48, 484, 22, t.dim);
                nextSteps(tt).forEach((s, i) => cv.text((i === 0 ? 'Next: ' : 'Then: ') + fmtDist(s.km, imperial()) + '  ' +
                    trim(s.text, 60), 48, 484 + i * 26, 22, i === 0 ? t.text : t.dim));
            }

            const delayColor = m.delay === 0 ? LEVEL.free.c : m.delay < 8 ? LEVEL.slow.c : m.delay < 15 ? LEVEL.heavy.c : LEVEL.queue.c;
            cv.text('DELAY', 600, 130, 22, t.dim, { spacing: 2 });
            cv.text((m.delay > 0 ? '+' : '') + m.delay + ' min', 600, 260, 110, delayColor, { font: 'bold' });
            cv.text(LEVEL[m.worst].name, 600, 330, 34, LEVEL[m.worst].c, { font: 'bold', spacing: 1 });
            cv.text(m.congested.length + ' section(s) with traffic', 600, 380, 26, t.dim);

            cv.text('ROUTE', 1060, 130, 22, t.dim, { spacing: 2 });
            let sx = 1060;
            route.segs.forEach((g) => {
                const w = Math.max(4, Math.round(492 * g.km / m.km) - 4);
                cv.fillRect(sx, 150, w, 30, LEVEL[g.lv].c);
                sx += w + 4;
            });
            if (!m.congested.length) {
                cv.text('No congestion on this route', 1060, 236, 26, t.dim);
            } else {
                m.congested.slice(0, 4).forEach((g, i) => {
                    const y = 236 + i * 44;
                    const name = LEVEL[g.lv].name;
                    cv.text(name, 1060, y, 24, LEVEL[g.lv].c, { font: 'bold' });
                    const px = 1060 + cv.textWidth(name, 24, { font: 'bold' }) + 16;
                    cv.text(g.road + '  ' + fmtDist(g.km, imperial()) + '  +' + g.min + ' min', px, y, 24, t.text);
                });
            }

            if (nav) {
                const pos = live.pos ? 'position ' + live.pos.lat.toFixed(5) + ', ' + live.pos.lon.toFixed(5) : 'position not received yet';
                const bmwEta = clock(new Date(now + summarise(nav).eta * 60000));
                cv.text((tt ? 'TomTom route. ' : 'BMW route only (no TomTom key or answer yet). ') + 'BMW ETA ' + bmwEta + '. ' + pos, 48, 500, 20, t.dim);
            } else {
                cv.text('No route running in BMW navigation: showing demo routes', 48, 500, 20, t.dim);
            }
            await ui.image('MAIN_GFX', cv);
        }

        async function renderStatus() {
            const t = ctx.theme();
            const now = Date.now();
            const cv = ctx.canvas(W, H).clear(t.bg);
            const st = controller.stats, r = controller.route;
            header(cv, t, 'STATUS', 'page 2 of 3', now);
            const left = [
                ['App', 'running, up ' + up(now - startedAt)],
                ['Guidance', (live.state || 'unknown') + (liveRoute() ? ', route running' : '')],
                ['Position', posActive ? (live.pos ? 'on, fix ' + ago(live.posAt, now) : 'on, no fix yet') : 'off (idle)'],
                ['Destination', controller.dest ? controller.dest.lat.toFixed(4) + ', ' + controller.dest.lon.toFixed(4) : 'none'],
                ['Key file', keyPresent() ? 'present' : 'MISSING (tomtom.key)'],
                ['ETA file (cluster)', etaPub],
                ['Route', r ? fmtDist(r.lengthM / 1000, imperial()) + ', ' + Math.round(r.travelS / 60) + ' min, delay ' + Math.round(r.delayS / 60) + ' min' : 'none'],
                ['Next refresh', r ? 'in ' + Math.max(0, Math.round((TG.REFRESH_MS - (now - controller.routedAt)) / 1000)) + ' s' : '-'],
                ['Clock', (carOffsetMs !== null ? 'car' : 'setting') + ' (UTC' + (tzOffsetMs >= 0 ? '+' : '') + tzOffsetMs / 3600000 + ')'],
            ];
            const right = [
                ['API calls', st.calls + ' total, ' + st.tripCalls + ' this trip'],
                ['Results', 'ok ' + st.ok + ', failed ' + st.fail],
                ['Last call', st.lastCallAt ? hms(st.lastCallAt) + ' (' + ago(st.lastCallAt, now) + ')' : 'never'],
                ['Last result', st.lastOk === null ? '-' : st.lastOk ? 'ok, HTTP 200' : 'FAILED' + (st.lastHttp ? ', HTTP ' + st.lastHttp : '')],
                ['Last error', st.lastError ? trim(st.lastError, 36) : 'none'],
                ['Reason', st.lastWhy || '-'],
                ['KML', 'shared ' + st.kmlOk + ', failed ' + st.kmlFail],
                ['Trip started', controller.tripStart ? hms(controller.tripStart) : '-'],
            ];
            left.forEach((row, i) => {
                const y = 132 + i * 40;
                cv.text(row[0], 48, y, 22, t.dim);
                cv.text(trim(row[1], 40), 300, y, 24, t.text);
            });
            right.forEach((row, i) => {
                const y = 132 + i * 40;
                cv.text(row[0], 820, y, 22, t.dim);
                cv.text(trim(row[1], 36), 1060, y, 24, t.text);
            });
            const k = keyInfo();
            const where = 'Key file goes here: ' + trim(k.file, 110) + '  (folder ' + (k.dirExists ? 'found' : 'NOT found') + ')';
            cv.text(where, 48, 490, 20, k.dirExists ? t.dim : '#e74c3c');
            await ui.image('MAIN_GFX', cv);
        }

        async function renderLog() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            header(cv, t, 'LOG', 'page 3 of 3', Date.now());
            const ev = controller.events.slice(-14).reverse();
            if (!ev.length) cv.text('no events yet', 48, 132, 24, t.dim);
            ev.forEach((e, i) => {
                const y = 124 + i * 27;
                cv.text(hms(e.t), 48, y, 20, t.dim);
                cv.text(trim(e.s, 120), 170, y, 20, t.text);
            });
            await ui.image('MAIN_GFX', cv);
        }

        // KML page: the last KML sent, indented, with BTN_ACTION scrolling it
        function kmlRows() {
            if (!lastKml) return [];
            if (kmlRowsFor !== lastKml) {
                kmlRowsCache = KMLPRETTY.wrapRows(KMLPRETTY.prettyXml(lastKml), 118);
                kmlRowsFor = lastKml;
            }
            return kmlRowsCache;
        }
        function kmlScroll() {
            const rows = kmlRows();
            kmlTop = kmlTop + KML_ROWS < rows.length ? kmlTop + KML_ROWS : 0;
        }
        async function renderKml() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            const rows = kmlRows();
            const right = rows.length ? hms(lastKmlAt) + '  ' + lastKml.length + ' bytes  ' + rows.length + ' lines' : 'none sent yet';
            header(cv, t, 'KML', right, Date.now());
            if (!rows.length) cv.text('No KML sent yet. Refresh the route to send one.', 48, 132, 24, t.dim);
            rows.slice(kmlTop, kmlTop + KML_ROWS).forEach((r, i) => {
                cv.text(r, 48, 124 + i * 22, 18, t.text);
            });
            await ui.image('MAIN_GFX', cv);
        }

        let lastDrawAt = 0;
        // a destination is set: BMW navigation guides to one (or is calculating), or a route is wanted
        function hasDest() {
            return !!controller.dest || (!!live.dest && (live.state === 'ACTIVE' || live.state === 'CALCULATING'));
        }
        function render() {
            lastDrawAt = Date.now();
            if (page === 1) return renderStatus();
            if (page === 2) return renderLog();
            if (page === PAGE_KML) return renderKml();
            if (page === PAGE_EVENTS) return renderEvents();
            return renderRoute();
        }
        function setActionLabel() {
            const label = page === PAGE_KML || page === PAGE_EVENTS ? 'Scroll down' : page !== 0 ? 'Refresh route' : demoIdx < 0 ? 'Demo' : demoIdx < DEMO.length - 1 ? 'Next demo' : 'Live route';
            ui.text('BTN_ACTION', label);
        }

        ui.onClick('BTN_PAGE', () => { page = (page + 1) % PAGES.length; setActionLabel(); return render(); });
        ui.onClick('BTN_PREV', () => { page = (page + PAGES.length - 1) % PAGES.length; setActionLabel(); return render(); });
        ui.onClick('BTN_ACTION', () => {
            if (page === PAGE_EVENTS) { eventsScrollBy(EVENT_ROW_H * 2, true); return render(); }
            if (page === PAGE_KML) { kmlScroll(); return render(); }
            if (page === 0) {
                demoIdx = demoIdx + 1 < DEMO.length ? demoIdx + 1 : -1;
                demoAt = Date.now();
                setActionLabel();
                return render();
            }
            if (tomtomOn()) controller.forceRefresh();
            return render();
        });
        // Home-screen widget (384 x 256 picture, the HMI shows it at 2x): the route's ETA and each stop's time and
        // traffic. The route with stops is the TomTom one (controller.route.legs); the BMW route gives the total only.
        const WIDGET_W = 384, WIDGET_H = 256, WIDGET_SCALE = 2;
        const wRec = new Recorder(WIDGET_W, WIDGET_H, { textScale: WIDGET_SCALE });
        const wCanvas = new ScaledCanvas(WIDGET_W, WIDGET_H, WIDGET_SCALE);
        const legColor = (delayS, travelS) => {
            const f = travelS > 0 ? delayS / travelS : 0;
            return f < 0.1 ? LEVEL.free.c : f < 0.25 ? LEVEL.slow.c : f < 0.5 ? LEVEL.heavy.c : LEVEL.queue.c;
        };
        // traffic incidents on the route (TomTom Traffic Incident Details), fetched for the route and every 5 min
        let incList = [], incAt = 0, incRoute = null, incBusy = false, incState = 'no route yet';
        function fetchIncidents() {
            const r = controller.route;
            if (!r || !r.refPoints || incBusy) return;
            const box = INC.routeBox(r.refPoints);
            if (!box) { incState = 'route too long for one request'; incList = []; return; }
            let key = '';
            try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch (e) { /* no key */ }
            if (!key) { incState = 'no TomTom key'; return; }
            incBusy = true;
            incAt = Date.now();
            httpsGet(INC.incidentUrl(key, box), 15000).then((res) => {
                if (res.status !== 200) throw new Error('http ' + res.status);
                incList = INC.onRoute(INC.parseIncidents(JSON.parse(res.body)), r.refPoints, 60);
                incState = 'ok, ' + incList.length + ' on the route';
            }).catch((e) => {
                incState = 'failed: ' + (e && e.message ? e.message : e);
            }).then(() => { incBusy = false; });
        }
        setInterval(() => {
            const r = controller.route;
            if (!r) return;
            if (r !== incRoute || Date.now() - incAt > 300000) { incRoute = r; fetchIncidents(); }
        }, 10000);
        const SEVERITY_C = { 3: LEVEL.queue.c, 2: LEVEL.heavy.c, 1: LEVEL.slow.c };
        // the incidents ahead of the car, in order along the route (the widget shows the first three)
        function aheadIncidents() {
            const tt = controller.route;
            const carAlong = tt && tt.refPoints && live.pos ? INC.aheadM(tt.refPoints, live.pos.lat, live.pos.lon) : 0;
            // the stops first (they come in driving order), then the incidents ahead
            return { tt: tt, carAlong: carAlong, list: stopRows(Date.now()).concat(incList.filter((x) => x.alongM >= carAlong - 50)) };
        }
        // the stopovers of the TomTom route: one row each, the time to it (the leg before it, less the time since the route
        // was asked) and the traffic delay up to it. The last leg ends at the destination, so it is not a stop.
        function stopRows(now) {
            const r = controller.route;
            if (!r || !Array.isArray(r.legs) || r.legs.length < 2) return [];
            const elapsed = Math.max(0, (now - controller.routedAt) / 1000);
            const out = [];
            let travel = 0, delay = 0;
            for (let k = 0; k < r.legs.length - 1; k++) {
                travel += r.legs[k].travelS || 0;
                delay += r.legs[k].delayS || 0;
                const etaS = Math.max(0, travel - elapsed);
                const pts = r.legs[k].points || [];
                const end = pts[pts.length - 1];
                if (!end) continue;
                out.push({ kind: 'stop', n: k + 1, etaS: etaS, delayS: delay, at: new Date(now + etaS * 1000), lat: end[0], lon: end[1] });
            }
            return out;
        }
        const EVENT_ROW_H = 84, EVENT_TOP = 130, EVENT_BOTTOM = 500;
        let eventsY = 0, eventsDrag = null;
        function eventsMax(n) { return Math.max(0, n * EVENT_ROW_H - (EVENT_BOTTOM - EVENT_TOP)); }
        function eventsScrollBy(px, wrap) {
            const n = aheadIncidents().list.length, max = eventsMax(n);
            eventsY = eventsY + px > max ? (wrap ? 0 : max) : Math.max(0, eventsY + px);
        }
        async function renderEvents() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            const a = aheadIncidents();
            header(cv, t, 'EVENTS', a.list.length + ' on the route', Date.now());
            if (a.list.length === 0) {
                cv.text(a.tt ? 'No incidents on the route' : 'Incidents need the TomTom route', 48, 150, 26, t.dim);
            }
            cv.clip(0, EVENT_TOP - 20, W, EVENT_BOTTOM - EVENT_TOP + 20);
            a.list.forEach((x, i) => {
                const y = EVENT_TOP + i * EVENT_ROW_H - eventsY;
                if (y < EVENT_TOP - EVENT_ROW_H || y > EVENT_BOTTOM) return;
                if (x.kind === 'stop') {
                    // the address when there is one ('주소 ...'), else the stop number ('STOP n')
                    const addr = stopAddress(x);
                    cv.text(addr ? '주소 ' + trim(addr, 56) : 'STOP ' + x.n, 48, y + 24, 30, t.text, { font: 'bold' });
                    cv.text(clock(x.at), 1552, y + 24, 30, t.text, { align: 'right' });
                    const late = x.delayS > 0 ? '   +' + Math.round(x.delayS / 60) + ' min traffic' : '';
                    cv.text(Math.round(x.etaS / 60) + ' min' + late, 48, y + 56, 22, t.dim);
                    return;
                }
                const dist = fmtDist(Math.max(0, x.alongM - a.carAlong) / 1000, imperial());
                cv.text(x.category, 48, y + 24, 30, SEVERITY_C[x.severity] || t.text, { font: 'bold' });
                cv.text(dist, 1552, y + 24, 30, t.text, { align: 'right' });
                const detail = (x.delayS > 0 ? '+' + Math.round(x.delayS / 60) + ' min' : '') + (x.text ? (x.delayS > 0 ? '   ' : '') + x.text : '');
                if (detail) cv.text(trim(detail, 90), 48, y + 56, 22, t.dim);
            });
            cv.noclip();
            cv.text('Incidents: ' + incState, 48, 512, 18, t.dim);
            await ui.image('MAIN_GFX', cv);
        }
        // the stop addresses: TomTom reverse geocoding, one request at a time, each place once (kept by place; a failed one
        // is asked again after 5 min). The row shows 'looking up' until the answer comes.
        const ADDR = new Map();   // cacheKey -> { text } or { pending: true } or { failed: t }
        let addrBusy = false;
        function stopAddress(x) {
            const e = ADDR.get(GEO.cacheKey(x.lat, x.lon));
            return e && e.text ? e.text : null;
        }
        function lookupAddresses() {
            if (addrBusy) return;
            const r = controller.route;
            if (!r) return;
            const todo = stopRows(Date.now()).filter((x) => {
                const e = ADDR.get(GEO.cacheKey(x.lat, x.lon));
                return !e || (e.failed && Date.now() - e.failed > 300000);
            })[0];
            if (!todo) return;
            let key = '';
            try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch (e) { /* no key */ }
            if (!key) return;
            const ck = GEO.cacheKey(todo.lat, todo.lon);
            if (ADDR.size > 300) ADDR.clear();
            ADDR.set(ck, { pending: true });
            addrBusy = true;
            httpsGet(GEO.reverseUrl(key, todo.lat, todo.lon), 15000).then((res) => {
                if (res.status !== 200) throw new Error('http ' + res.status);
                const text = GEO.parseAddress(res.body);
                ADDR.set(ck, text ? { text: text } : { failed: Date.now() });
            }).catch((e) => {
                ADDR.set(ck, { failed: Date.now() });
                controller.note('stop address failed: ' + (e && e.message ? e.message : e));
            }).then(() => { addrBusy = false; });
        }
        setInterval(lookupAddresses, 5000);

        // touch: a drag on the EVENTS page scrolls the list (the kit gives the whole gesture when true is returned)
        if (ctx.onTouch) ctx.onTouch((phase, x, y) => {
            if (page !== PAGE_EVENTS) return false;
            if (phase === 1) { eventsDrag = { y: y, start: eventsY }; return true; }
            if (phase === 2 && eventsDrag) {
                const max = eventsMax(aheadIncidents().list.length);
                eventsY = Math.max(0, Math.min(max, eventsDrag.start + (eventsDrag.y - y)));
                render();
                return true;
            }
            if (phase === 3) eventsDrag = null;
            return true;
        });
        function drawWidget(now) {
            const rec = wRec.reset(), t = ctx.theme();
            rec.clear([0, 0, 0, 0]);
            const route = liveRoute() || controller.route;
            const tt = controller.route;
            if (!route || (!tt && !route.segs)) {
                rec.text('TRAFFIC', 36, 36, 20, t.dim, { font: 'bold' });
                rec.text('No route', 36, 120, 30, t.dim);
                rec.text('Set a destination in the car', 36, 152, 20, t.dim);
                play(rec.words(), wCanvas.clear([0, 0, 0, 0]));
                return wCanvas.canvas;
            }
            const m = route.segs ? summarise(route) : null;
            if (m) rec.text('ETA ' + m.eta + ' min, arrive ' + clock(new Date(now + m.eta * 60000)), 36, 66, 18, t.text, { font: 'bold' });
            // the car's place on the route: the incidents are listed from there on
            const carAlong = tt && tt.refPoints && live.pos ? INC.aheadM(tt.refPoints, live.pos.lat, live.pos.lon) : 0;
            const ahead = incList.filter((x) => x.alongM >= carAlong - 50).slice(0, 3);
            // the next turn (the first of nextSteps), one line under the ETA
            const nx = nextSteps(tt)[0];
            if (nx) rec.text('Next ' + fmtDist(nx.km, imperial()) + '  ' + trim(nx.text, 30), 36, 86, 14, t.text);
            if (ahead.length === 0) {
                rec.text(tt ? 'No incidents on the route' : 'Incidents need the TomTom route', 36, 118, 16, t.dim);
            }
            ahead.forEach((x, i) => {
                const y = 112 + i * 38;
                const dist = fmtDist(Math.max(0, x.alongM - carAlong) / 1000, imperial());
                rec.text(x.category, 36, y, 16, SEVERITY_C[x.severity] || t.text, { font: 'bold' });
                rec.text(dist, 348, y, 16, t.text, { align: 'right' });
                const detail = (x.delayS > 0 ? '+' + Math.round(x.delayS / 60) + ' min' : '') + (x.text ? (x.delayS > 0 ? '  ' : '') + x.text : '');
                if (detail) rec.text(trim(detail, 40), 36, y + 15, 12, t.dim);
            });
            play(rec.words(), wCanvas.clear([0, 0, 0, 0]));
            return wCanvas.canvas;
        }
        let wLast = 0;
        if (ctx.widget) {
            ctx.widget.loop(() => 2, (inst) => {
                if (!inst.visible && Date.now() - wLast < 3000) return null;   // out of sight: now and then only
                wLast = Date.now();
                if (!inst.big) return null;
                return drawWidget(Date.now());
            });
            // a tap on the widget opens the app on its route page
            ctx.widget.onTap(() => { page = PAGE_EVENTS; eventsY = 0; setActionLabel(); render(); });
        }
        ctx.onTab((i) => { page = i; setActionLabel(); render(); });
        setActionLabel();
        // Clock: the car's own local time (Harman AutoTime 'current') gives the offset, DST included; until it has been
        // read, the 'utcOffset' setting is used.
        let settingOffsetMs = -8 * 3600000, carOffsetMs = null;
        const applyTz = () => {
            const h = Number(settings.get('utcOffset'));
            settingOffsetMs = (isFinite(h) ? h : -8) * 3600000;
            tzOffsetMs = carOffsetMs !== null ? carOffsetMs : settingOffsetMs;
        };
        function setCarClock(v) {
            try {
                const t = v && v.time, d = v && v.date;
                if (!t || !d || !(d.year >= 2024)) return;
                // the car's wall clock read as if it were UTC, minus the real UTC now = the local offset (to 15 min)
                const wall = Date.UTC(d.year, d.month - 1, d.day, t.hour, t.minute, t.second);
                const off = Math.round((wall - Date.now()) / 900000) * 900000;
                if (Math.abs(off) > 14 * 3600000) return;
                if (carOffsetMs !== off) { carOffsetMs = off; applyTz(); log.info('clock from the car: UTC' + (off >= 0 ? '+' : '') + off / 3600000); }
            } catch (e) { /* keep the last value */ }
        }
        applyTz();
        ctx.signals.watch('com.harman.infotainment.systeminfrastructure.autotime.autotime.AutoTime', 'Inst1', {
            current: (v) => setCarClock(v),
        }, log, { pollMs: 60000 }).then((s2) => log.info('car clock ' + (s2 && s2.error ? 'error: ' + s2.error : 'subscribed')));
        // a test's result goes to the app's log (QR log) and to the LOG page, so it can be read on the car
        const both = (m) => { log.info(m); controller.note(m); };
        // The head unit's resolver does not reach the internet; an allowed app resolves names through the DNS servers
        // of its uplink lease (native/mgu-uplink README). The lease is the app's uplink.json, or the shared one.
        function uplinkLease() {
            for (const f of [path.join(ctx.dataDir, 'uplink.json'), '/run/mgu-uplink/lease.json']) {
                try {
                    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
                    if (j && Array.isArray(j.dns) && j.dns.length) return { file: f, lease: j };
                } catch (e) { /* not there */ }
            }
            return null;
        }
        // One GET over the uplink: DNS through the lease's servers, then Node's https to the address. Resolves with
        // { status, body }; rejects with a message that never holds the request's key (no URL in it).
        function httpsGet(url, ms) {
            return new Promise((resolve, reject) => {
                const found = uplinkLease();
                if (!found) { reject(new Error('no uplink lease (offline, or the app is not allowed)')); return; }
                const resolver = new (require('dns').Resolver)();
                resolver.setServers(found.lease.dns);
                const lookup = (host, opts, cb) => resolver.resolve4(host, (err, addrs) => (err ? cb(err) : cb(null, addrs[0], 4)));
                const fail = (e) => reject(new Error(e && e.message ? e.message : String(e)));
                let req;
                try {
                    // (the head unit's Node has no https.get(url, options, cb): the options go in one object, with the url split)
                    const u = require('url').parse(url);
                    req = https.get({ protocol: 'https:', hostname: u.hostname, port: 443, path: u.path, lookup: lookup }, (res) => {
                        const chunks = [];
                        let n = 0;
                        res.on('data', (c) => { n += c.length; if (n <= 2000000) chunks.push(c); });
                        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
                        res.on('error', fail);
                    });
                } catch (e) { fail(e); return; }
                req.setTimeout(ms || 15000, () => { req.abort(); reject(new Error('timeout')); });
                req.on('error', fail);
            });
        }
        // The controller's request function (the same shape as DUMM's sendHTTPRequest reply, so tomtom.js is unchanged)
        function sendHttp(method, params, ms) {
            return httpsGet(params.requestParameter.url, ms).then((r) => ({
                responseParameter: { httpResponseCode: r.status, errorCode: 0 }, responseBody: r.body }));
        }
        // Direct HTTPS test from the app (LOG shows the result)
        function httpsCheck() {
            const url = 'https://example.com/';
            const found = uplinkLease();
            if (!found) { both('HTTPS test: no uplink lease (offline, or the app is not allowed): no request'); return; }
            both('HTTPS test: lease ' + found.file + ', ip ' + found.lease.ip + ', dns ' + found.lease.dns.join(','));
            both('HTTPS test: GET ' + url);
            httpsGet(url, 20000).then(
                (r) => both('HTTPS test result: http ' + r.status + ', body ' + r.body.length + ' bytes'),
                (e) => both('HTTPS test failed: ' + e.message));
        }

        settings.onChange((key) => {
            if (key === 'utcOffset') applyTz();
            if (key === 'httpsTest' && settings.get('httpsTest')) {
                settings.set('httpsTest', false);
                httpsCheck();
            }
            if (key === 'tomtomRoute') syncMode();
            if (key === 'focusMode') { note('map focus mode ' + settings.get('focusMode') + ': applied at the next route share'); controller.redraw(); }
            if (key === 'kmlLayer') { note('KML render layer ' + settings.get('kmlLayer') + ': applied at the next route share'); controller.redraw(); }
            render();
        });

        ctx.signals.watch(SIG_GUIDANCE, INST, {
            guidanceState: (v) => {
                rawLog(log, 'guidanceState', v);
                const s = enumName(v, STATE_NAME);
                live.state = s;
                live.stateAt = Date.now();
                if (s !== lastState) { lastState = s; controller.note('guidance ' + (s || 'unknown')); }
                syncMode();
            },
            allDestinationsInfo: (v) => {
                rawLog(log, 'allDestinationsInfo', v);
                live.allDest = v;
                maybeRoute();
            },
            finalDestinationInfo: (v) => {
                rawLog(log, 'finalDestinationInfo', v);
                live.dest = v;
                live.destAt = Date.now();
                maybeRoute();
            },
        }, log).then((s) => controller.note('guidance signal ' + (s.error ? 'error ' + s.error : 'subscribed')));

        setInterval(syncMode, SYNC_MS);
        setInterval(() => publishEta(now => (tomtomOn() ? ttRoute(now) : null)), 2000);   // (ttRoute, tomtomOn are defined in start())
        syncMode();
        // 4 ticks a second; a frame is drawn only when due: 1 s with a destination, 5 s without one
        ctx.loop('MAIN', 4, async () => {
            if (Date.now() - lastDrawAt < (hasDest() ? 1000 : 5000)) return;
            await render();
        });
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
