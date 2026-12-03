'use strict';
/**
 * traffic.js - keeps the TomTom route and its KML on the car's map (README 7-1, 8), with the status counters and
 * the event log the STATUS and LOG pages show.
 *
 *   new TrafficController({ key(), callDumm, callKml, writeKml(text), kmlPath, now(), log })
 *     setTarget(origin, dest)  the route to run: asked for when the destination changes
 *     onGps(lat, lon)          each position fix: a fix off the route long enough asks for a new route (route.js Deviation)
 *     tick()                   asks again after REFRESH_MS on the same route
 *     forceRefresh()           asks now (not during a back-off)
 *     reset()                  no destination: the route is released and its KML revoked; nothing is asked
 *     eta()                    { travelS, delayS, lengthM } of the last good route, or null
 *     note(text)               one line in the event log (and the app log)
 *     stats, events, routedAt, dest, tripStart, route            read by the screen
 *
 * Failures keep the last good route on screen and back off 30 s. The key is read through key() on each request and
 * is never written to the log. Every method returns a promise. Node 8 syntax only.
 */
const { projectPolyline, distanceToProjectedM, Deviation, sectionsOf } = require('./route');
const { buildRouteUrl, redact, requestRoute } = require('./tomtom');
const { buildKml } = require('./kml');

const REFRESH_MS = 5 * 60 * 1000;
const TURN_MIN_MS = 60 * 1000;   // a turn passed asks TomTom again at most this often (about one call a minute at most)
// near the arrival the real time is asked for twice: once when 5 min are left, once when 3 min are left
const ARRIVAL_CALLS_S = [300, 180];
const BACKOFF_MS = 30 * 1000;
const EVENTS_MAX = 60;
const STALE_MAX = 200;   // KML handles the car refused to revoke, kept for another try (oldest dropped)

/** Line colour from the route's delay: green under 5 % extra time, yellow under 15 %, red above. */
function delayColor(travelS, delayS) {
    const r = delayS / Math.max(1, travelS);
    return r < 0.05 ? '#2ecc71' : r < 0.15 ? '#f1c40f' : '#e74c3c';
}

/** Colour of one drawn section: TomTom's traffic magnitude (1 minor, 2 moderate, 3 major, 4 closed); none or 0 = free. */
function segColor(m) {
    if (m === 1) return '#f1c40f';
    if (m === 2) return '#e67e22';
    if (m === 3) return '#e74c3c';
    if (m === 4) return '#8e1b2a';
    return '#2ecc71';
}
const SEG_NAME = { '-1': 'free', 0: 'unknown', 1: 'minor', 2: 'moderate', 3: 'major', 4: 'closed' };

// the map's render layer for the route's KML (above the stock route line; to be tuned on the car) and its visibility:
// the map types, modes and themes the route is shown in (MapKMLContent enums)
const RENDER_LAYER = 100;
const DIAG_RED = true;
const DIAG_OFFSET = 0.002;
// the car takes these enums as their names (strings), not their numbers ("Not a string" otherwise)
const VIS_TUPLE = {
    // every map type, mode and theme: the route is shown whatever the map is doing (navigation, route preview, ...)
    selectedMapTypes: ['MAIN', 'SPLITSCREEN', 'PREVIEW_SMALL', 'PREVIEW_FULL', 'PAD_SMALL', 'PAD_LARGE', 'WEATHER_MAIN', 'WEATHER_PAD', 'PARKING_MAIN', 'PARKING_PAD', 'PARKING_INDOOR_MAIN', 'PARKING_INDOOR_PAD', 'OVERVIEW_MAIN', 'OVERVIEW_PAD', 'EXPLORE_MAIN', 'EXPLORE_PAD'],
    selectedMapModes: ['NAVIGATION_MODE', 'INTERACTIVE_MODE', 'EDIT_MODE', 'PREVIEW_DESTINATION', 'PREVIEW_DI_COUNTRY', 'PREVIEW_DI_CITY', 'PREVIEW_DI_STREET', 'PREVIEW_LAST_DESTINATIONS', 'PREVIEW_LAST_CHARGING_STATIONS', 'PREVIEW_ROUTES', 'PREVIEW_TRAFFIC', 'PREVIEW_SEARCH', 'PREVIEW_LEARNED_DESTINATIONS', 'PREVIEW_POI', 'PREVIEW_IPARK_SERVICE_AVAILABILITY', 'PREVIEW_AVOID_AREA', 'PREVIEW_APP', 'VIDEO_AR', 'SEARCH_AT_LOCATION'],
    selectedMapThemes: ['MAP_THEME_CLASSIC_DAY', 'MAP_THEME_CLASSIC_NIGHT', 'MAP_THEME_ALTERNATIVE_DAY', 'MAP_THEME_ALTERNATIVE_NIGHT'],
    visible: true,
};

