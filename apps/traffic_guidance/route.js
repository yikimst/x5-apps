'use strict';
/**
 * route.js - the TomTom Routing API answer (calculateRoute, v1) and the route-deviation check (README 8-2).
 *
 *   parseRoute(json)  -> { lengthM, travelS, delayS, trafficLengthM, arrival, points, refPoints }
 *       points     every point of the route, for drawing (README 7-1)
 *       refPoints  the points of the car sections only: the reference line for deviation. The connector sections
 *                  (travelMode "other", from a start point that is not on a road to the road) are left out, or the
 *                  first ~60 m would count as a deviation.
 *   distanceToPolylineM(lat, lon, points)   metres from a GPS fix to the nearest part of the line (flat approximation,
 *                  fine for a few km)
 *   new Deviation({ thresholdM, need, minIntervalMs })
 *       .update(distanceM, nowMs) -> true when a re-route request should go out
 *       thresholdM 50, need 3 fixes in a row, minIntervalMs 60000 (defaults, README 8-2)
 *
 * Node 8 syntax only.
 */

const EARTH_M = 6371000;
const RAD = Math.PI / 180;

/** A route answer -> the numbers the app uses. Throws when there is no route in the answer. */
// one turn-by-turn instruction (instructionsType=text): where along the route it is, and its plain message
function instructionStep(i) {
    if (!i || typeof i.routeOffsetInMeters !== 'number') return null;
    const text = String(i.message || '').trim();
    if (!text) return null;
    return { at: i.routeOffsetInMeters, travelS: typeof i.travelTimeInSeconds === 'number' ? i.travelTimeInSeconds : null,
        text: text, type: i.instructionType || '' };
}

function parseRoute(json) {
    const r = json && json.routes && json.routes[0];
    if (!r || !r.summary) throw new Error('route: no route in the answer');
    const s = r.summary;
    if (typeof s.lengthInMeters !== 'number' || typeof s.travelTimeInSeconds !== 'number') {
        throw new Error('route: summary incomplete');
    }
    const points = [];
    (r.legs || []).forEach((leg) => (leg.points || []).forEach((p) => points.push([p.latitude, p.longitude])));
    const carIndex = {};
    (r.sections || []).forEach((sec) => {
        if (sec.travelMode !== 'car') return;
        for (let i = sec.startPointIndex; i <= sec.endPointIndex && i < points.length; i++) carIndex[i] = true;
    });
    const hasCar = Object.keys(carIndex).length > 0;
    const refPoints = points.filter((p, i) => (hasCar ? carIndex[i] === true : true));
    if (!points.length) throw new Error('route: no points');
    // one leg per stretch between stopovers, with its own totals; without leg summaries the route is one leg
    // the traffic magnitude of every point: null = no traffic section there, else TomTom's magnitudeOfDelay
    // (0 unknown, 1 minor, 2 moderate, 3 major, 4 undefined / closed)
    const mags = points.map(() => null);
    (r.sections || []).forEach((sec) => {
        if (String(sec.sectionType || '').toUpperCase() !== 'TRAFFIC') return;
        const m = typeof sec.magnitudeOfDelay === 'number' ? sec.magnitudeOfDelay : 0;
        for (let i = sec.startPointIndex; i <= sec.endPointIndex && i < points.length; i++) mags[i] = m;
    });
    const legs = [];
    let off = 0;
    (r.legs || []).forEach((leg) => {
        const lp = (leg.points || []).map((p) => [p.latitude, p.longitude]);
        const lref = [];
        lp.forEach((p, i) => { if (!hasCar || carIndex[off + i] === true) lref.push(p); });
        const ls = leg.summary;
        legs.push({ points: lp, refPoints: lref, mags: mags.slice(off, off + lp.length),
            travelS: ls ? ls.travelTimeInSeconds : null, delayS: ls ? (ls.trafficDelayInSeconds || 0) : null,
            lengthM: ls ? ls.lengthInMeters : null });
        off += lp.length;
    });
    const legsOk = legs.length > 0 && legs.every((l) => typeof l.travelS === 'number' && typeof l.lengthM === 'number');
    const oneLeg = [{ points: points, refPoints: refPoints, mags: mags, travelS: s.travelTimeInSeconds,
        delayS: s.trafficDelayInSeconds || 0, lengthM: s.lengthInMeters }];
    return {
        legs: legsOk ? legs : oneLeg,
        lengthM: s.lengthInMeters,
        travelS: s.travelTimeInSeconds,
        delayS: s.trafficDelayInSeconds || 0,
        trafficLengthM: s.trafficLengthInMeters || 0,
        arrival: s.arrivalTime || null,
        points: points,
        refPoints: refPoints,
        steps: ((r.guidance && r.guidance.instructions) || []).map(instructionStep).filter(Boolean),
    };
}

