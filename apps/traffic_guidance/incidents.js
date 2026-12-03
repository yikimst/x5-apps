'use strict';
/**
 * incidents.js - the TomTom Traffic Incident Details (v5) for the route: what happens on it, how far ahead.
 *
 *   incidentUrl(key, bbox)                 -> the request URL (bbox = [minLat, minLon, maxLat, maxLon] from the route)
 *   routeBox(points)                       -> that bbox, or null when the route is too long to ask for at once
 *   parseIncidents(json)                   -> [{ lat, lon, category, severity, delayS, lengthM, text }]
 *   onRoute(list, refPoints, maxM)         -> the incidents within maxM of the route, with along-route distance
 *   aheadM(points, lat, lon)               -> metres along the route from the start to the nearest point
 *
 * Node 8 syntax. The key goes only into the request URL; nothing here logs it.
 */
const { projectPolyline, distanceToProjectedM } = require('./route');

const BASE = 'https://api.tomtom.com/traffic/services/5/incidentDetails';
const MAX_SPAN_DEG = 0.6;      // a bigger box is refused: the route is too long for one request

// TomTom iconCategory codes (the names used when the incident has no text of its own)
const CATEGORY = { 0: 'Incident', 1: 'Accident', 2: 'Fog', 3: 'Hazard', 4: 'Rain', 5: 'Ice', 6: 'Jam',
    7: 'Lane closed', 8: 'Road closed', 9: 'Road works', 10: 'Wind', 11: 'Flooding', 14: 'Broken down' };

function incidentUrl(key, box) {
    const bbox = [box[1], box[0], box[3], box[2]].map((v) => v.toFixed(5)).join(',');   // minLon,minLat,maxLon,maxLat
    const fields = '{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,delay,length,from,to,events{description,iconCategory}}}}';
    return BASE + '?key=' + encodeURIComponent(key) + '&bbox=' + bbox + '&fields=' + encodeURIComponent(fields) +
        '&language=en-GB&timeValidityFilter=present';
}

function routeBox(points) {
    if (!points || points.length === 0) return null;
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    points.forEach((p) => {
        minLat = Math.min(minLat, p[0]); maxLat = Math.max(maxLat, p[0]);
        minLon = Math.min(minLon, p[1]); maxLon = Math.max(maxLon, p[1]);
    });
    if (maxLat - minLat > MAX_SPAN_DEG || maxLon - minLon > MAX_SPAN_DEG) return null;
    const pad = 0.005;   // a little beyond the route
    return [minLat - pad, minLon - pad, maxLat + pad, maxLon + pad];
}

// the car's text font has no umlauts: plain letters instead (Münchner -> Muenchner)
function plain(s) {
    return String(s).replace(/[äöüÄÖÜß]/g, (c) => ({ 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'Ä': 'Ae', 'Ö': 'Oe', 'Ü': 'Ue', 'ß': 'ss' })[c])
        .replace(/[^\x20-\x7e]/g, '?');
}

function parseIncidents(json) {
    const out = [];
    ((json && json.incidents) || []).forEach((inc) => {
        const g = inc.geometry || {}, p = inc.properties || {};
        const c = g.type === 'LineString' ? (g.coordinates || [])[0] : g.coordinates;
        if (!c || typeof c[0] !== 'number') return;
        const ev = (p.events || [])[0];
        const cat = plain((ev && ev.description) || CATEGORY[p.iconCategory] || 'Incident');
        out.push({
            lat: c[1], lon: c[0],
            category: cat,
            severity: typeof p.magnitudeOfDelay === 'number' ? p.magnitudeOfDelay : 0,   // 0 unknown, 1 minor, 2 moderate, 3 major, 4 undefined
            delayS: typeof p.delay === 'number' ? p.delay : 0,
            lengthM: typeof p.length === 'number' ? p.length : 0,
            text: plain([p.from, p.to].filter(Boolean).join(' - ')),
        });
    });
    return out;
}

/** metres along the polyline from its first point to the vertex nearest (lat, lon) */
function alongTableRaw(points) {
    const acc = new Float64Array(points.length);
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        const dy = (b[0] - a[0]) * 111320, dx = (b[1] - a[1]) * 111320 * Math.cos(a[0] * Math.PI / 180);
        acc[i] = acc[i - 1] + Math.sqrt(dx * dx + dy * dy);
    }
    return acc;
}
function nearestIndex(points, lat, lon) {
    let best = 0, bd = Infinity;
    const c = Math.cos(lat * Math.PI / 180);
    for (let i = 0; i < points.length; i++) {
        const dy = (points[i][0] - lat) * 111320, dx = (points[i][1] - lon) * 111320 * c;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = i; }
    }
    return best;
}

/** the incidents within maxM of the route, each with lengthAheadM = metres along the route from the start */
function onRoute(list, refPoints, maxM) {
    const proj = projectPolyline(refPoints);
    if (!proj) return [];
    const acc = alongTable(refPoints);
    const res = [];
    list.forEach((inc) => {
        if (distanceToProjectedM(inc.lat, inc.lon, proj) > maxM) return;
        const i = nearestIndex(refPoints, inc.lat, inc.lon);
        res.push(Object.assign({}, inc, { alongM: acc[i] }));
    });
    return res.sort((a, b) => a.alongM - b.alongM);
}

// the running distances of a polyline are the same for every fix: built once per points array
const ALONG_CACHE = new WeakMap();
function alongTable(points) {
    let t = ALONG_CACHE.get(points);
    if (!t) { t = alongTableRaw(points); ALONG_CACHE.set(points, t); }
    return t;
}
// the screen asks for the car's place several times a frame: the same fix and route give the same answer
let lastAhead = { points: null, lat: NaN, lon: NaN, v: 0 };
function aheadM(points, lat, lon) {
    if (!points || points.length === 0) return 0;
    if (lastAhead.points === points && lastAhead.lat === lat && lastAhead.lon === lon) return lastAhead.v;
    const v = alongTable(points)[nearestIndex(points, lat, lon)];
    lastAhead = { points: points, lat: lat, lon: lon, v: v };
    return v;
}

module.exports = { incidentUrl, routeBox, parseIncidents, onRoute, aheadM, plain, CATEGORY };