/** Metres between two GPS points (flat approximation, fine for the few hundred metres used here). */
function nearM(lat1, lon1, lat2, lon2) {
    const dy = (lat2 - lat1) * 111320;
    const dx = (lon2 - lon1) * 111320 * Math.cos(lat1 * Math.PI / 180);
    return Math.sqrt(dx * dx + dy * dy);
}

class TrafficController {
    constructor(deps) {
        this.deps = deps;
        this.route = null;
        this.routedAt = 0;
        this.turnAt = -Infinity;
        this.origin = null;
        this.lastFix = null;
        this.dest = null;
        this.handles = [];
        this.busy = false;
        this.failedAt = -Infinity;
        this.arrivalDone = [false, false];   // the two arrival calls of the current trip
        this.deviation = new Deviation();
        this.tripStart = 0;
        this.proj = null;
        this.stale = [];
        this.keyNoted = false;   // the 'no key' line is written once, until a key is found
        this.lastLabel = '';
        this.via = [];           // stopovers from BMW navigation, in driving order (without the destination)
        this.viaKey = '';
        this.events = [];
        this.stats = { calls: 0, ok: 0, fail: 0, tripCalls: 0, lastCallAt: 0, lastOkAt: 0, lastOk: null,
            lastHttp: null, lastError: '', lastWhy: '', kmlOk: 0, kmlFail: 0, kmlVisOk: 0, kmlVisFail: 0 };
    }

    now() { return this.deps.now(); }

    note(s) {
        this.events.push({ t: this.now(), s: s });
        if (this.events.length > EVENTS_MAX) this.events.shift();
        this.deps.log.info(s);
    }

    setTarget(origin, dest, via) {
        if (!origin || !dest) return Promise.resolve(false);
        const v = via || [];
        const vKey = v.map((p) => p.lat.toFixed(5) + ',' + p.lon.toFixed(5)).join(';');
        const destChanged = !this.dest || Math.abs(this.dest.lat - dest.lat) > 1e-5 || Math.abs(this.dest.lon - dest.lon) > 1e-5;
        if (destChanged) this.arrivalDone = [false, false];
        const viaChanged = vKey !== this.viaKey;
        this.origin = origin;
        if (!destChanged && !viaChanged) return Promise.resolve(false);
        // a stopover was passed: the first leg is done, so it is dropped from the drawn route (no new request)
        if (!destChanged && this.route && this.legDropped(v)) return this.dropLeg(v, vKey);
        if (destChanged) {
            this.dest = dest;
            this.stats.tripCalls = 0;
            this.tripStart = this.now();
            this.note('destination ' + dest.lat.toFixed(4) + ', ' + dest.lon.toFixed(4) + (v.length ? ', ' + v.length + ' stopover(s)' : ''));
        } else {
            this.note('stopovers changed: ' + v.length + ' left');
        }
        this.via = v;
        this.viaKey = vKey;
        return this.fetch(destChanged ? 'new destination' : 'stopovers changed');
    }

    /** Where a new route starts: the car's last position fix, or the origin when there is no recent fix. */
    fromPoint() {
        const f = this.lastFix;
        if (f && this.now() - f.at < 120000) return { lat: f.lat, lon: f.lon };
        return this.origin;
    }

    onGps(lat, lon) {
        this.lastFix = { lat: lat, lon: lon, at: this.now() };
        if (!this.route) return Promise.resolve(false);
        const d = distanceToProjectedM(lat, lon, this.proj);
        if (this.deviation.update(d, this.now())) {
            this.origin = { lat: lat, lon: lon };
            return this.fetch('off route, ' + Math.round(d) + ' m');
        }
        return Promise.resolve(false);
    }

