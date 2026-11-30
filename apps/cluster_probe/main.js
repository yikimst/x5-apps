'use strict';
/**
 * Cluster probe (cluster_probe) 0.1.2 - a test, not a feature.
 *
 * Shows a labelled grid on the instrument cluster's panel (cluster-render, target 'panel') for 20 s, so the
 * free area on the right can be found in a photo. Only while parked: the grid is not shown while the car moves.
 * The picture is plain lines and digits (no shaders: README of redline explains why).
 *
 * ASSUMED panel size 1920 x 720 (the renderer size in the head unit's logs); the grid labels show the real
 * coordinates, so a different size shows up as labels that do not reach the edge.
 * Node 8 syntax only. ASCII text only.
 */
const mgu = require('./kit/mgu');
const Parked = require('./kit/parked');
const { ClusterRender } = require('./cluster_render_client.js');

const PW = 1920, PH = 720;
const SHOW_MS = 20000;
const W = 1600, H = 520;

// 3 x 5 digit font
const FONT = {
    '0': ['111', '101', '101', '101', '111'], '1': ['010', '110', '010', '010', '111'],
    '2': ['111', '001', '111', '100', '111'], '3': ['111', '001', '111', '001', '111'],
    '4': ['101', '101', '111', '001', '001'], '5': ['111', '100', '111', '001', '111'],
    '6': ['111', '100', '111', '101', '111'], '7': ['111', '001', '010', '010', '010'],
    '8': ['111', '101', '111', '101', '111'], '9': ['111', '101', '111', '001', '111'],
};

/** RGBA picture of the panel: yellow grid every 100 px (brighter every 200 px), a red frame, numbers every 200 px. */
function gridImage() {
    const buf = Buffer.alloc(PW * PH * 4);
    const put = (x, y, r, g, b, a) => {
        if (x < 0 || y < 0 || x >= PW || y >= PH) return;
        const i = (y * PW + x) * 4;
        buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
    };
    for (let x = 0; x < PW; x += 100) {
        const a = x % 200 === 0 ? 255 : 110;
        for (let y = 0; y < PH; y++) put(x, y, 255, 214, 0, a);
    }
    for (let y = 0; y < PH; y += 100) {
        const a = y % 200 === 0 ? 255 : 110;
        for (let x = 0; x < PW; x++) put(x, y, 255, 214, 0, a);
    }
    for (let x = 0; x < PW; x++) { put(x, 0, 230, 40, 40, 255); put(x, PH - 1, 230, 40, 40, 255); }
    for (let y = 0; y < PH; y++) { put(0, y, 230, 40, 40, 255); put(PW - 1, y, 230, 40, 40, 255); }
    // label: black box, white digits 6 px per dot (about 18 x 30 px per digit), so it reads on the yellow grid
    const number = (n, x0, y0) => {
        const scale = 6, str = String(n), boxW = str.length * 4 * scale + 12, boxH = 5 * scale + 12;
        for (let y = y0 - 6; y < y0 - 6 + boxH; y++) for (let x = x0 - 6; x < x0 - 6 + boxW; x++) put(x, y, 0, 0, 0, 255);
        str.split('').forEach((ch, k) => {
            FONT[ch].forEach((row, ry) => row.split('').forEach((bit, rx) => {
                if (bit !== '1') return;
                for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
                    put(x0 + (k * 4 + rx) * scale + dx, y0 + ry * scale + dy, 255, 255, 255, 255);
                }
            }));
        });
    };
    for (let x = 200; x < PW; x += 200) number(x, x + 10, 40);
    for (let y = 200; y < PH; y += 200) number(y, 40, y + 10);
    // candidate box for the ETA text (as drawn in the user's photo): x 460..860, y 120..320; magenta outline 6 px
    const BX = 460, BY = 120, BW = 400, BH = 200, T = 6;
    for (let y = BY; y < BY + BH; y++) for (let x = BX; x < BX + BW; x++) {
        if (x < BX + T || x >= BX + BW - T || y < BY + T || y >= BY + BH - T) put(x, y, 255, 0, 255, 255);
    }
    return buf;
}

mgu.run({
    async start(ctx) {
        const { ui, log } = ctx;
        const parked = Parked.watch(ctx, log);
        const cr = new ClusterRender('traffic_probe');
        let ready = false, ref = null, hideTimer = null, lastNote = '';

        function note(s) {
            lastNote = s;
            log.info(s);
        }

        cr.on('ready', () => { ready = true; note('cluster-render ready'); });
        cr.on('layer', (r, state, reason) => note('layer ' + state + (reason ? ' (' + reason + ')' : '')));
        cr.on('target', (name, state, holder, reason) => note('target ' + name + ' ' + state + (reason ? ' (' + reason + ')' : '')));
        cr.on('budget', (capKb, maxKb, reason) => note('budget ' + capKb + '/' + maxKb + ' KB/s ' + (reason || '')));
        cr.connect();

        function hide() {
            hideTimer = null;
            if (ref) cr.set(ref, { visible: false });
            note('grid hidden');
            render();
        }

        function showGrid() {
            if (parked.moving()) { note('not shown: the car is moving'); return render(); }
            if (!ref) {
                ref = cr.image({ target: 'panel', klass: 'overlay', x: 0, y: 0, w: PW, h: PH, iw: PW, ih: PH });
                if (!ref) { note('image not made (size refused)'); return render(); }
                cr.pixels(ref, null, gridImage());
            } else {
                cr.set(ref, { visible: true });
            }
            if (hideTimer) clearTimeout(hideTimer);
            hideTimer = setTimeout(hide, SHOW_MS);
            note('grid shown for ' + SHOW_MS / 1000 + ' s');
            return render();
        }

        function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            cv.text('CLUSTER PROBE', 48, 52, 30, t.text, { font: 'bold', spacing: 2 });
            cv.text('test only, parked', 1552, 52, 22, t.dim, { align: 'right' });
            cv.fillRect(48, 78, 1504, 2, t.track);
            const sp = parked.speed();
            const rows = [
                ['Cluster renderer', ready ? 'connected' : 'not connected (is Cluster renderer installed?)'],
                ['Car', parked.moving() ? 'moving: grid is not shown' : (sp === null ? 'no speed signal (bench)' : 'parked, ' + sp.toFixed(0) + ' km/h')],
                ['Grid', hideTimer ? 'shown' : 'hidden'],
                ['Last', lastNote || '-'],
            ];
            rows.forEach((row, i) => {
                const y = 132 + i * 60;
                cv.text(row[0], 48, y, 24, t.dim);
                cv.text(row[1], 400, y, 26, t.text);
            });
            cv.text('Panel assumed 1920 x 720: the labels on the grid show the real coordinates.', 48, 480, 20, t.dim);
            return ui.image('MAIN_GFX', cv);
        }

        ui.onClick('BTN_ACTION', () => showGrid());
        ctx.loop('MAIN', 1, render);
        render();
    },
});
