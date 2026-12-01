'use strict';
/**
 * tomtom.js - the TomTom Routing API (calculateRoute v1) through the car's DUMM (README 8-1).
 *
 *   buildRouteUrl({lat, lon}, {lat, lon}, key) -> URL (traffic on, fastest route)
 *   redact(url)                                 -> the URL with the key hidden (for the log)
 *   requestRoute(callDumm, url)                 -> parsed route (route.js parseRoute); throws on any failure
 *
 * DUMM.sendHTTPRequest takes the request and returns the status and the body (at most ~64 KB; a route with
 * very many points would be cut and fail to parse). Node 8 syntax only.
 */
const { parseRoute } = require('./route');

const ROUTE_BASE = 'https://api.tomtom.com/routing/1/calculateRoute/';
const HTTP_GET = 'GET';        // DUMM httpMethod is a string on the head unit (a number is refused: "Not a string")

const fmt = (p) => Number(p.lat).toFixed(6) + ',' + Number(p.lon).toFixed(6);

function buildRouteUrl(origin, dest, key, opts) {
    const o = opts || {};
    const via = (o.via || []).map((p) => fmt(p)).join(':');
    return ROUTE_BASE + fmt(origin) + ':' + (via ? via + ':' : '') + fmt(dest) + '/json?key=' + encodeURIComponent(key) +
        '&traffic=true&sectionType=traffic&routeType=' + (o.routeType || 'fastest') + '&instructionsType=text&language=en-GB';
}

function redact(url) {
    return String(url).replace(/key=[^&]*/, 'key=***');
}

async function requestRoute(callDumm, url, timeoutMs) {
    const reply = await callDumm('sendHTTPRequest', {
        requestParameter: { appName: 'traffic_guidance', url: url, httpMethod: HTTP_GET, httpHeader: [], options: new Map(), b2vMode: false, urlParam: new Map() },  // DUMM maps: a Map, not {} ("Not a map")
    }, timeoutMs || 15000);
    const rp = (reply && reply.responseParameter) || {};
    if (rp.errorCode !== undefined && rp.errorCode !== 0 && rp.errorCode !== 'NO_ERROR') {
        // say which HTTP code came back (the transfer itself worked): the log shows it, the key is never in it
        const body = String(reply.responseBody || '').slice(0, 120).replace(/key=[^&\s"]*/g, 'key=***');
        throw new Error('transfer error ' + rp.errorCode + ' http ' + rp.httpResponseCode + (body ? ' body ' + body : ''));
    }
    if (rp.httpResponseCode !== 200) {
        const err = new Error('http ' + rp.httpResponseCode);
        err.http = rp.httpResponseCode;
        throw err;
    }
    let body;
    try { body = JSON.parse(reply.responseBody); } catch (e) { throw new Error('answer is not JSON (cut off?)'); }
    return parseRoute(body);
}

module.exports = { buildRouteUrl, redact, requestRoute };