    async tick() {
        if (!this.dest || !this.origin) return false;
        if (this.route) {
            // the time left, from the route's total at the last answer (TomTom's own total, with traffic)
            const leftS = this.route.travelS - (this.now() - this.routedAt) / 1000;
            for (let i = 0; i < ARRIVAL_CALLS_S.length; i++) {
                if (leftS <= ARRIVAL_CALLS_S[i] && !this.arrivalDone[i]) {
                    const ok = await this.fetch(Math.round(ARRIVAL_CALLS_S[i] / 60) + ' min before arrival');
                    if (ok) this.arrivalDone[i] = true;   // a failed call is tried again at the next tick
                    return ok;
                }
            }
            if (leftS <= ARRIVAL_CALLS_S[0]) return false;   // the last 5 min: only the calls above
        }
        if (!this.route || this.now() - this.routedAt >= REFRESH_MS) return this.fetch('refresh');
        return false;
    }

    /** The car passed a turn (turns.js): a new TomTom route from where the car is now, to the same destination and stopovers. */
    turnPassed(why) {
        if (!this.dest || !this.origin) return Promise.resolve(false);
        if (this.now() - this.turnAt < TURN_MIN_MS) return Promise.resolve(false);
        this.turnAt = this.now();
        return this.fetch(why);
    }

    forceRefresh() {
        if (!this.dest || !this.origin) return Promise.resolve(false);
        return this.fetch('asked on the screen');
    }

    reset() {
        this.arrivalDone = [false, false];
        const old = this.handles.concat(this.stale);
        const had = !!(this.route || this.dest);
        this.route = null;
        this.proj = null;
        this.via = [];
        this.viaKey = '';
        this.routedAt = 0;
        this.origin = null;
        this.lastFix = null;
        this.dest = null;
        this.handles = [];
        this.stale = [];
        this.failedAt = -Infinity;
        this.deviation = new Deviation();
        this.tripStart = 0;
        this.stats.tripCalls = 0;
        if (had) this.note('no destination: route released');
        return this.revoke(old).then(() => true);
    }

    /** Hands KML handles back to the car. Those it refuses are kept and tried again on the next draw. */
    revoke(list) {
        if (!list.length) return Promise.resolve(true);
        return this.deps.callKml('revokeKMLContent', { kmlContentHandles: list }).then(() => true, (e) => {
            this.stale = this.stale.concat(list).slice(-STALE_MAX);
            this.note('KML revoke failed, ' + list.length + ' kept for retry: ' + (e && e.message ? e.message : e));
            return false;
        });
    }

    eta() {
        if (!this.route) return null;
        return { travelS: this.route.travelS, delayS: this.route.delayS, lengthM: this.route.lengthM };
    }

    async fetch(why) {
        const d = this.deps;
        const st = this.stats;
        const key = d.key();
        if (this.busy || !this.origin || !this.dest) return false;
        if (!key) {
            if (!this.keyNoted) {
                this.keyNoted = true;
                this.note('no TomTom key (tomtom.key missing or empty): no request');
            }
            return false;
        }
        this.keyNoted = false;
        if (this.now() - this.failedAt < BACKOFF_MS) return false;
        this.busy = true;
        st.calls++;
        st.tripCalls++;
        st.lastCallAt = this.now();
        st.lastWhy = why;
        try {
            const via = this.via.slice();
            const url = buildRouteUrl(this.fromPoint(), this.dest, key, { via: via });
            const route = await requestRoute(d.callDumm, url);
            if (!this.dest) return false;   // released while the answer was on its way
            route.via = via;                 // the stopovers this route was asked with
            this.route = route;
            this.proj = projectPolyline(route.refPoints);
            this.routedAt = this.now();
            st.ok++;
            st.lastOk = true;
            st.lastOkAt = this.routedAt;
            st.lastHttp = 200;
            st.lastError = '';
            this.note('route ok (' + why + '): ' + this.route.lengthM + ' m, ' + Math.round(this.route.travelS / 60) +
                ' min, delay ' + Math.round(this.route.delayS / 60) + ' min');
            await this.draw();
            return true;
        } catch (e) {
            this.failedAt = this.now();
            st.fail++;
            st.lastOk = false;
            st.lastError = String(e && e.message ? e.message : e).slice(0, 80);
            st.lastHttp = e && e.http !== undefined ? e.http : null;
            this.note('route FAILED (' + why + '): ' + st.lastError + ', keeping the last route');
            return false;
        } finally {
            this.busy = false;
        }
    }

