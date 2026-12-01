'use strict';
/**
 * geocode.js - the address of a stopover: TomTom Search, reverse geocoding (HTTPS, through the uplink, like the route).
 *
 *   reverseUrl(key, lat, lon)  the request URL (the key is in it, and nowhere else)
 *   parseAddress(body)         the address text of the first answer, or null
 *   cacheKey(lat, lon)         one entry per place (about 1 m)
 */
const BASE = 'https://api.tomtom.com/search/2/reverseGeocode/';

function reverseUrl(key, lat, lon) {
    return BASE + Number(lat).toFixed(6) + ',' + Number(lon).toFixed(6) + '.json?key=' + encodeURIComponent(key);
}

function parseAddress(body) {
    let j = null;
    try { j = JSON.parse(body); } catch (e) { return null; }
    const a = j && Array.isArray(j.addresses) && j.addresses[0] && j.addresses[0].address;
    if (!a) return null;
    const text = a.freeformAddress || [a.streetName, a.municipality].filter(Boolean).join(', ');
    return text ? String(text) : null;
}

function cacheKey(lat, lon) {
    return Number(lat).toFixed(5) + ',' + Number(lon).toFixed(5);
}

module.exports = { reverseUrl, parseAddress, cacheKey, BASE };
