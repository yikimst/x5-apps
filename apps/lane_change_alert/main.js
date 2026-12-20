'use strict';
/**
 * Lane Change Alert (lane_change_alert) 0.1.139
 * 0.1.139: the daemon socket is /run/lane-camera-control/ui.sock (the lane-camera-control unit RuntimeDirectory, as rideani-d).
 * 0.1.138: the UI reads no car signal and drives no sidecar. The lane-camera-control daemon (kit/lane-camera-control) owns the car side:
 *       its state, log and heartbeat come over the unix socket (daemon_link.js), and the settings go to it as a snapshot
 *       on connect and as each change. The Status page, the Log page and the Lane Warning page draw that state.
 *       Removed: the car signal subscriptions, the sidecar sockets, the gong rule, the Test gong button, the drive log,
 *       the Live pages and the diagnostics.
 */
const mgu = require('./kit/mgu');
const fs = require('fs');
const path = require('path');
const G = require('./kit/gauges');
const { createLink } = require('./daemon_link.js');
const devlog = require('./dev_log.js');

// the daemon's UI socket (lane-camera-control daemon_main.js: SOCK, in the unit's RuntimeDirectory)
const DAEMON_SOCK = '/run/lane-camera-control/ui.sock';
// the settings the daemon keeps (settings.js KEYS); the UI sends these only
const SETTING_KEYS = ['speedThreshold', 'gateLane', 'warnSound', 'gongSound', 'sampleFps', 'detectRuntime', 'clearModel', 'resetStatus', 'sendLogs'];
const ONE_SHOT = ['clearModel', 'resetStatus', 'sendLogs'];
const APP_VERSION = '0.1.152';   // the version the developer log's report carries
// 0.1.144: the developer log's relay: the same server and token as rideani-d's (its library.js BUILT_IN); this app sends it
const LOG_SERVER = 'https://plx.idevglobal.biz';
const LOG_TOKEN = 'qwer1234';
const STALE_MS = 3000;          // no line from the daemon for this long: shown as not answering (it sends a heartbeat every 1 s)
const LOG_KEEP = 400;           // the daemon's log lines kept on the Log page
const W = 1600, H = 520;

const pad = (n) => (n < 10 ? '0' : '') + n;
// the log times are America/Los_Angeles (PST -08:00 / PDT -07:00 with US daylight saving)
function laRuleOffsetMin(t) {
    const y = new Date(t).getUTCFullYear();
    const nthSunday = (m, n) => { const dow = new Date(Date.UTC(y, m, 1)).getUTCDay(); return 1 + ((7 - dow) % 7) + (n - 1) * 7; };
    const dstStart = Date.UTC(y, 2, nthSunday(2, 2), 10);   // 02:00 PST = 10:00 UTC
    const dstEnd = Date.UTC(y, 10, nthSunday(10, 1), 9);    // 02:00 PDT = 09:00 UTC
    return t >= dstStart && t < dstEnd ? -7 * 60 : -8 * 60;
}
const laIso = (t) => {
    const off = laRuleOffsetMin(t);
    const a = Math.abs(off);
    return new Date(t + off * 60000).toISOString().replace('Z', (off < 0 ? '-' : '+') + pad(Math.floor(a / 60)) + ':' + pad(a % 60));
};
const hms = (t) => { const d = new Date(t + laRuleOffsetMin(t) * 60000); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()); };
const ago = (t, now) => (t ? Math.max(0, Math.round((now - t) / 1000)) + ' s ago' : 'never');
const trim = (s, n) => (String(s).length > n ? String(s).slice(0, n - 3) + '...' : String(s));