    /** True when the stopovers now are the route's own stopovers without the first one. */
    legDropped(v) {
        const r = this.route;
        const old = r.via || [];
        if (!old.length || v.length !== old.length - 1 || r.legs.length !== old.length + 1) return false;
        return v.every((p, i) => nearM(p.lat, p.lon, old[i + 1].lat, old[i + 1].lon) < 1);
    }

    dropLeg(v, vKey) {
        const r = this.route;
        r.legs = r.legs.slice(1);
        r.via = r.via.slice(1);
        this.joinLegs(r);
        this.routedAt = this.now();          // the totals are now for the remaining legs, as of now
        this.proj = projectPolyline(r.refPoints);
        this.via = v;
        this.viaKey = vKey;
        this.lastLabel = '';
        this.note('stopover passed, ' + v.length + ' left (no new request)');
        return this.redraw();
    }

    /** The route's totals and drawn points from its legs. */
    joinLegs(r) {
        r.points = [];
        r.refPoints = [];
        r.travelS = 0;
        r.delayS = 0;
        r.lengthM = 0;
        r.legs.forEach((l) => {
            r.points = r.points.concat(l.points);
            r.refPoints = r.refPoints.concat(l.refPoints);
            r.travelS += l.travelS;
            r.delayS += l.delayS;
            r.lengthM += l.lengthM;
        });
    }

    /** The points to draw: all remaining legs; the first leg starts at the car's position. */
    shownPoints() {
        const legs = this.route.legs;
        const first = legs[0].points;
        let from = 0;
        if (this.fromPoint() && first.length > 1) {
            let best = Infinity;
            for (let i = 0; i < first.length; i++) {
                const dd = nearM(this.fromPoint().lat, this.fromPoint().lon, first[i][0], first[i][1]);
                if (dd < best) { best = dd; from = i; }
            }
        }
        let out = first.slice(from);
        for (let k = 1; k < legs.length; k++) out = out.concat(legs[k].points);
        return out;
    }

    /** The sections to draw: the same points as shownPoints, cut where the traffic magnitude changes. */
    shownSections() {
        const legs = this.route.legs;
        const first = legs[0].points;
        let from = 0;
        if (this.fromPoint() && first.length > 1) {
            let best = Infinity;
            for (let i = 0; i < first.length; i++) {
                const dd = nearM(this.fromPoint().lat, this.fromPoint().lon, first[i][0], first[i][1]);
                if (dd < best) { best = dd; from = i; }
            }
        }
        let pts = first.slice(from);
        let ms = (legs[0].mags || []).slice(from);
        for (let k = 1; k < legs.length; k++) {
            pts = pts.concat(legs[k].points);
            ms = ms.concat(legs[k].mags || []);
        }
        return sectionsOf(pts, ms);
    }

    /** Makes the route's KML visible on the map: for each new handle, its render layer (a Map: handle -> layer), then its visibility. */
    async show(handles) {
        const d = this.deps;
        for (const h of handles) {
            try {
                const layer = d.layer ? d.layer() : RENDER_LAYER;
                await d.callKml('setKMLContentRenderLayer', { kmlContentRenderLayer: new Map([[h, layer]]) });
                this.stats.kmlVisOk++;
            } catch (e) {
                this.stats.kmlVisFail++;
                this.note('render layer FAILED: ' + (e && e.message ? e.message : e));
            }
            // the zoom range the route is drawn at: the widest one (KMLScaleLevel names, _10M to _3000KM)
            try {
                const sc = await d.callKml('setKMLContentVisibleScales', { kmlContentHandle: h, visibleScaleRanges: [{ minScale: '_10M', maxScale: '_3000KM' }] });
                this.note('scales set: ' + JSON.stringify(sc || {}).slice(0, 160));
            } catch (e) { this.note('scales FAILED: ' + (e && e.message ? e.message : e)); }
            try {
                const vis = await d.callKml('setKMLContentVisibility', { kmlContentHandle: h, kmlContentVisibility: { contentVisibilityTuples: [VIS_TUPLE] } });
                this.note('visibility set: ' + JSON.stringify(vis || {}).slice(0, 160));
                const vis2 = await d.callKml('setKMLContentVisibility2', { kmlContentHandle: h, kmlContentVisibility: { contentVisibilityTuples: [Object.assign({}, VIS_TUPLE, { selectedMapFocusModes: [d.focus ? d.focus() : 'REDUCED'] })] } });
                this.note('visibility2 set: ' + JSON.stringify(vis2 || {}).slice(0, 160));
                this.stats.kmlVisOk++;
            } catch (e) {
                this.stats.kmlVisFail++;
                this.note('visibility FAILED: ' + (e && e.message ? e.message : e));
            }
        }
    }

