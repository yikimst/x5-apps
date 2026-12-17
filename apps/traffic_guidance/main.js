'use strict';
/**
 * Traffic ETA (traffic_guidance) 0.6.106
 * 0.6.106 (kit runtime: the picture starts at the renderer's app area, below the HU title, on iDrive 7 too, as mgu-store)
 * 0.6.105 (kit runtime: a screen with "hide_title" has no app name in its header; the MAIN screen sets it)
 * 0.6.104 (kit runtime, embed only: the whole app area is claimed so the renderer routes touch to the app, as mgu-store)
 * 0.6.103 (kit runtime, embed only: the HU title strip shows above the picture; the app draws no "Traffic ETA" header there)
 *
 * 0.6.102 (kit runtime: the embed host's proxies take the HMI focus and presses; FrontCCU moves the focus without the HMI controller gate)
 * 0.6.101 (kit runtime: the embed host is the drawn state while the renderer offers embed; see the README)
 * 0.6.100 (the MAIN canvas names its embed host state "embed_host": the build adds it, the runtime does not open it yet)
 * 0.6.99: the MAIN screen has no title (the HU's own, not 'Traffic ETA') and no SETTINGS button: Settings is the menu's last row.
 * 0.6.98: the kit's embed plumbing (kit/runtime renderd.js, display.js, kit/tools build.py) and kit/store-gpu are committed with it; no app change.
 * 0.6.97: Settings is the last row of the menu (opens the SETTINGS screen); the header tabs are gone.
 * 0.6.96: the page menu starts at the canvas's left edge (x 0, w 150), right of the HMI's home/back column; content from x 170.
 * 0.6.95: the MAIN screen asks for mgu-render's embed placement ("embed": true in app.json; iDrive 7 only). Needs the renderer
 * to offer it (X_READY); otherwise the kit's layer placement, as before.
 * 0.6.94: the preview (kit/tools/preview.js) checked the menu and the Summary and Status pages; no code change.
 * 0.6.93: the page tabs are a menu column on the left of the app area (under the HU title and alerts, which the car draws);
 * the pages start right of it (mapX). The header is no longer used for the tabs.
 *
 * 0.6.88: the car clock (AutoTime current) is a change subscription, not read every 60 s (pollMs removed).
 * 0.6.87: the ETA is also pushed to the cluster app (cluster_eta) over the socket /dev/shm/traffic_guidance/eta.sock: each
 * value written is sent as one JSON line, and a client that connects gets the last one at once. The file stays for STATUS.
 * 0.6.86: the next turn (Guidance nextIntersection: the intersection's text and the car's distance) is watched and shown
 * at the top of the ROUTE page. askTurns (the turn list) runs when the intersection changes or the distance to it jumps
 * up by TURN_JUMP_M, not on a timer.
 * 0.6.85: no timer runs while no TomTom route is live. The timers that ask or write while one is (the ETA file, the stop
 * addresses, the incidents, the route's refresh and arrival calls) start when the route goes live and stop when it ends
 * (routeTimers). syncMode runs on the events that can change the route: the Guidance state, the destination
 * (finalDestinationInfo) and the TomTom setting (tomtomRoute).
 *
 * Starts with the car (autostart). With no destination in BMW navigation it stays idle: the Guidance signal is the only
 * one watched, Positioning is off, no route is kept and nothing asks the API.
 *
 * Pages (BTN_PAGE / BTN_PREV):
 *   ROUTE   the route: TomTom's (LIVE: TomTom route) or BMW navigation's own (LIVE: BMW navigation)
 *   STATUS  running time, guidance and position, the destination, the route, API calls and results, KML, last error
 *   EVENTS  the route's traffic events, scrollable
 *   LOG     the last events (guidance, destination, route requests, failures, KML)
 * BTN_ACTION: on the EVENTS page scroll; on the other pages ask TomTom now.
 * The page tabs sit in the car's header (ROUTE, STATUS, EVENTS, LOG).
 * Redraw: every 1 s with a destination, every 5 s without one, and only while this screen is shown; a frame is sent only when it changed.
 *
 * Text is ASCII only (the car's font has no Korean glyphs). Node 8 syntax only.
 */
const mgu = require('./kit/mgu');
const fs = require('fs');
const https = require('https');
const net = require('net');
const path = require('path');
const TG = require('./traffic');
const TN = require('./turns');
const G = require('./kit/gauges');
const INC = require('./incidents');
const GEO = require('./geocode');
const { ScaledCanvas } = require('./kit/canvas');
const { Recorder, play } = require('./kit/record');

