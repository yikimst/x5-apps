'use strict';
// kml-pretty.js: the KML page's indented lines and wrapping
const assert = require('assert');
const { prettyXml, wrapRows } = require('../../apps/traffic_guidance/kml-pretty.js');

const xml = '<?xml version="1.0"?><kml><Document><Placemark><name>a</name><Style><LineStyle><color>ff0000ff</color></LineStyle></Style>' +
    '<LineString><coordinates>127,37.5,0 127.1,37.6,0</coordinates></LineString></Placemark></Document></kml>';
const lines = prettyXml(xml);
assert.deepStrictEqual(lines, [
    '<?xml version="1.0"?>',
    '<kml>',
    '  <Document>',
    '    <Placemark>',
    '      <name>a</name>',
    '      <Style>',
    '        <LineStyle>',
    '          <color>ff0000ff</color>',
    '        </LineStyle>',
    '      </Style>',
    '      <LineString>',
    '        <coordinates>127,37.5,0 127.1,37.6,0</coordinates>',
    '      </LineString>',
    '    </Placemark>',
    '  </Document>',
    '</kml>',
]);
// self-closing tags do not change the depth
assert.deepStrictEqual(prettyXml('<a><b/><c>1</c></a>'), ['<a>', '  <b/>', '  <c>1</c>', '</a>']);
// wrapping: long lines are cut, continuations indented, nothing lost
const rows = wrapRows(['x'.repeat(50)], 30);
assert.strictEqual(rows.join('').replace(/ /g, '').length, 50);
assert.ok(rows.every((r) => r.length <= 30));
assert.deepStrictEqual(wrapRows([], 30), []);
console.log('kml_pretty ok');