    /** 'ETA N min' for the route on the map: the time received minus the time since, rounded. */
    etaText(now) {
        if (!this.route) return '';
        const left = Math.max(0, this.route.travelS / 60 - Math.max(0, (now - this.routedAt) / 60000));
        return 'ETA ' + Math.round(left) + ' min';
    }

    /** Redraws the map route only when the minute on the ETA label has changed (at most once a minute). */
    refreshLabel() {
        if (!this.route || this.etaText(this.now()) === this.lastLabel) return Promise.resolve(false);
        return this.redraw();
    }

    redraw() {
        if (!this.route || this.busy) return Promise.resolve(false);
        this.busy = true;
        return this.draw().then(() => true, () => false).then((ok) => { this.busy = false; return ok; });
    }

    async draw() {
        const d = this.deps;
        const r = this.route;
        if (d.sendKml === false) {   // off (set in main.js): nothing is sent to the car's navigation
            // off: remove any KML still on the car's map, send nothing new
            const shown = this.handles || [];
            this.handles = [];
            if (shown.length) await this.revoke(shown);
            if (!this.kmlOffNoted) { this.kmlOffNoted = true; this.note('KML to the navigation: off'); }
            return;
        }
        if (this.stale.length) {
            const list = this.stale;
            this.stale = [];
            await this.revoke(list);
        }
        try {
            const pts = this.shownPoints();
            const end = pts[pts.length - 1];
            const hex = delayColor(r.travelS, r.delayS);
            const label = end ? { text: this.etaText(this.now()), lat: end[0], lon: end[1], hex: hex } : null;
            const sections = this.shownSections().filter((s) => s.points.length > 1).map((s) => ({
                name: 'traffic ' + (SEG_NAME[s.m] || 'unknown'), hex: segColor(s.m), points: s.points }));
            if (!sections.length) sections.push({ name: 'traffic route', hex: hex, points: pts });
            // DIAGNOSTIC (0.6.55): true = draw the whole route as one thick red line, ignoring traffic colours
            // DIAGNOSTIC (0.6.62): the red line is moved DIAG_OFFSET degrees east, off the stock route line
            const diagPts = pts.map((p) => [p[0], p[1] + DIAG_OFFSET]);
            d.writeKml(buildKml(DIAG_RED ? [{ name: 'DIAG red', hex: '#ff0000', points: diagPts }] : sections, label));
            this.lastLabel = label ? label.text : '';
            const reply = await d.callKml('shareKMLContent', { kmlContentFullFilePaths: [d.kmlPath] });
            const fresh = (reply && reply.kmlContentHandles) || [];
            this.note('KML share reply: ' + JSON.stringify(reply || {}).slice(0, 200));
            this.stats.kmlOk++;
            if (this.route !== r) { await this.revoke(fresh); return; }   // released while sharing
            // a handle the car hands out again (same number) is still in use: only the handles no longer shown are revoked
            const old = (this.handles || []).filter((h) => fresh.indexOf(h) < 0);
            this.note('KML handles: new ' + JSON.stringify(fresh) + ', old ' + JSON.stringify(this.handles || []));
            this.handles = fresh;
            await this.show(fresh);
            await this.revoke(old);
        } catch (e) {
            this.stats.kmlFail++;
            this.note('KML share FAILED: ' + (e && e.message ? e.message : e));
        }
    }
}

module.exports = { TrafficController, delayColor, REFRESH_MS };