/**
 * Points with their traffic magnitudes -> drawn sections, one per run of equal magnitude. Each new section starts
 * with the previous point, so the lines join with no gap. Returns [{ m, points }]; m is -1 where TomTom has no
 * traffic section.
 */
function sectionsOf(points, mags) {
    const out = [];
    let cur = null;
    for (let i = 0; i < points.length; i++) {
        const m = mags[i] === null || mags[i] === undefined ? -1 : mags[i];
        if (!cur || cur.m !== m) {
            cur = { m: m, points: i > 0 ? [points[i - 1]] : [] };
            out.push(cur);
        }
        cur.points.push(points[i]);
    }
    return out;
}

/** Local flat coordinates (metres) around (lat0, lon0). */
function toXY(lat, lon, lat0, lon0) {
    return [(lon - lon0) * RAD * EARTH_M * Math.cos(lat0 * RAD), (lat - lat0) * RAD * EARTH_M];
}

/** Distance from point (0,0) to the segment a-b, in the same flat units. */
function segmentDistance(a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? (-(a[0]) * dx - (a[1]) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const x = a[0] + t * dx, y = a[1] + t * dy;
    return Math.sqrt(x * x + y * y);
}

/** Metres from the GPS fix (lat, lon) to the nearest part of the polyline (points: [[lat, lon], ...]). */
function distanceToPolylineM(lat, lon, points) {
    if (!points || points.length === 0) return Infinity;
    if (points.length === 1) {
        const p = toXY(points[0][0], points[0][1], lat, lon);
        return Math.sqrt(p[0] * p[0] + p[1] * p[1]);
    }
    let best = Infinity;
    let prev = toXY(points[0][0], points[0][1], lat, lon);
    for (let i = 1; i < points.length; i++) {
        const cur = toXY(points[i][0], points[i][1], lat, lon);
        const d = segmentDistance(prev, cur);
        if (d < best) best = d;
        prev = cur;
    }
    return best;
}

/**
 * The reference line converted once to flat metres around its first point. distanceToProjectedM gives the same
 * answer as distanceToPolylineM, without the trigonometry per point on every GPS fix.
 */
function projectPolyline(points) {
    if (!points || points.length === 0) return null;
    const lat0 = points[0][0], lon0 = points[0][1];
    const k = RAD * EARTH_M;
    const cos = Math.cos(lat0 * RAD) * k;
    const xy = new Float64Array(points.length * 2);
    for (let i = 0; i < points.length; i++) {
        xy[2 * i] = (points[i][1] - lon0) * cos;
        xy[2 * i + 1] = (points[i][0] - lat0) * k;
    }
    return { lat0: lat0, lon0: lon0, cos: cos, k: k, xy: xy, n: points.length };
}

/** Metres from a GPS fix to a line made by projectPolyline. */
function distanceToProjectedM(lat, lon, proj) {
    if (!proj || proj.n === 0) return Infinity;
    const x = (lon - proj.lon0) * proj.cos, y = (lat - proj.lat0) * proj.k;
    const xy = proj.xy;
    if (proj.n === 1) return Math.sqrt((xy[0] - x) * (xy[0] - x) + (xy[1] - y) * (xy[1] - y));
    let best = Infinity;
    for (let i = 1; i < proj.n; i++) {
        const ax = xy[2 * (i - 1)] - x, ay = xy[2 * (i - 1) + 1] - y;
        const dx = xy[2 * i] - x - ax, dy = xy[2 * i + 1] - y - ay;
        const len2 = dx * dx + dy * dy;
        let t = len2 > 0 ? (-ax * dx - ay * dy) / len2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        const px = ax + t * dx, py = ay + t * dy;
        const d = Math.sqrt(px * px + py * py);
        if (d < best) best = d;
    }
    return best;
}

/**
 * Re-route decision: the fix must be off the route by more than thresholdM for `need` fixes in a row, and at least
 * minIntervalMs must have passed since the last request. An on-route fix resets the count.
 */
class Deviation {
    constructor(opts) {
        const o = opts || {};
        this.thresholdM = o.thresholdM || 50;
        this.need = o.need || 3;
        this.minIntervalMs = o.minIntervalMs || 60000;
        this.count = 0;
        this.lastRequestAt = -Infinity;
    }

    update(distanceM, nowMs) {
        if (!(distanceM > this.thresholdM)) {
            this.count = 0;
            return false;
        }
        this.count++;
        if (this.count >= this.need && nowMs - this.lastRequestAt >= this.minIntervalMs) {
            this.lastRequestAt = nowMs;
            this.count = 0;
            return true;
        }
        return false;
    }
}

module.exports = { sectionsOf, parseRoute, distanceToPolylineM, projectPolyline, distanceToProjectedM, Deviation };