const SIG_GUIDANCE = 'de.bmw.infotainment.navigation.guiding.Guidance';
const SIG_POSITION = 'de.bmw.infotainment.navigation.positioning.Positioning';
const DUMM_IFACE = 'de.bmw.infotainment.telematic.dumm.DUMM';
const KML_IFACE = 'de.bmw.infotainment.navigation.mapkmlcontent.MapKMLContent';
const EVENT_IFACE = 'de.bmw.infotainment.navigation.guiding.GuidanceEventList';
const KML_PATH = '/tmp/traffic_guidance_route.kml';
const INST = 'Main_Instance';
const W = 1600, H = 520;
const SYNC_MS = 10000;
const VIA_MAX = 150;  // TomTom Calculate Route: at most 150 intermediate waypoints per request
const PAGES = ['Summary', 'Routes', 'Events', 'Status', 'Log'];
const PAGE_WAYPOINTS = 1, PAGE_EVENTS = 2, PAGE_STATUS = 3, PAGE_LOG = 4;
// the last KML text sent to the car (the KML page shows it)
let lastKml = '', lastKmlAt = 0;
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

// Look of the Drive Recorder app (black, amber accent, underline tabs, rounded cards, coloured pills). Only the drawing
// changes: the data and the rules are the same as before.
const DR_STYLE = { bg: '#000000', card: '#16161b', track: '#2b2b33', text: '#ffffff', dim: '#9d9da6', accent: '#ffb000', sel: '#ffb000' };
function drTheme(base) { return Object.assign({}, base, DR_STYLE); }
// The page is drawn SHIFT_UP px higher: the title row is gone, so the cards start right under the tab bar.
// Only text, fills, rounded boxes and clips move; the tab bar is drawn at its own place (cv.raw).
const SHIFT_UP = 56;
const CARD_BOTTOM = 496;   // the bottom margin matches the top one: the page ends 24 px above the edge
// The app area: the HU's title and alerts stay on top (not drawn here); the page menu is a column on the left,
// the page content starts right of it. Positions of the page code (x 48..1552) map into CONTENT_X0..CONTENT_X1.
const MENU = { x: 0, y: 62, w: 150, h: 393 };   // the canvas starts at screen x 124 (HMI7.img), right of the HMI's home/back column
const CONTENT_X0 = 170, CONTENT_X1 = W - 24;
const SX = (CONTENT_X1 - CONTENT_X0) / (1552 - 48);
const mapX = (x) => CONTENT_X0 + (x - 48) * SX;
function shifted(cv) {
    return new Proxy(cv, {
        get(t, k) {
            if (k === 'raw') return t;
            const v = t[k];
            if (typeof v !== 'function') return v;
            if (k === 'text') return (str, x, y, ...r) => t.text(str, mapX(x), y - SHIFT_UP, ...r);
            if (k === 'fillRect') return (x, y, w, h, c) => t.fillRect(mapX(x), y - SHIFT_UP, w * SX, h, c);
            if (k === 'roundRect') return (x, y, w, h, r, c) => t.roundRect(mapX(x), y - SHIFT_UP, w * SX, h, r, c);
            if (k === 'clip') return (x, y, w, h) => t.clip(mapX(x), y - SHIFT_UP, w * SX, h);
            return v.bind(t);
        },
    });
}
function card(cv, x, y, w, h) { cv.roundRect(x, y, w, h, 14, DR_STYLE.card); }
// a page card: from y down to CARD_BOTTOM (the page is drawn SHIFT_UP higher, so its height is taken from that)
function panel(cv, x, y, w) { cv.roundRect(x, y, w, CARD_BOTTOM + SHIFT_UP - y, 14, DR_STYLE.card); }
function label(cv, x, y, s) { cv.text(s.toUpperCase(), x, y, 20, DR_STYLE.dim, { spacing: 2 }); }
// a filled pill with dark text; returns its width
function pill(cv, x, y, s, color) {
    const w = cv.textWidth(s, 20, { font: 'bold', spacing: 1 }) + 32;
    cv.roundRect(x, y, w, 34, 17, color);
    cv.text(s, x + w / 2, y + 24, 20, '#000000', { align: 'center', font: 'bold', spacing: 1 });
    return w;
}


