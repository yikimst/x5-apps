'use strict';
/**
 * someip_gen.js (0.1.37): the SOME/IP configs the signal library reads (someipInterfaces/<iface>.json), made from the
 * unit's catalog the way RideAni's daemon makes them (kit/rideani-d anid.js --someip-gen, and build.py's manifest_for()
 * for an app's "signals"). The generator is BMW's IFConfigGenerator, loaded from the firmware by oapgen.js.
 *
 *   node someip_gen.js <someip-interfaces.json> <app.json> <outDir> [oapgen.js]
 *
 * Node 22 on the car (jap-node22). Writes one file per interface, the name with dots as underscores.
 */
const fs = require('fs');
const path = require('path');

// build.py manifest_for(): an interface's entry from the app's "signals" (fields, _instances, _methods, _broadcasts)
function manifestFor(app) {
    const proxies = {};
    const signals = app.signals || {};
    for (const iface of Object.keys(signals)) {
        const f = signals[iface];
        if (!f || typeof f !== 'object') { proxies[iface] = '*'; continue; }
        const entry = { instances: f._instances || '1' };
        const attrs = {};
        for (const k of Object.keys(f)) if (!k.startsWith('_')) attrs[k] = f[k];
        if (Object.keys(attrs).length) entry.attributes = attrs;
        if (f._methods) entry.methods = f._methods;
        if (f._broadcasts) entry.broadcasts = f._broadcasts;
        proxies[iface] = entry;
    }
    return { proxies };
}

function generate(catalogPath, appPath, outDir, oapgenPath) {
    const db = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const app = JSON.parse(fs.readFileSync(appPath, 'utf8'));
    const ifs = require(oapgenPath || path.join(__dirname, 'oapgen.js')).load('IFConfigGenerator').generate(db, manifestFor(app));
    fs.mkdirSync(outDir, { recursive: true });
    let n = 0;
    for (const id of Object.keys(ifs)) {
        if (!ifs[id]) continue;
        fs.writeFileSync(path.join(outDir, id.replace(/\./g, '_') + '.json'), JSON.stringify(ifs[id]));
        n++;
    }
    return n;
}

module.exports = { manifestFor, generate };

if (require.main === module) {
    const [catalog, app, out, og] = process.argv.slice(2);
    if (!catalog || !app || !out) { console.error('usage: node someip_gen.js <catalog> <app.json> <outDir> [oapgen.js]'); process.exit(2); }
    console.log('someip configs: ' + generate(catalog, app, out, og) + ' written to ' + out);
}
