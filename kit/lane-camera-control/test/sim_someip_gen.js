'use strict';
// the manifest rule (build.py manifest_for) and the file names, with a stub generator in place of the firmware's
const fs = require('fs'), path = require('path'), os = require('os');
const { manifestFor, generate } = require('../someip_gen.js');
let fails = 0;
function check(name, ok, info) { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(info))); if (!ok) fails++; }

const app = { signals: {
    'de.bmw.infotainment.vehicle.Vehicle2': { _instances: '1', statusCarSpeed2: 'rs' },
    'de.bmw.body.Light': { _instances: '1', IndicatorSteeringColumn: 's' },
    'de.bmw.environmentalmodel.Lanes': { _instances: '1', _broadcasts: ['LaneChange', 'LanesDetection'] },
    'x.Plain': '*' } };
const m = manifestFor(app).proxies;
check('instances and attributes', m['de.bmw.infotainment.vehicle.Vehicle2'].instances === '1' && m['de.bmw.infotainment.vehicle.Vehicle2'].attributes.statusCarSpeed2 === 'rs', m);
check('underscore fields are not attributes', !('_instances' in m['de.bmw.body.Light'].attributes), m);
check('broadcasts go to broadcasts', m['de.bmw.environmentalmodel.Lanes'].broadcasts.length === 2 && !m['de.bmw.environmentalmodel.Lanes'].attributes, m);
check('a bare entry is "*"', m['x.Plain'] === '*', m);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'someipgen-'));
fs.writeFileSync(path.join(T, 'cat.json'), '{}');
fs.writeFileSync(path.join(T, 'app.json'), JSON.stringify(app));
fs.writeFileSync(path.join(T, 'stub.js'), "exports.load = () => ({ generate: (db, man) => { const o = {}; for (const k of Object.keys(man.proxies)) o[k] = { name: k }; return o; } });");
const out = path.join(T, 'someipInterfaces');
const n = generate(path.join(T, 'cat.json'), path.join(T, 'app.json'), out, path.join(T, 'stub.js'));
check('one file per interface', n === 4 && fs.existsSync(path.join(out, 'de_bmw_body_Light.json')), { n, files: fs.readdirSync(out) });
check('file content is the generator output', JSON.parse(fs.readFileSync(path.join(out, 'de_bmw_body_Light.json'), 'utf8')).name === 'de.bmw.body.Light', 'content');
fs.rmSync(T, { recursive: true, force: true });
console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
