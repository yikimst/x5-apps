'use strict';
/**
 * Stalk probe (stalk_probe) 0.1.0 - a test, not a feature.
 *
 * Logs every change of the left steering-column lever signals (de.bmw.body.Light: IndicatorSteeringColumn,
 * IndicatorSteeringColumnComplete, StatusFunctionsIndicators), with the raw operationColumnStalks byte in
 * decimal, hex and binary, so a press of the BC button can be matched to the bits that change.
 *
 * The screen's Mark button logs "MARK" with the time: press it at the moment of each test press, so the
 * QR log lines can be lined up with the button presses.
 * Node 8 syntax only. ASCII text only.
 */
const mgu = require('./kit/mgu');

const IF = 'de.bmw.body.Light';
const FIELDS = ['IndicatorSteeringColumn', 'IndicatorSteeringColumnComplete', 'StatusFunctionsIndicators'];
const W = 1600, H = 520;
const KEEP = 8;

const first = (v) => (Array.isArray(v) ? v[0] : v) || {};
const bin = (n) => ('00000000' + n.toString(2)).slice(-8);

mgu.run({
    async start(ctx) {
        const { ui, signals, log } = ctx;
        const t0 = Date.now();
        const sec = () => ((Date.now() - t0) / 1000).toFixed(1) + ' s';
        const last = {};
        const recent = [];
        let changes = 0;

        function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            cv.text('STALK PROBE', 48, 52, 30, t.text, { font: 'bold', spacing: 2 });
            cv.text('test only: press BC, then Mark', 1552, 52, 22, t.dim, { align: 'right' });
            cv.fillRect(48, 78, 1504, 2, t.track);
            cv.text('changes ' + changes, 48, 116, 24, t.dim);
            recent.forEach((r, i) => cv.text(r, 48, 160 + i * 40, 26, t.text));
            return ui.image('MAIN_GFX', cv);
        }

        function note(name, v) {
            const s = JSON.stringify(v);
            if (last[name] === s) return;
            last[name] = s;
            changes++;
            const b = typeof v.operationColumnStalks === 'number' ? v.operationColumnStalks : null;
            const stalks = b === null ? '' : ' stalks=' + b + ' 0x' + b.toString(16) + ' ' + bin(b);
            const line = sec() + ' ' + name + ' ' + s + stalks;
            log.info('stalk ' + line);
            recent.unshift(line.length > 90 ? line.slice(0, 90) : line);
            if (recent.length > KEEP) recent.length = KEEP;
        }

        FIELDS.forEach((name) => {
            signals.watch(IF, '1', { [name]: (v) => note(name, first(v)) }, log)
                .then(() => log.info('subscribed ' + name))
                .catch((e) => log.warn(name + ': ' + (e && e.message || e)));
        });

        ui.onClick('BTN_ACTION', () => {
            log.info('MARK ' + sec());
            recent.unshift('MARK ' + sec());
            if (recent.length > KEEP) recent.length = KEEP;
        });
        ctx.loop('MAIN', 1, render);
        log.info('stalk probe started');
    },
});
