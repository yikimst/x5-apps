'use strict';
/**
 * Writes the iDrive 7 application.xml and uiDescription.json for traffic_guidance's
 * embed host (mgu-render draws the pages into LT_State_A4A_WelcomeApp, as the Store does).
 * Shape follows apps/robertn_store/tools/gen_rhmi.js (MIT-free copy of its helpers; GPL-3.0 as the copied kit).
 *
 *   node kit/store-gpu/traffic/gen_traffic_rhmi.js <outDir>
 *
 * States: 1  ST_OnlineApps_Traffic        the widget screen (shown while mgu-render is not there)
 *         54 ST_OnlineApps_TrafficEmbed1  the embed host: the page menu's proxies (one per page)
 */
const fs = require('fs');
const path = require('path');

const PAGES = ['Summary', 'Routes', 'Events', 'Status', 'Log'];
const WIDGET = {
    state: 'LT_State_Wide',
    button: (c) => ({ type: 'button', widget: 'LT_Button_1Row', cells: { Text: c.text } }),
    label: (c) => ({ type: 'label', widget: 'LT_Label_1Row', cells: { Text: c.text } }),
};
const sid = (words) => `SID_TRAFFIC_${words.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase().replace(/^_|_$/g, '')}`;
const words = (t) => (t ? { value: sid(t), type: 'StringId' } : { value: '', type: 'Text' });
const button = (id, name, text) => ({ id, kind: 'button', name, text, focusable: 3 });
const label = (id, name, text) => ({ id, kind: 'label', name, text: text || '', focusable: 0 });

const ROOT = { id: 1, name: 'ST_OnlineApps_Traffic', titleId: 60, title: 'Traffic ETA', parent: null, components: [
    label(70, 'trafficStatus', 'Traffic ETA runs on the screen'),
    button(71, 'trafficOpen', 'Open Traffic ETA'),
] };
const EMBED = { id: 54, name: 'ST_OnlineApps_TrafficEmbed1', titleId: 61, title: 'Traffic ETA', parent: null,
    widget: 'LT_State_A4A_WelcomeApp', components: PAGES.map((p, i) => button(1000 + i, `trafficEmbed1P${i}`, p)) };

function statesFor() { return [ROOT, EMBED]; }
function widgetOf(c) { return WIDGET[c.kind === 'button' ? 'button' : 'label'](c); }

function xml() {
    const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<application>'];
    statesFor().forEach((s) => {
        lines.push(`    <container id="${s.id}" type="state" widget="${s.widget || WIDGET.state}">`);
        if (s.parent) lines.push(`        <property id="9" value="${s.parent}"/>`);
        lines.push(`        <layoutGroup id="${100 + 2 * s.id}" name="Titlebar">`,
            `            <component id="${s.titleId}" type="title">`, '                <property id="2" value="1"/>', '            </component>',
            '        </layoutGroup>',
            `        <layoutGroup id="${101 + 2 * s.id}" name="List">`, '            <property id="3" value="1"/>');
        s.components.forEach((c) => {
            const w = widgetOf(c);
            lines.push(`            <component id="${c.id}" type="${w.type}"${w.widget ? ` widget="${w.widget}"` : ''}>`,
                `                <property id="2" value="1"/>`, `                <property id="3" value="${c.focusable}"/>`, '            </component>');
        });
        lines.push('        </layoutGroup>', '    </container>');
    });
    lines.push('</application>', '');
    return lines.join('\n');
}

function uiDescription() {
    const containers = {};
    statesFor().forEach((s) => {
        const components = { [s.titleId]: { type: 'title', name: `${s.name}_Title`, properties: { Visible: { value: 1, type: 'UInt' } }, rows: [{ Text: words(s.title) }] } };
        s.components.forEach((c) => {
            const w = widgetOf(c);
            const cells = {};
            Object.keys(w.cells).forEach((k) => { cells[k] = words(w.cells[k]); });
            components[c.id] = { type: w.type, name: c.name, properties: { Visible: { value: 1, type: 'UInt' }, Focusable: { value: c.focusable, type: 'UInt' } }, rows: [cells] };
        });
        containers[s.id] = { type: 'state', name: s.name, components };
    });
    return { schemaVersion: '1.3.0', containers };
}

function english() {
    const out = {};
    statesFor().forEach((s) => {
        [s.title].concat(s.components.map((c) => c.text)).filter(Boolean).forEach((t) => { out[sid(t)] = t; });
    });
    return out;
}

module.exports = { statesFor, xml, uiDescription, english, sid };

if (require.main === module) {
    const out = process.argv[2];
    if (!out) { console.error('usage: gen_traffic_rhmi.js <outDir>'); process.exit(2); }
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'application.xml'), xml());
    fs.writeFileSync(path.join(out, 'uiDescription.json'), JSON.stringify(uiDescription()) + '\n');
    fs.writeFileSync(path.join(out, 'en_GB.json'), JSON.stringify(english()) + '\n');
    console.log(`wrote ${out}: ${statesFor().length} states`);
}
