'use strict';
/**
 * kml.js - the KML document that MapKMLContent.shareKMLContent draws on the car's map (Phase 3).
 *
 *   buildKml([{ name, hex, points: [[lat, lon], ...] }, ...]) -> KML text
 *
 * One Placemark per traffic section: a LineString in its colour. KML colours are aabbggrr (not rrggbb).
 * The line is a little wider than BMW's own route line, so it covers it (README 7-1). Sections with fewer
 * than two valid points are left out. Node 8 syntax only.
 */

const LINE_WIDTH = 7;
const LAT_MAX = 90, LON_MAX = 180;

function kmlColor(hex) {
    const s = String(hex).replace('#', '');
    if (!/^[0-9a-fA-F]{6}$/.test(s)) throw new Error('kml: bad colour ' + hex);
    // rrggbb -> aabbggrr, opaque
    return 'ff' + s.slice(4, 6) + s.slice(2, 4) + s.slice(0, 2);
}

function xmlEscape(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function validPoint(p) {
    return Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number' &&
        isFinite(p[0]) && isFinite(p[1]) && Math.abs(p[0]) <= LAT_MAX && Math.abs(p[1]) <= LON_MAX;
}

/** Coordinates as KML wants them: lon,lat,altitude, separated by spaces. */
function coordinates(points) {
    return points.map((p) => p[1] + ',' + p[0] + ',0').join(' ');
}

function buildKml(sections, label) {
    const marks = [];
    let id = 0;
    (sections || []).forEach((sec) => {
        const pts = (sec.points || []).filter(validPoint);
        if (pts.length < 2) return;
        id++;
        marks.push(
            '<Placemark>' +
            '<name>' + xmlEscape(sec.name || ('section ' + id)) + '</name>' +
            '<visibility>1</visibility>' +
            '<Style><LineStyle><color>' + kmlColor(sec.hex) + '</color><width>' + LINE_WIDTH + '</width></LineStyle></Style>' +
            '<LineString><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><coordinates>' + coordinates(pts) + '</coordinates></LineString>' +
            '</Placemark>'
        );
    });
    // the ETA label: a Placemark at the end of the route, its name is the text in the traffic colour (never white: the map
    // showed white lines, 0.6.44); the pin icon is hidden
    if (label && label.text && validPoint([label.lat, label.lon])) {
        marks.push(
            '<Placemark>' +
            '<name>' + xmlEscape(label.text) + '</name>' +
            '<visibility>1</visibility>' +
            '<Style><IconStyle><scale>0</scale></IconStyle><LabelStyle><color>' + kmlColor(label.hex || '#f1c40f') + '</color><scale>1.4</scale></LabelStyle></Style>' +
            '<Point><altitudeMode>clampToGround</altitudeMode><coordinates>' + label.lon + ',' + label.lat + ',0</coordinates></Point>' +
            '</Placemark>'
        );
    }
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' + marks.join('') + '</Document></kml>\n';
}

module.exports = { buildKml, kmlColor, LINE_WIDTH };