const pad = (n) => (n < 10 ? '0' : '') + n;
// The app's clock is UTC; the time shown is the local time = UTC + the 'utcOffset' setting (hours).
let tzOffsetMs = 0;
const localDate = (ms) => new Date(ms + tzOffsetMs);
const clock = (d) => { const x = localDate(d.getTime()); const h = x.getUTCHours(); return pad(h % 12 || 12) + ':' + pad(x.getUTCMinutes()) + (h < 12 ? ' am' : ' pm'); };
const hms = (t) => { const d = localDate(t); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()); };
const up = (ms) => { const s = Math.floor(ms / 1000); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + 'h ' : '') + m + 'm ' + x + 's'; };
const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 1000)) + ' s ago' : 'never');
const trim = (s, n) => (String(s).length > n ? String(s).slice(0, n - 3) + '...' : String(s));
/** s, cut with ... only when it is wider than maxW px at size (measured on the canvas, not by its characters). */
function fitText(cv, s, size, maxW) {
    s = String(s);
    if (cv.textWidth(s, size) <= maxW) return s;
    let k = s.length;
    while (k > 1 && cv.textWidth(s.slice(0, k) + '...', size) > maxW) k--;
    return s.slice(0, k) + '...';
}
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
// 0.6.87: the socket to the cluster app. Each value publishEta writes goes out as one JSON line; a client that connects
// gets the last one at once. The directory is made here; the socket is shared with the OAP group tm_oap_app.
const ETA_SOCK_DIR = '/dev/shm/traffic_guidance', ETA_SOCK = ETA_SOCK_DIR + '/eta.sock';
const etaClients = new Set();
let etaLastLine = JSON.stringify({ active: false, at: 0 }) + '\n';
function groupGid(name) {
    try {
        const line = fs.readFileSync('/etc/group', 'utf8').split('\n').find((l) => l.split(':')[0] === name);
        return line ? parseInt(line.split(':')[2], 10) : null;
    } catch (e) { return null; }
}
function etaServe() {
    try { fs.mkdirSync(ETA_SOCK_DIR, { recursive: true }); } catch (e) { /* exists */ }
    try { fs.unlinkSync(ETA_SOCK); } catch (e) { /* none yet */ }
    const srv = net.createServer((c) => {
        etaClients.add(c);
        c.on('error', () => {});
        c.on('close', () => etaClients.delete(c));
        c.write(etaLastLine);
    });
    srv.on('error', (e) => note('eta socket: ' + (e && e.code ? e.code : e)));
    srv.listen(ETA_SOCK, () => {
        const gid = groupGid('tm_oap_app');
        try { if (gid !== null) fs.chownSync(ETA_SOCK, -1, gid); fs.chmodSync(ETA_SOCK, 0o660); }
        catch (e) { try { fs.chmodSync(ETA_SOCK, 0o666); } catch (x) { /* ignore */ } note('eta socket: mode left open (' + (e && e.code ? e.code : e) + ')'); }
        note('eta socket listening: ' + ETA_SOCK);
    });
}
etaServe();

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
        etaLastLine = out + '\n';
        etaClients.forEach((c) => { try { c.write(etaLastLine); } catch (e) { /* a client that went away */ } });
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
        let page = 0;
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
        // the car's turn list (turns.js): the next turn's uid changing = a turn passed (see askTurns)
        const turnWatch = new TN.TurnWatch();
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
        // 0.6.85: the timers that poll only while a TomTom route is live (liveRoute and TomTom on): the ETA file (2 s), the
        // turn question to the car (2 s), the stop addresses (5 s) and the incidents (10 s). Started when the route goes live,
        // stopped when it ends. At the route's end one publish writes the ETA file as inactive (the cluster hides its box).
        // 0.6.86: the next turn from BMW navigation (Guidance nextIntersection). Its text is read from the description's
        // text elements (whatever their nesting); its distance is the car's own string, else the raw number.
        let lastNextKey = '';
        const TURN_JUMP_M = 100;   // the distance to the next turn grows by this much at once: a turn was passed
        function textOf(x, depth) {
            if (!x || typeof x !== 'object' || (depth || 0) > 5) return '';
            let out = '';
            Object.keys(x).forEach((k) => {
                const val = x[k];
                if (typeof val === 'string' && /text/i.test(k)) out += val + ' ';
                else if (val && typeof val === 'object') out += textOf(val, (depth || 0) + 1);
            });
            return out;
        }
        function nextTurnOf(v) {
            const o = Array.isArray(v) ? v[0] : v;
            if (!o || typeof o !== 'object') return null;
            const text = textOf(o.intersection || o, 0).replace(/\s+/g, ' ').trim();
            const d = o.distance || {};
            const shown = typeof d.distance === 'string' && d.distance ? d.distance
                : (typeof d.rawDistance === 'number' ? Math.round(d.rawDistance) + '' : '');
            return { text: text, shown: shown, m: typeof d.rawDistance === 'number' ? d.rawDistance : null };
        }
        // the next turn to show: only while a route is live and the value is recent
        function nextTurnNow(now) {
            if (!live.nextTurn || now - live.nextTurnAt > 60000 || !liveRoute()) return null;
            return live.nextTurn;
        }
        let routeOn = null, routeTimerList = [];
        // the route's own time work (controller.tick: the refresh every 5 min and the calls before arrival), while it is live
        function routeTick() {
            controller.tick();
            controller.refreshLabel();
        }
        function routeTimers(on) {
            if (on) {
                if (routeTimerList.length) return;
                routeTimerList = [
                    setInterval(() => publishEta(now => (tomtomOn() ? ttRoute(now) : null)), 2000),
                    setInterval(lookupAddresses, 5000),
                    setInterval(incidentTick, 10000),
                    setInterval(routeTick, 10000),
                ];
            } else {
                routeTimerList.forEach((t) => clearInterval(t));
                routeTimerList = [];
            }
        }
        function syncMode() {
            const on = !!(liveRoute() && tomtomOn());
            if (on !== routeOn) {
                routeOn = on;
                routeTimers(on);
                if (!on) publishEta(() => null);   // also at the first check: an ETA file left by an earlier run is cleared
            }
            if (on) {
                startPosition();
                controller.tick();
                controller.refreshLabel();
            } else {
                stopPosition();
                turnWatch.reset();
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
        // the page menu: a column on the left of the app area (PAGES, the selected one lit); its rows are touch targets
        function tabs(cv, t) {
            const raw = cv.raw || cv;
            // the menu's rows: the pages, then Settings (the HMI's SETTINGS screen, not a page)
            const rows = PAGES.concat(['Settings']);
            const ih = MENU.h / rows.length;
            raw.tabRects = [];
            rows.forEach((name, i) => {
                const y = MENU.y + i * ih, on = i === page && i < PAGES.length;
                raw.tabRects.push({ i, x: MENU.x, y, w: MENU.w, h: ih });
                if (on) {
                    raw.roundRect(MENU.x + 4, y + 6, MENU.w - 8, ih - 12, 14, DR_STYLE.card);
                    raw.roundRect(MENU.x, y + ih * 0.25, 5, ih * 0.5, 2.5, DR_STYLE.accent);
                }
                raw.text(name, MENU.x + MENU.w / 2 + 2, y + ih / 2 + 8, 24, on ? DR_STYLE.text : DR_STYLE.dim, { align: 'center', font: on ? 'bold' : undefined });
            });
        }

        function header(cv, t, title, right, now) {
            tabs(cv, t);
            return now;
        }

        // no destination in BMW navigation: say so
        async function renderNoRoute(now) {
            const t = drTheme(ctx.theme());
            const cv = shifted(ctx.canvas(W, H).clear(t.bg));
            header(cv, t, 'TRAFFIC ETA', '', now);
            panel(cv, 48, 116, 1504);
            cv.text('No destination in BMW navigation', 84, 230, 40, t.text, { font: 'bold' });
            cv.text('Set a destination there and the traffic ETA appears here.', 84, 290, 28, t.dim);
            await present(cv.raw);
        }

        async function renderRoute() {
            const t = drTheme(ctx.theme());
            const now = Date.now();
            const nav = liveRoute();
            const tt = nav ? ttRoute(now) : null;
            const route = tt || nav;
            if (!route) return renderNoRoute(now);
            const m = summarise(route);
            const dataAt = tt ? controller.routedAt : Math.max(live.destAt, live.stateAt);
            // STALE: the data is older than the setting AND, for the TomTom route, the last request failed.
            // (A route that is only older than the setting, with the refresh still working, is not stale.)
            const overdue = Math.round((now - dataAt) / 1000) > Number(settings.get('staleMin') || 3) * 60;
            const stale = overdue && (tt ? controller.stats.lastOk === false : true);
            const ageS = Math.round((now - dataAt) / 1000);
            const cv = shifted(ctx.canvas(W, H).clear(t.bg));
            tabs(cv, t);
            const nt = nextTurnNow(now);
            if (nt && (nt.text || nt.shown)) cv.text('Next turn: ' + (nt.shown ? nt.shown + '  ' : '') + trim(nt.text, 70), 48, 100, 28, t.text, { font: 'bold' });

            if (stale) cv.raw.text('STALE: last data ' + ageS + ' s old', 1552, 56, 22, LEVEL.heavy.c, { align: 'right' });

            // arrival
            panel(cv, 48, 116, 420);
            const arrive = new Date(now + m.eta * 60000);
            label(cv, 76, 152, 'Arrival');
            pill(cv, 210, 134, tt ? 'LIVE · TOMTOM' : 'LIVE · BMW', LEVEL.free.c);
            cv.text(clock(arrive), 76, 262, 92, t.text, { font: 'bold' });
            cv.text('in ' + m.eta + ' min', 76, 324, 40, t.accent, { font: 'bold' });
            cv.text('Route ' + fmtDist(m.km, imperial()), 76, 372, 26, t.dim);
            cv.text('Free flow ' + route.freeMin + ' min', 76, 406, 26, t.dim);
            if (tt) {
                if (!live.pos) cv.text('Next turn: waiting for position', 76, 456, 22, t.dim);
                nextSteps(tt).forEach((s, i) => cv.text((i === 0 ? 'Next: ' : 'Then: ') + fmtDist(s.km, imperial()) + '  ' +
                    trim(s.text, 30), 76, 456 + i * 28, 22, i === 0 ? t.text : t.dim));
            }

            // delay and worst level
            panel(cv, 488, 116, 560);
            const delayColor = m.delay === 0 ? LEVEL.free.c : m.delay < 8 ? LEVEL.slow.c : m.delay < 15 ? LEVEL.heavy.c : LEVEL.queue.c;
            label(cv, 516, 152, 'Delay');
            cv.text((m.delay > 0 ? '+' : '') + m.delay + ' min', 516, 268, 116, delayColor, { font: 'bold' });
            pill(cv, 516, 302, LEVEL[m.worst].name, LEVEL[m.worst].c);
            cv.text(m.congested.length + ' section(s) with traffic', 516, 392, 26, t.dim);

            // the route, coloured by level, and the congested sections
            panel(cv, 1072, 116, 480);
            label(cv, 1100, 152, 'Route');
            let sx = 1100;
            const BAR_W = 424;
            route.segs.forEach((g) => {
                const w = Math.max(4, Math.round(BAR_W * g.km / m.km) - 4);
                cv.roundRect(sx, 170, w, 22, 6, LEVEL[g.lv].c);
                sx += w + 4;
            });
            if (!m.congested.length) {
                cv.text('No congestion on this route', 1100, 236, 26, t.dim);
            } else {
                m.congested.slice(0, 4).forEach((g, i) => {
                    const y = 236 + i * 62;
                    cv.roundRect(1100, y - 16, 6, 44, 3, LEVEL[g.lv].c);
                    cv.text(LEVEL[g.lv].name, 1120, y, 22, LEVEL[g.lv].c, { font: 'bold', spacing: 1 });
                    cv.text(trim(g.road, 26) + '  ' + fmtDist(g.km, imperial()) + '  +' + g.min + ' min', 1120, y + 26, 22, t.text);
                });
            }

            await present(cv.raw);
        }

        async function renderStatus() {
            const t = drTheme(ctx.theme());
            const now = Date.now();
            const cv = shifted(ctx.canvas(W, H).clear(t.bg));
            const st = controller.stats, r = controller.route;
            header(cv, t, 'Status', '', now);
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
            panel(cv, 48, 116, 740);
            panel(cv, 812, 116, 740);
            left.forEach((row, i) => {
                const y = 156 + i * 40;
                cv.text(row[0], 76, y, 22, t.dim);
                cv.text(trim(row[1], 34), 300, y, 24, t.text);
                if (i < left.length - 1) cv.fillRect(76, y + 14, 688, 1, t.track);
            });
            right.forEach((row, i) => {
                const y = 156 + i * 40;
                cv.text(row[0], 840, y, 22, t.dim);
                cv.text(trim(row[1], 34), 1060, y, 24, t.text);
                if (i < right.length - 1) cv.fillRect(840, y + 14, 676, 1, t.track);
            });
            await present(cv.raw);
        }

        async function renderLog() {
            const t = drTheme(ctx.theme());
            const cv = shifted(ctx.canvas(W, H).clear(t.bg));
            header(cv, t, 'Log', '', Date.now());
            panel(cv, 48, 116, 1504);
            const ev = controller.events.slice(-14).reverse();
            if (!ev.length) cv.text('no events yet', 76, 160, 24, t.dim);
            ev.forEach((e, i) => {
                const y = 152 + i * 26;
                cv.text(hms(e.t), 76, y, 20, t.dim);
                cv.text(trim(e.s, 120), 200, y, 20, t.text);
            });
            await present(cv.raw);
        }

        let lastDrawAt = 0;
        // the frame goes to the HMI only when it changed: the same drawing commands (the car's renderer path, a Recorder's
        // words) or the same pixels (the software path) are not sent again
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
        // a destination is set: BMW navigation guides to one (or is calculating), or a route is wanted
        function hasDest() {
            return !!controller.dest || (!!live.dest && (live.state === 'ACTIVE' || live.state === 'CALCULATING'));
        }
        function render() {
            lastDrawAt = Date.now();
            if (page === PAGE_WAYPOINTS) return renderWaypoints();
            if (page === PAGE_EVENTS) return renderEvents();
            if (page === PAGE_STATUS) return renderStatus();
            if (page === PAGE_LOG) return renderLog();
            return renderRoute();
        }
        function setActionLabel() {
            const label = page === PAGE_EVENTS || page === PAGE_WAYPOINTS ? 'Scroll down' : 'Refresh route';
            ui.text('BTN_ACTION', label);
        }

        ui.onClick('BTN_PAGE', () => { page = (page + 1) % PAGES.length; setActionLabel(); return render(); });
        ui.onClick('BTN_PREV', () => { page = (page + PAGES.length - 1) % PAGES.length; setActionLabel(); return render(); });
        ui.onClick('BTN_ACTION', () => {
            if (page === PAGE_EVENTS) { eventsScrollBy(EVENT_ROW_H * 2, true); return render(); }
            if (page === PAGE_WAYPOINTS) { routesScrollBy(ROUTE_ROW_H * 3, true); return render(); }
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
        let incList = [], incRaw = [], incAt = 0, incRoute = null, incBusy = false, incState = 'no route yet';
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
                incRaw = INC.parseIncidents(JSON.parse(res.body));
                incList = INC.onRoute(incRaw, r.refPoints, 60);
                incState = 'ok, ' + incList.length + ' on the route';
            }).catch((e) => {
                incState = 'failed: ' + (e && e.message ? e.message : e);
            }).then(() => { incBusy = false; });
        }
        function incidentTick() {
            const r = controller.route;
            if (!r) return;
            // the TomTom incident request: every 5 min. A new route in between (a turn passed) only places the incidents
            // already fetched on it: no request
            if (Date.now() - incAt > 300000) { incRoute = r; fetchIncidents(); }
            else if (r !== incRoute) { incRoute = r; if (incRaw.length) incList = INC.onRoute(incRaw, r.refPoints, 60); }
        }
        const SEVERITY_C = { 3: LEVEL.queue.c, 2: LEVEL.heavy.c, 1: LEVEL.slow.c };
        // the incidents ahead of the car, in order along the route (the widget shows the first three)
        function aheadIncidents() {
            const tt = controller.route;
            const carAlong = tt && tt.refPoints && live.pos ? INC.aheadM(tt.refPoints, live.pos.lat, live.pos.lon) : 0;
            // the stops first (they come in driving order), then the incidents ahead
            return { tt: tt, carAlong: carAlong, list: incList.filter((x) => x.alongM >= carAlong - 50) };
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
        // Routes: the turn-by-turn instructions and the stopovers of the TomTom route, in driving order, from the car on.
        // A turn is its text from the route's guidance; a stop has its address (or STOP n) and its arrival time.
        // The list scrolls (the button, or a drag) like the EVENTS list: ROUTE_ROW_H px a row.
        const ROUTE_ROW_H = 68, ROUTE_TOP = 150, ROUTE_BOTTOM = 490;   // five rows on the screen (5 x 68 = 340 px)
        let routesY = 0, routesDrag = null;
        function routeItems(now) {
            const tt = controller.route;
            if (!tt) return { tt: null, along: 0, items: [] };
            const pts = tt.points || tt.refPoints;
            const along = live.pos && pts ? INC.aheadM(pts, live.pos.lat, live.pos.lon) : 0;
            // each turn's arrival time: its travel time from the route's start (instructions carry it), less the time since
            // the route was asked, as the stops' times are
            const elapsed = Math.max(0, (now - controller.routedAt) / 1000);
            const items = (tt.steps || []).map((x) => ({ at: x.at, text: INC.plain(x.text), stop: false,
                time: typeof x.travelS === 'number' ? clock(new Date(now + Math.max(0, x.travelS - elapsed) * 1000)) : null }));
            stopRows(now).forEach((x) => items.push({ at: pts ? INC.aheadM(pts, x.lat, x.lon) : 0,
                text: stopAddress(x) || 'STOP ' + x.n, time: clock(x.at), stop: true }));
            items.sort((p, q) => p.at - q.at);
            return { tt: tt, along: along, items: items };
        }
        // the traffic colour at a distance along the route: the same colours as the route line on the map (segColor in traffic.js)
        function magColor(m) {
            if (m === 1) return '#f1c40f';
            if (m === 2) return '#e67e22';
            if (m === 3 || m === 4) return '#e74c3c';
            return '#2ecc71';
        }
        // TomTom's magnitude of the route at distance at (m): the points' running length, found by binary search
        function magAt(tt, at) {
            if (!tt.cumM) {
                const pts = tt.points || [];
                const cum = new Float64Array(pts.length);
                for (let i = 1; i < pts.length; i++) {
                    const a = pts[i - 1], b = pts[i];
                    const dy = (b[0] - a[0]) * 111320, dx = (b[1] - a[1]) * 111320 * Math.cos(a[0] * Math.PI / 180);
                    cum[i] = cum[i - 1] + Math.sqrt(dx * dx + dy * dy);
                }
                tt.cumM = cum;
                tt.magsFlat = [].concat.apply([], (tt.legs || []).map((l) => l.mags || []));
            }
            const cum = tt.cumM;
            if (!cum.length) return null;
            let lo = 0, hi = cum.length - 1;
            while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < at) lo = mid + 1; else hi = mid; }
            return tt.magsFlat[lo];
        }
        function routesMax(n) { return Math.max(0, n * ROUTE_ROW_H - (ROUTE_BOTTOM - ROUTE_TOP)); }
        function routesScrollBy(px, wrap) {
            const max = routesMax(routeItems(Date.now()).items.length);
            routesY = routesY + px > max ? (wrap ? 0 : max) : Math.max(0, routesY + px);
        }
        async function renderWaypoints() {
            const t = drTheme(ctx.theme());
            const cv = shifted(ctx.canvas(W, H).clear(t.bg));
            const now = Date.now();
            header(cv, t, 'Routes', '', now);
            panel(cv, 48, 116, 1504);
            const r = routeItems(now);
            if (!r.tt) {
                cv.text('Routes need the TomTom route', 84, 170, 26, t.dim);
                return present(cv.raw);
            }
            if (!r.items.length) cv.text('No turns or stops ahead', 84, 170, 26, t.dim);
            cv.clip(0, ROUTE_TOP - 20, W, ROUTE_BOTTOM - ROUTE_TOP + 20);
            r.items.forEach((x, i) => {
                const y = ROUTE_TOP + i * ROUTE_ROW_H - routesY;
                if (y < ROUTE_TOP - ROUTE_ROW_H || y > ROUTE_BOTTOM) return;
                const passed = x.at < r.along - 30;
                const dist = passed ? 'passed' : fmtDist(Math.max(0, x.at - r.along) / 1000, imperial());
                const tw = x.time ? cv.textWidth(x.time, 32) : 0;
                cv.text(dist, 84, y + 44, 32, passed ? t.dim : magColor(magAt(r.tt, x.at)), { font: 'bold' });
                // the text runs up to the time (or the right edge); cut with ... only where it does not fit
                cv.text(fitText(cv, x.text, 32, 1528 - 300 - (tw ? tw + 24 : 0)), 300, y + 44, 32, passed ? t.dim : (x.stop ? t.accent : t.text));
                if (x.time) cv.text(x.time, 1528, y + 44, 32, passed ? t.dim : t.text, { align: 'right' });
            });
            cv.noclip();
            await present(cv.raw);
        }

        async function renderEvents() {
            const t = drTheme(ctx.theme());
            const cv = shifted(ctx.canvas(W, H).clear(t.bg));
            const a = aheadIncidents();
            header(cv, t, 'Events', '', Date.now());
            if (a.list.length === 0) {
                panel(cv, 48, 116, 1504);
                cv.text(a.tt ? 'No incidents on the route' : 'Incidents need the TomTom route', 84, 170, 26, t.dim);
            }
            cv.clip(0, EVENT_TOP - 20, W, EVENT_BOTTOM - EVENT_TOP + 20);
            a.list.forEach((x, i) => {
                const y = EVENT_TOP + i * EVENT_ROW_H - eventsY;
                if (y < EVENT_TOP - EVENT_ROW_H || y > EVENT_BOTTOM) return;
                const c = x.kind === 'stop' ? t.text : (SEVERITY_C[x.severity] || t.text);
                card(cv, 48, y, 1504, 72);
                cv.roundRect(48, y + 14, 6, 44, 3, c);
                if (x.kind === 'stop') {
                    // the address when there is one ('주소 ...'), else the stop number ('STOP n')
                    const addr = stopAddress(x);
                    cv.text(addr ? '주소 ' + trim(addr, 56) : 'STOP ' + x.n, 76, y + 30, 28, t.text, { font: 'bold' });
                    cv.text(clock(x.at), 1528, y + 30, 28, t.text, { align: 'right' });
                    const late = x.delayS > 0 ? '   +' + Math.round(x.delayS / 60) + ' min traffic' : '';
                    cv.text(Math.round(x.etaS / 60) + ' min' + late, 76, y + 58, 22, t.dim);
                    return;
                }
                const dist = fmtDist(Math.max(0, x.alongM - a.carAlong) / 1000, imperial());
                cv.text(x.category, 76, y + 30, 28, c, { font: 'bold' });
                cv.text(dist, 1528, y + 30, 28, t.text, { align: 'right' });
                const detail = (x.delayS > 0 ? '+' + Math.round(x.delayS / 60) + ' min' : '') + (x.text ? (x.delayS > 0 ? '   ' : '') + x.text : '');
                if (detail) cv.text(trim(detail, 90), 76, y + 58, 22, t.dim);
            });
            cv.noclip();
            await present(cv.raw);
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

        // touch: a drag on the EVENTS page scrolls the list (the kit gives the whole gesture when true is returned)
        if (ctx.onTouch) ctx.onTouch((phase, x, y) => {
            if (page === PAGE_WAYPOINTS) {
                if (phase === 1) { routesDrag = { y: y, start: routesY }; return true; }
                if (phase === 2 && routesDrag) {
                    routesY = Math.max(0, Math.min(routesMax(routeItems(Date.now()).items.length), routesDrag.start + (routesDrag.y - y)));
                    render();
                    return true;
                }
                if (phase === 3) routesDrag = null;
                return true;
            }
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
        ctx.onTab((i) => {
            // the last menu row opens the app's settings (the HMI's SETTINGS screen); the others are pages
            if (i >= PAGES.length) { ui.open('SETTINGS'); return; }
            page = i; setActionLabel(); render();
        });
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
        }, log).then((s2) => log.info('car clock ' + (s2 && s2.error ? 'error: ' + s2.error : 'subscribed')));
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
            nextIntersection: (v) => {
                const nt = nextTurnOf(v);
                const prevM = live.nextTurn ? live.nextTurn.m : null;
                live.nextTurn = nt;
                live.nextTurnAt = Date.now();
                // the turn list is asked when the intersection changes (a turn passed, or a new one ahead), or when the
                // distance to it jumps up (a turn passed to the same name: the next one is farther than the last was)
                const key = nt ? nt.text : '';
                const jumped = prevM !== null && nt && nt.m !== null && nt.m - prevM > TURN_JUMP_M;
                if (key !== lastNextKey || jumped) {
                    lastNextKey = key;
                    rawLog(log, 'nextIntersection', v);
                    askTurns();
                }
            },
            finalDestinationInfo: (v) => {
                rawLog(log, 'finalDestinationInfo', v);
                live.dest = v;
                live.destAt = Date.now();
                syncMode();
                maybeRoute();
            },
        }, log).then((s) => controller.note('guidance signal ' + (s.error ? 'error ' + s.error : 'subscribed')));

        // the turn list, asked once a second while a route runs. A turn passed: a new TomTom route from where the car is now
        let evProxy = null, evAsking = false, evFailedAt = -Infinity, evErr = '';
        function askTurns() {
            if (evAsking || !liveRoute() || !tomtomOn() || !live.dest || !ctx.signals.proxy || !ctx.signals.call) return;
            if (Date.now() - evFailedAt < 5000) return;   // after a failure, a short wait
            evAsking = true;
            Promise.resolve().then(() => evProxy || ctx.signals.proxy(EVENT_IFACE, INST).then((p) => { evProxy = p; return p; }))
                .then((p) => ctx.signals.call(p, 'queryContent', TN.eventQuery(), 900))
                .then((reply) => {
                    evErr = '';
                    const ch = turnWatch.feed(reply);
                    if (ch) {
                        controller.note('turn passed: next turn ' + ch.from + ' -> ' + ch.to);
                        controller.turnPassed('turn passed');
                    }
                })
                .catch((e) => {
                    evFailedAt = Date.now(); evProxy = null;
                    const m = String((e && e.message) || e).slice(0, 160);
                    if (m !== evErr) { evErr = m; controller.note('turn list failed: ' + m); }
                })
                .then(() => { evAsking = false; });
        }
        syncMode();
        // 4 ticks a second; a frame is drawn only when due: 1 s with a destination, 5 s without one. Scrolling and taps draw at once.
        ctx.loop('MAIN', 4, async () => {
            if (Date.now() - lastDrawAt < (hasDest() ? 1000 : 5000)) return;
            await render();
        });
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
