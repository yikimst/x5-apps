'use strict';
// Run: node tests/traffic_guidance/kml.test.js   (from idrive7-apps)
const assert = require('assert');
const path = require('path');
const kml = require(process.env.KML_MODULE || path.join(__dirname, '..', '..', 'apps', 'traffic_guidance', 'kml.js'));

// colour order: rrggbb -> aabbggrr
assert.strictEqual(kml.kmlColor('#2ecc71'), 'ff71cc2e');
assert.strictEqual(kml.kmlColor('e74c3c'), 'ff3c4ce7');
assert.throws(() => kml.kmlColor('#12345'));

// two sections drawn, a one-point section and an invalid point dropped
const doc = kml.buildKml([
    { name: 'Teheran-ro & A<B', hex: '#e74c3c', points: [[37.5, 127.03], [37.51, 127.04]] },
    { name: 'short', hex: '#2ecc71', points: [[37.5, 127.03]] },
    { name: 'bad', hex: '#f1c40f', points: [[37.5, 127.03], [200, 0], [37.52, 127.05]] },
]);
const marks = doc.match(/<Placemark>/g) || [];
assert.strictEqual(marks.length, 2, 'two placemarks');
assert.ok(doc.indexOf('Teheran-ro &amp; A&lt;B') >= 0, 'name escaped');
assert.ok(doc.indexOf('<coordinates>127.03,37.5,0 127.04,37.51,0</coordinates>') >= 0, 'lon,lat order');
assert.ok(doc.indexOf('<width>7</width>') >= 0, 'width');
assert.ok(doc.indexOf('<color>ff3c4ce7</color>') >= 0, 'section colour');
assert.ok(doc.indexOf('bad') >= 0 && doc.indexOf('127.05,37.52') >= 0, 'bad point dropped, rest kept');
assert.ok(doc.indexOf('127.05,37.52') >= 0 && doc.indexOf('200') < 0, 'out-of-range point not written');
// empty input is still a valid document
assert.ok(kml.buildKml([]).indexOf('<Document></Document>') >= 0);
console.log('kml tests passed');