// Look of the Drive Recorder app (black, amber accent, underline tabs, rounded cards), as traffic_guidance.
const DR_STYLE = { bg: '#000000', card: '#16161b', track: '#2b2b33', text: '#ffffff', dim: '#9d9da6', accent: '#ffb000', sel: '#ffb000' };
function drTheme(base) { return Object.assign({}, base, DR_STYLE); }
// The page is drawn SHIFT_UP px higher: the title row is gone, so the rows start right under the tab bar.
const SHIFT_UP = 56;
const CARD_BOTTOM = 496;
function shifted(cv) {
    return new Proxy(cv, {
        get(t, k) {
            if (k === 'raw') return t;
            const v = t[k];
            if (typeof v !== 'function') return v;
            if (k === 'text') return (str, x, y, ...r) => t.text(str, x, y - SHIFT_UP, ...r);
            if (k === 'fillRect') return (x, y, w, h, c) => t.fillRect(x, y - SHIFT_UP, w, h, c);
            if (k === 'roundRect') return (x, y, w, h, r, c) => t.roundRect(x, y - SHIFT_UP, w, h, r, c);
            if (k === 'clip') return (x, y, w, h) => t.clip(x, y - SHIFT_UP, w, h);
            return v.bind(t);
        },
    });
}
function panel(cv, x, y, w) { cv.roundRect(x, y, w, CARD_BOTTOM + SHIFT_UP - y, 14, DR_STYLE.card); }

// ----- the Lane Warning drawing (a road in perspective; the lever side and the lane data come from the daemon) -----
const WARN_GREEN = '#33d17a', WARN_RED = '#ff3b30', WARN_DIM = '#3a3a44', WARN_YELLOW = '#ffd60a';
const VY = 110, YB = 440, YT = 170;
const roadX = (off, y) => 800 + off * (y - VY) / (YB - VY);
function wquad(cv, a, b, c) {
    cv.raw.quad([[roadX(a, YB), YB - SHIFT_UP], [roadX(b, YB), YB - SHIFT_UP], [roadX(b, YT), YT - SHIFT_UP], [roadX(a, YT), YT - SHIFT_UP]], c);
}
function wline(cv, off, wB, wT, c) {
    const N = 14;
    for (let i = 0; i < N; i++) {
        const y0 = YB - (YB - YT) * i / N, y1 = YB - (YB - YT) * (i + 1) / N;
        const w = wB + (wT - wB) * (i + 0.5) / N;
        cv.raw.line(roadX(off, y0), y0 - SHIFT_UP, roadX(off, y1), y1 - SHIFT_UP, w, c);
    }
}
// the arrow as two convex pieces (a shaft and a head): the GPU path cuts polygons itself
function arrowPoly(cv, cx, cy, dir, c) {
    const p = (dx, dy) => [cx + dir * dx, cy + dy - SHIFT_UP];
    cv.raw.fill([p(-60, -16), p(10, -16), p(10, 16), p(-60, 16)], c);
    cv.raw.fill([p(10, -44), p(60, 0), p(10, 44)], c);
}
function paintWarn(cv, t, inp) {
    const lever = inp.lever;
    const oncomingHere = lever === 'left' ? !!inp.ocl : (lever === 'right' ? !!inp.ocr : false);
    const state = !lever ? 'idle' : (oncomingHere ? 'oncoming' : (inp.warn ? 'warn' : 'clear'));
    const hot = state === 'warn' ? WARN_RED : (state === 'clear' ? WARN_GREEN : (state === 'oncoming' ? WARN_YELLOW : t.text));
    const tint = state === 'warn' ? '#3a1412' : (state === 'clear' ? '#0f2619' : (state === 'oncoming' ? '#2e2a0c' : null));
    const tgt = lever === 'left' ? [-520, -190] : (lever === 'right' ? [190, 520] : null);
    const lightL = inp.ocl ? WARN_YELLOW : (inp.pl >= 0.5 ? t.text : WARN_DIM), lightR = inp.ocr ? WARN_YELLOW : (inp.pr >= 0.5 ? t.text : WARN_DIM);
    wquad(cv, -520, 520, '#0d0d12');
    if (tgt && tint) wquad(cv, tgt[0], tgt[1], tint);
    wline(cv, -520, 9, 4, lever === 'left' ? hot : lightL);
    wline(cv, -190, 8, 3, lever === 'left' ? hot : t.text);
    wline(cv, 190, 8, 3, lever === 'right' ? hot : t.text);
    wline(cv, 520, 9, 4, lever === 'right' ? hot : lightR);
    if (tgt && state !== 'idle') {
        const mid = (tgt[0] + tgt[1]) / 2;
        arrowPoly(cv, roadX(mid, 215), 215, lever === 'left' ? -1 : 1, hot);
    }
    cv.roundRect(716, 344, 168, 96, 28, '#2b2b33');
    cv.roundRect(740, 356, 120, 36, 12, '#0b0b0e');
    cv.roundRect(724, 404, 40, 14, 6, '#ff3b30');
    cv.roundRect(836, 404, 40, 14, 6, '#ff3b30');
    const head = state === 'warn' ? 'WARNING: vehicle in the ' + lever.toUpperCase() + ' lane'
        : state === 'oncoming' ? 'Oncoming lane on the ' + lever.toUpperCase() + ': not checked'
        : state === 'clear' ? 'Clear to change ' + lever
        : 'No turn signal: lane change not requested';
    cv.text(head, 76, 150, 32, state === 'warn' ? WARN_RED : (state === 'clear' ? WARN_GREEN : (state === 'oncoming' ? WARN_YELLOW : t.text)), { font: 'bold' });
    cv.text('Red arrow = warning from lane-camera-control; green = clear (the daemon sends each change)', 76, 478, 22, t.dim);
    const n2 = (x) => (typeof x === 'number' ? x.toFixed(2) : '--');
    cv.text('Lane left p ' + n2(inp.pl) + ', right p ' + n2(inp.pr), 76, 506, 22, t.dim);
    return state;
}

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const startedAt = Date.now();

        // ----- the UI's own log file (connection and settings lines) -----
        const LOG_FILE = path.join(ctx.dataDir, 'lane_change_alert.log');
        const LOG_MAX = 512 * 1024;
        function fileLog(line) {
            try {
                let size = 0;
                try { size = fs.statSync(LOG_FILE).size; } catch (e) { size = 0; }
                if (size > LOG_MAX) { try { fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch (e) { /* keep going */ } }
                fs.appendFileSync(LOG_FILE, laIso(Date.now()) + ' ' + line + '\n');
            } catch (e) {
                log.warn('file log: ' + e);
            }
        }

        // ----- what the daemon sent (the newest state; the log lines of this screen) -----
        let st = null;                  // the daemon's last state message
        let stAt = 0;                   // when a line last came from the daemon
        let up = false;                 // the socket is connected
        const logs = [];                // { t, text } from the daemon's log lines
        let lastDrawAt = 0;
        let page = 0;
        let logY = 0, logDrag = null;   // 0.1.152: lines scrolled back from the newest; the drag in progress
        const PAGES = ['Status', 'Log', 'Lane Warning'];

        function tabs(cv, t) {
            if (!cv.chrome) return;
            G.frame(cv.raw || cv, t, PAGES, page, []);
        }

        function snapshot() {
            const out = {};
            for (const k of SETTING_KEYS) out[k] = settings.get(k);
            return out;
        }

        const daemonValue = {};   // the values the daemon sent back; a change to one of these is not sent again
        // ----- the developer log (0.1.144): sent from here; the daemon's lines came over the socket -----
        let reporting = false;
        function logLogsLine(text) {
            logs.push({ t: Date.now(), text });
            if (logs.length > LOG_KEEP) logs.shift();
            fileLog(text);
            render();
        }
        function sendReport(daemonLines, service) {
            if (reporting) { logLogsLine('developer log not sent: a report is already out'); return; }
            reporting = true;
            let body;
            try {
                body = devlog.buildReport({
                    app: APP_VERSION, service, osRelease: devlog.osRelease(), secrets: [LOG_TOKEN],
                    sections: [
                        { title: 'ui app log', lines: logs.map((l) => new Date(l.t).toISOString() + ' ' + l.text) },
                        { title: 'lane-camera-control daemon log', lines: daemonLines },
                    ],
                });
            } catch (e) { reporting = false; logLogsLine('developer log not sent: ' + e.message); return; }
            logLogsLine('developer log: sending ' + body.log.length + ' characters');
            devlog.postReport({ base: LOG_SERVER, token: LOG_TOKEN, body, lookup: devlog.leaseLookup(devlog.readLease()) })
                .then((r) => {
                    const a = devlog.answer(r);
                    if (a.ev === 'sent') logLogsLine('developer log sent, code ' + a.id);
                    else logLogsLine('developer log not sent: ' + a.msg + ' (relay ' + r.status + ')');
                }, (e) => {
                    logLogsLine('developer log not sent: ' + (/timeout|ECONN|ENOTFOUND|EAI_AGAIN|socket hang up/.test(e.message) ? 'offline' : 'failed') + ' (' + e.message + ')');
                })
                .then(() => { reporting = false; });
        }

        const link = createLink({
            socketPath: DAEMON_SOCK,
            onUp: () => {
                up = true;
                fileLog('daemon socket connected');
                link.send({ t: 'snapshot', settings: snapshot() });   // the settings go first (the daemon saves and applies them)
                render();
            },
            onDown: () => {
                up = false;
                fileLog('daemon socket down');
                render();
            },
            onMessage: (m) => {
                stAt = Date.now();
                if (m.t === 'state') { st = m; }
                else if (m.t === 'log') {
                    logs.push({ t: Date.now(), text: String(m.text) });
                    if (logs.length > LOG_KEEP) logs.shift();
                } else if (m.t === 'settings' && m.settings) {
                    // 0.1.142: the daemon's settings win; show them and do not send them back
                    for (const k of SETTING_KEYS) {
                        if (ONE_SHOT.indexOf(k) >= 0 || !(k in m.settings)) continue;
                        daemonValue[k] = m.settings[k];
                        settings.set(k, m.settings[k]);
                    }
                    render();
                } else if (m.t === 'logs' && m.ev === 'lines') {
                    sendReport(Array.isArray(m.lines) ? m.lines.map(String) : [], String(m.service || 'lane-camera-control'));
                } else if (m.t === 'logs') {
                    logLogsLine(m.ev === 'sent' ? 'developer log sent, code ' + m.id : 'developer log not sent: ' + m.msg);
                } else if (m.t === 'ack' && m.ok === false) {
                    fileLog('daemon refused ' + m.what + (m.key ? ' ' + m.key : ''));
                }
                // 'hb' only proves the link is alive (stAt is set above)
            },
        });

        // ----- buttons and settings -----
        ui.onClick('BTN_CLEAR_LOG', () => { logs.length = 0; logY = 0; fileLog('screen log cleared (the file log is kept)'); render(); });
        ui.onClick('BTN_SETTINGS', () => { render(); });
        settings.onChange((key) => {
            if (SETTING_KEYS.indexOf(key) < 0) return;
            const v = settings.get(key);
            if (key in daemonValue && daemonValue[key] === v) { delete daemonValue[key]; render(); return; }   // from the daemon, not a user change
            fileLog('setting ' + key + ' = ' + JSON.stringify(v));
            if (ONE_SHOT.indexOf(key) >= 0) {
                if (v === true) {
                    // sendLogs: the daemon answers with its lines ('logs' ev 'lines'); the report is sent from here
                    const sent = link.send({ t: 'set', key, value: true });   // the daemon applies it once and stores false
                    if (!sent) {
                        // no daemon: the UI's own log is still sent (the daemon's section says why it is missing)
                        fileLog(key + ': daemon not connected, sending the UI log only');
                        logs.push({ t: Date.now(), text: key + ': daemon not connected, sending the UI log only' });
                        sendReport(devlog.tailLines('/run/lane-camera-control/daemon.log', 300), 'lane-camera-control (daemon not connected)');
                    }
                    settings.set(key, false);
                }
            } else {
                link.send({ t: 'set', key, value: v });   // not sent while down: the snapshot on connect carries it
            }
            render();
        });
        ctx.onTab((i) => { page = i; render(); });
        // 0.1.152: the Log page scrolls by a drag (down = older lines), as before 0.1.29; the other pages take no touch
        const LOG_ROWS_TOUCH = 10, LOG_LINE_PX = 34;
        if (ctx.onTouch) ctx.onTouch((phase, x, y) => {
            if (page !== 1) return false;
            if (phase === 1) { logDrag = { y: y, start: logY }; return true; }
            if (phase === 2 && logDrag) {
                const max = Math.max(0, logs.length - LOG_ROWS_TOUCH);
                logY = Math.max(0, Math.min(max, logDrag.start + Math.round((y - logDrag.y) / LOG_LINE_PX)));
                render();
                return true;
            }
            if (phase === 3) logDrag = null;
            return true;
        });

        // ----- the screens -----
        function renderStatus(cv, t, now) {
            const s = st || {};
            const stale = !up || !stAt || now - stAt > STALE_MS;
            const link_ = !up ? 'not connected (retrying)' : (stale ? 'connected, no line for ' + Math.round((now - stAt) / 1000) + ' s' : 'connected, last line ' + ago(stAt, now));
            const sc = s.sidecar || null;
            const cam = s.camera || null;
            const camText = !cam ? 'not read yet' : ({
                na: 'na (not started)', err: 'error (join refused, retried)', wait: 'wait (joined, no packets yet)',
                ok: 'ok (receiving)', lost: 'lost (no packets, rejoining)', off: 'off (not used)',
            }[cam.status] || cam.status) + (cam.error ? '  |  ' + cam.error : '');
            const g = s.gong || { sent: 0, ok: 0, fail: 0 };
            const car = s.car || {};
            const reason = g.reason || '';
            const rows = [
                ['App', 'running, up ' + Math.round((now - startedAt) / 1000) + ' s'],
                ['Daemon', link_],
                ['Check', s.receive ? 'on' : 'off'],
                ['Turn side / warn', 'side ' + (s.side || '-') + ', turn ' + (s.lever || 'none') + ', warn ' + (s.warn ? 1 : 0)],
                ['Speed', typeof s.speed === 'number' ? s.speed.toFixed(1) + ' km/h' : 'na'],
                ['Sidecar', sc ? trim('state ' + sc.state + ', recv ' + sc.recv + ', map ' + sc.map + ', score ' + sc.score, 105) : 'no status'],
                ['Analysis', sc && sc.analysis ? trim(sc.analysis, 105) : '-'],
                ['Decoder, model', sc ? trim((sc.decoder || '-') + ', ' + (sc.model || '-'), 105) : '-'],
                ['AVI link', trim(camText, 130)],
                ['Gong requests', 'sent ' + (g.sent || 0) + ', accepted ' + (g.ok || 0) + ', refused ' + (g.fail || 0)],
                ['Last gong', g.last ? hms(g.lastAt || now) + '  ' + g.last + '  ' + (g.lastResult || '') + (g.lastMs >= 0 ? ' (' + g.lastMs + ' ms)' : '') : '-'],
                ['Reason', reason ? trim(reason, 110) : '-'],
                ['Car gong status', car.gongStatus ? car.gongStatus + ' events, last ' + (car.lastGongStatus || '') : 'none yet'],
            ];
            panel(cv, 48, 116, 1504);
            rows.forEach((row, i) => {
                const y = 156 + i * (rows.length > 10 ? 28 : 30);
                cv.text(row[0], 76, y, 20, t.dim);
                cv.text(trim(row[1], 120), 300, y, 22, t.text);
                if (i < rows.length - 1) cv.fillRect(76, y + 12, 1428, 1, t.track);
            });
            cv.text('Log file: ' + trim(LOG_FILE, 110), 76, 490, 20, t.dim);
            const last = logs[logs.length - 1];
            cv.text(last ? hms(last.t) + '  ' + trim(last.text, 110) : 'no daemon log yet', 76, 520, 20, t.dim);
        }

        // 0.1.151: the colour of an analysis line (restored from 0.1.130): rear WARN yellow, side WARN red,
        // other WARN red; all other lines the theme's text colour
        const LOG_RED = '#ff3b30', LOG_YELLOW = '#ffd60a';
        function logColor(l) {
            if (/ WARN, rear /.test(l)) return LOG_YELLOW;
            if (/ WARN, /.test(l)) return LOG_RED;
            return null;
        }
        function renderLog(cv, t) {
            panel(cv, 48, 116, 1504);
            const rows = 10;
            const n = logs.length;
            logY = Math.max(0, Math.min(Math.max(0, n - rows), logY));
            const end = n - logY, start = Math.max(0, end - rows);
            const newest = logs.slice(start, end).reverse();
            if (!logs.length) cv.text(up ? 'no daemon log yet' : 'not connected to lane-camera-control', 76, 160, 24, t.dim);
            newest.forEach((l, i) => {
                const y = 160 + i * 34;
                cv.text(hms(l.t), 76, y, 20, t.dim);
                cv.text(trim(l.text, 130), 230, y, 22, logColor(l.text) || t.text);
            });
            cv.text(logs.length + ' lines kept' + (logY ? ', rows ' + (start + 1) + '-' + end + ' (drag to scroll)' : ', newest first (drag down for older)') + '; Clear log empties this screen', 76, 506, 20, t.dim);
        }

        function renderWarn(cv, t) {
            panel(cv, 48, 116, 1504);
            const s = st || {};
            const lanes = s.lanes || {};
            const lever = s.lever === 'left' || s.lever === 'right' ? s.lever : null;
            const state = paintWarn(cv, t, {
                lever, warn: !!s.warn && s.side !== 'none',
                pl: lanes.pl, pr: lanes.pr, ocl: lanes.ocl, ocr: lanes.ocr,
            });
            cv.text('Daemon: ' + (up ? (s.side ? 'side ' + s.side : 'no side yet') : 'not connected'), 76, 532, 20, t.dim);
            void state;
        }

        // ----- drawing -----
        let lastFrame = null;
        function present(raw) {
            let now = null;
            if (raw && typeof raw.words === 'function') { const w = raw.words(); now = Buffer.from(w.buffer, w.byteOffset, w.byteLength); }
            else if (raw && raw.d) now = Buffer.from(raw.d.buffer, raw.d.byteOffset, raw.d.length);
            if (!now) return ui.image('MAIN_GFX', raw);
            if (lastFrame && Buffer.compare(lastFrame, now) === 0) return Promise.resolve();
            const snap = Buffer.from(now);
            return Promise.resolve(ui.image('MAIN_GFX', raw)).then(() => { lastFrame = snap; });
        }
        function render() {
            lastDrawAt = Date.now();
            const t = drTheme(ctx.theme());
            const cv = shifted(ctx.canvas(W, H).clear(t.bg));
            tabs(cv, t);
            if (page === 1) renderLog(cv, t);
            else if (page === 2) renderWarn(cv, t);
            else renderStatus(cv, t, Date.now());
            return present(cv.raw);
        }

        // 10 ticks a second; the Lane Warning page draws every 0.1 s, the others every 0.5 s (taps and tabs draw at once)
        ctx.loop('MAIN', 10, async () => {
            if (Date.now() - lastDrawAt < (page === 2 ? 100 : 500)) return;
            await render();
        });
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});
