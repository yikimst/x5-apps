'use strict';
/**
 * RideAni - search and play videos through the car daemon rideani-d (anid.js, a root service), which
 * fetches them on the car itself, plays the sound through BMW's own media player (the car's audio source)
 * and decodes the picture (anidec) into
 * /dev/shm/mgu-video-rideani, which the renderer (mgu-render) draws in this app's layer (op 19).
 *
 * Screens (a TV-style dark look: YouTube's dark greys, neon pink and cyan, big 16:9 tiles):
 *   VIEW  (first) drawn page. Browsing: an icon rail on the left (Search, Home, Subscriptions,
 *         Watch later, Playlists; the page shown lit, a pink mark) and, right of it, rows of tiles: a 320 x 180
 *         thumb (its length in a pill), the title in up to two lines, "channel · 125K views · 1 day ago".
 *           home     shelves, each titled, turned sideways on their own: Continue watching, the account's
 *                    Home shelves (daemon `feed` shelves; an older daemon: its flat list as a grid), Watch later
 *           subs     the account's Subscriptions shelves (or the flat list as a grid)
 *           wl       a grid, four a row: Watch later
 *           results  the Search page (search.js): Type a search (parked only), Menu (the HMI menu), the recent
 *                    searches, Clear; then the last search's results, a grid
 *           pl       the account's playlists, a grid (the first video's picture, the video count); one opens as
 *           list     its videos, a grid (the controller pushed left at the rail: back to Playlists)
 *           library  (cap download) Continue watching and On this car: the downloads, played with no network
 *           Not signed in, on a feed page: the sign-in card, a QR code for google.com/device and the code to
 *           enter there (the daemon's TV device sign-in: it keeps the account, the app never sees a token).
 *           The page scrolls (a finger, the controller turned on the page); the controller pushed or turned onto
 *           a tile brings it into view (ctx.onPageFocus), the arrows at a shelf's edges turn it for a finger.
 *           Thumbs are asked only for the tiles drawn, and drawn from a pool of 56 picture ids.
 *           player   where the kit runs the screen: the video over the whole screen (no header, no bar), under
 *                    the overlay: back to the list and the title / channel (top), -10 s, play / pause,
 *                    +10 s (held: previous / next video) (middle), the progress bar with the times (bottom). A tap or the controller shows
 *                    it; it hides 4 s later while the picture plays (a tap beside the controls hides it at once);
 *                    preparing, paused, driving or no picture: it stays, with the "Preparing... N %" ring.
 *                    The controller pushed left goes back to the list (the HMI's BACK key closes the screen).
 *                    Where the HMI runs the screen: the video in a box under the header, over the HMI's bar.
 *         bar: none where the kit runs the screen (the rail and the overlay have its jobs; a "Playing" rail entry
 *         while something plays), so the pages reach the screen's bottom. Where the HMI runs the screen: all five
 *         (Play/Pause, -10 s, +10 s, the list / Now playing, Search), and the header has the page tabs (G.frame).
 *   MAIN  HMI menu (the Search page's Menu): the HMI's speller, Now playing, Results, Home, Subscriptions, Watch later, Playlists, recent
 *         searches / suggestions, then Sign in / Sign out (pressed twice), Send logs to the developer.
 *   logs  (a VIEW page) Send logs to the developer: from the menu or the player's error screen. Asks first (Send /
 *         Cancel; where the HMI runs the screen, the menu entry pressed again sends), then "Sending...", then the
 *         code the service's log relay answered (to quote in a GitHub issue) or why it was not sent.
 *   clock (a VIEW page) the wrong-clock warning: the service skips the certificate dates while the head unit's clock is
 *         wrong (hello's clock). Shown once an app session, the first time a page is drawn, until OK (or any page).
 *         The menu's info line keeps a short "Wrong clock" while it lasts.
 *
 * Video only while parked (kit parked.js), unless the "Video while driving" setting is on (for a car coded
 * for video in motion): driving off turns the picture off (daemon `video off`,
 * renderer DROP_VIDEO), the sound plays on; parked again, it comes back. The app stays ACTIVE
 * while hidden as long as sound plays (ctx.background), because closing the socket stops playback.
 * Never exits: every handler logs its errors.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const QR = require('./kit/qr');
const { t: translate, plural, dict, getLanguage } = require('./kit/i18n');   // one language: the build's (Korean)

// 0.1.51: subtitle text = white, with a black outline around it (8 offsets), so it reads on any picture
function subText(cv, t, x, y, size, font) {
    const d = Math.max(2, Math.round(size / 18));
    [[-d, 0], [d, 0], [0, -d], [0, d], [-d, -d], [d, -d], [-d, d], [d, d]].forEach(([dx, dy]) => cv.text(t, x + dx, y + dy, size, '#000000', font));
    cv.text(t, x, y, size, '#ffffff', font);
}

function message(key, values) {
    return translate(key).replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
}
// a sentence the catalog has as a whole, else the English one (never translate()'s word-by-word mix of the two)
function whole(key, values) {
    const s = Object.prototype.hasOwnProperty.call(dict, key) ? translate(key) : key;
    return values ? s.replace(/\{(\w+)\}/g, (_, name) => String(values[name])) : s;
}
// "{count} video" / "{count} videos" for n: the catalog's plural row (one form per plural rule: Russian has three),
// else the English form as before (through tr: translate, or whole for a page that never mixes)
function count(n, one, other, tr) {
    const s = Object.prototype.hasOwnProperty.call(dict, one + '|' + other) ? plural(n, one, other) : (tr || translate)(n === 1 ? one : other);
    return s.replace(/\{count\}/g, String(n));
}
const { setImage } = require('./kit/record');
const { HMI } = require('./kit/display');
const Parked = require('./kit/parked');
const { Touchpad, TouchMode, MODE: PAD_MODE } = require('./kit/touchpad');
const { Ctl, Model, clock, SOCKET, SHELF_MAX, driveLock } = require('./ani');

const W = 1600, H = 520;
const BOX = { x: 12, y: 38, w: 1576, h: 432 };          // the video, in the page's visible part (y 38..520)
const VID = 1, VPATH = process.env.MGU_ANI_VIDEO || '/dev/shm/mgu-video-rideani';     // (env: tests)
const POOL0 = 8, POOL = 56;                               // picture ids POOL0.. for the thumbs drawn (a pool, by video)
let TOP = 38;                                            // the page shows from here down (the kit: y 38..520 + extra; fill: 12, inset())
const RAIL0 = 116, TILE_X = 136;                         // the icon rail, x 12..116, and the first tile's left
let RX = 0, FILL = false, RAIL_W = RAIL0, X0 = TILE_X;                 // inset() moves both right of the HMI's back arrow column
let TW = 320, TH = 180, PITCH = 348;                     // tiles: 16:9 thumbs, four a row, the fifth peeking (inset())
const PER_ROW = 4;
let TILE_H = TH + 98;
const HEAD_H = 50, SHELF_GAP = 30, GRID_GAP = 22;   // a tile with its text; a shelf's title row
const VOL_MS = 2000;                                     // the volume pill shows this long after a change
const VOL_VIS_MAX = 100, VOL_RAW_MAX = 60;               // visual scale is 0..100; raw MainSink fallback starts at 60 and grows if higher
const MSP_ENT_VOL = 44, NT_ENT_VOL = 1, NT_ACT_VOL = 91; // CommandControl MainSink visual volume property and notifications
const OVERLAY_MS = 4000;                                 // the player's controls hide this long after a tap (playing)
const TABS = ['tv', 'movies', 'player'];
const HUES = ['#c62828', '#ad1457', '#6a1b9a', '#283593', '#1565c0', '#00838f', '#2e7d32', '#9e9d24', '#ef6c00', '#4e342e'];   // avatar colours (the comments pane)
const NAMES = { tv: 'TV', movies: 'Movies', player: 'Now playing', series: 'Series', home: 'Home', subs: 'Subscriptions', wl: 'Watch later', pl: 'Playlists', list: 'Playlist', results: 'Results', hist: 'History', health: 'Health check', remote: 'Phone remote', library: 'Library' };
const APP_VERSION = String(mgu.SPEC.version).split('-')[0];   // (a localized build's "0.3.12-zh.cn.4": the release's)
// hello's lang and region (YouTube's hl and gl) follow the car's iDrive language setting ("de_DE" -> de, DE;
// "en_GB" -> en, GB): the country always, the language on Auto; a language picked by hand is that language.
// No car setting (an emulator, an SDK without it): the display language alone, no region.
const carLocale = (hmi) => { const m = /^([a-z]{2})[_-]([A-Z]{2})/.exec(String(hmi || '')); return m ? { lang: m[1], region: m[2] === 'UK' ? 'GB' : m[2] } : null; };
const helloLang = (lang, hmi, auto) => {
    const car = carLocale(hmi), l = String(lang).split('-')[0];
    return car ? { lang: auto ? car.lang : l, region: car.region } : { lang: l };
};
const CLOCK_MSG = 'The head unit\'s clock is wrong (it says {date}). RideAni is skipping the certificate date check so videos still play. While the clock is wrong, the security of the app and of your car can be compromised. Set the car\'s date and time to fix it.';
const RISK_MSG = 'Video while driving is only for passengers, in a car coded for video in motion. The driver must never watch it. Follow the law where you drive. You use this setting at your own risk: the authors of RideAni are not responsible for any misuse, accident, fine or damage.';
const LOGS_MS = 45000;                                   // a log report with no answer by then failed (the service gives up at 31 s)
const LOGS_ERR = { closed: 'Log reporting is closed for now', busy: 'Too many reports right now - try again later',
    offline: 'No connection - try again later', failed: 'Sending failed - try again later', old: 'Sending logs needs a newer rideani-d tool on the car' };

process.on('uncaughtException', (e) => { try { mgu.log.error('uncaught', e); } catch (x) { /* nothing left to log with */ } });

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        // the language is the build's (Korean): the texts are baked in, no Language setting; the country follows the car
        const hello = () => Object.assign({ app: APP_VERSION, pcm: settings.get('pcm_sound') === true }, helloLang(getLanguage(), ctx.hmiLanguage && ctx.hmiLanguage(), false));
        let helloSent = JSON.stringify(hello());
        const parked = Parked.watch(ctx, log, { strict: true });
        const lock = driveLock(settings);   // Video while driving counts only once switched on while parked (ani.js)
        // the disclaimer (risk page): switched on, the setting counts only once I agree is pressed; already on at start = agreed before
        let riskAgreed = settings.get('video_driving') === true, riskAsk = false, riskFrom = 'home';
        const noVideo = () => lock(settings.get('video_driving') === true && riskAgreed, parked.moving());

        /* ---------- the daemon ---------- */
        const ctl = new Ctl(process.env.MGU_ANI_SOCKET || SOCKET, log);
        const model = new Model((o) => ctl.send(o), JSON.parse(helloSent));
        model.onCacheCleared = (m) => flash(m.ok ? translate('Deleted videos: ') + m.n : translate('Could not delete the videos'));
        let openSeries = null;   // the series the TV page opened: {id, title} (declared before show, which reads it)
        let mode = 'tv', browse = 'tv', dirty = true;   // browse: the list the player goes back to
        // the page's loop (ctx.loop, end of run): input that comes through signals, not the kit, kicks it
        let viewLoop = null;
        const kick = () => { if (viewLoop) viewLoop.kick(); };
        // 0.1.56: changed() also refreshes MAIN_INFO (every model change comes here: daemon messages, connect, play)
        let logTimer = null, infoShown = null;
        const changed = () => { dirty = true; if (ctx.background) ctx.background('playing', model.active()); labels(); info(); logWatch(); };
        const backKey = {};                              // page -> the tile the controller was on when it was left
        let clockSeen = false, clockFrom = 'home';   // the wrong-clock warning: shown once this app session, left from there
        function show(m) {
            if (mode === 'clock' && m !== 'clock') clockSeen = true;
            if (mode === 'risk' && m !== 'risk' && riskAsk) { riskAsk = false; settings.set('video_driving', false); }   // left without I agree
            if (m === 'risk') riskAsk = true;
            if (m !== mode) { dirty = true; if (laid.mode === mode && laid.where[focusKey]) backKey[mode] = focusKey; }   // (a tile of this page)
            mode = m;
            // the library's lists come from the server each time their screen is entered (not the pictures)
            if (m === 'tv') model.reqSeries();
            else if (m === 'movies') model.reqMovies();
            else if (m === 'series' && openSeries) model.reqEpisodes(openSeries.id);
            if (m !== 'player' && m !== 'logs' && m !== 'clock' && m !== 'risk' ) browse = m; else if (m === 'player') wake();
            sync(); labels();
        }
        function goBack(m) {
            show(m);
            if (backKey[m] && ctx.focus) ctx.focus(backKey[m]);
        }
        ctl.on('up', () => { model.setConnected(true); changed(); });
        ctl.on('down', () => { model.setConnected(false); changed(); });
        ctl.on('msg', (m) => {
            model.onMsg(m);
            if (m.ev === 'error') log.warn('rideani-d: ' + m.msg);
            if (m.ev === 'state') log.info('rideani-d: ' + m.state + (m.id ? ' ' + m.id : ''));
            if (m.ev === 'auth') log.info('rideani-d: account ' + m.state);
            changed();
        });
        ctl.connect();

        /* ---------- hidden channels (a channel page's Hide), members-only videos (a setting) ---------- */
        const HIDDEN = path.join(ctx.dataDir, 'hidden.json');
        let hidden = [];
        try { hidden = JSON.parse(fs.readFileSync(HIDDEN, 'utf8')).filter((s) => typeof s === 'string'); } catch (e) { /* none yet */ }
        // what Home, Subscriptions, Watch later and Search show (a channel's own page shows all)
        const shown = (items) => noShorts(items).filter((r) => hidden.indexOf(r.channel) < 0 && !r.members);
        // Shorts (tiles the service marks short): only with the Show Shorts setting, a channel's own page too
        const noShorts = (items) => items.filter((r) => !r.short);

        /* ---------- searches: the Search page (search.js) and the HMI menu: recent first, then suggestions ---------- */
        // a short note over the page's foot for 4 s (a live tile pressed, typing pressed while driving)
        let note = null;
        const flash = (text) => { note = { text, until: Date.now() + 4000 }; dirty = true; };
        // Settings (left menu): the kit's own settings list (listSheet, the same as the car's Settings sheet)
        function openSettings() {
            const { listSheet, cardSheet } = require('./kit/sheet');
            // the app's own row at the bottom: a card asks first, then the daemon deletes the cache
            const clearRow = {
                label: translate('Delete all downloaded videos'), value: '',
                open: () => cardSheet({ title: translate('Delete downloads'), heading: translate('Delete all downloaded videos?'),
                    note: translate('Every video kept on the car that is not saved as a download goes. The one playing now stays.'),
                    actions: [{ label: translate('Cancel'), run: () => 'close' },
                        { label: translate('Delete'), color: '#c0392b', primary: true, run: () => { model.clearCache(); return 'close'; } }] }),
            };
            // 0.1.34: the service's and anidec's versions (anidec's: the build's commit hash), told by the daemon
            const verRow = (label, value) => ({ label: translate(label), value: () => value() || '-', open: () => null });
            const versionRows = [verRow('RideAni service', () => model.versions && model.versions.daemon),
                verRow('anidec', () => model.versions && model.versions.anidec)];
            // 0.1.27: the log send is in the settings too (the same page as the menu's: it asks first, then sends)
            const logsRow = { label: translate('Send logs to the developer'), value: '', open: () => { openLogs(); ui.open('VIEW'); return null; } };
            const sh = listSheet(settings, null, { version: APP_VERSION, extra: () => [logsRow, clearRow].concat(versionRows) });
            sh.settings = true;
            ctx.display.openSheet(sh);
        }
        ui.onClick('BTN_NOW', () => { show('player'); ui.open('VIEW'); });
        ui.onClick('BTN_CLOSE', () => { closeVideo(); info(); });
        // 0.4.0 services (caps; labels() hides the entries otherwise): History; the health check, run on each press
        ui.onClick('BTN_HIST', () => { if (model.can('hist')) { show('hist'); ui.open('VIEW'); } });
        ui.onClick('BTN_LIB', () => { if (model.can('download')) { show('library'); ui.open('VIEW'); } });
        ui.onClick('BTN_HEALTH', () => { if (model.can('health')) { model.runHealth(); show('health'); ui.open('VIEW'); } });
        // Send logs to the developer: the logs page asks first; pressed again there (the HMI's own screen has no Send button), sends
        let logsFrom = 'home';
        function openLogs() {
            const hmiScreen = !(ctx.display && ctx.display.own && ctx.display.own());   // (no Send button drawn there)
            if (hmiScreen && mode === 'logs' && model.logs && model.logs.state === 'confirm') { model.sendLogs(APP_VERSION); logWatch(); return; }
            if (mode !== 'logs') logsFrom = mode;
            model.askLogs();
            show('logs');
        }
        ui.onClick('BTN_LOGS', () => { openLogs(); ui.open('VIEW'); });

        function info() {
            let s;
            if (!model.connected) s = translate('The RideAni service (rideani-d) is not running');
            else if (model.error) s = translate('Error: ') + whole(model.error);
            else if (model.active()) s = (model.state === 'preparing' ? message('Preparing {percent} %: ', { percent: Math.round(model.pct) }) : model.state === 'paused' ? translate('Paused: ') : translate('Playing: ')) + model.title;
            else s = translate('Search, or pick a recent search below');
            if (model.connected && model.clock) s = whole('Wrong clock ({date}): security reduced', { date: model.clock }) + ' · ' + s;
            if (s === infoShown) return;
            infoShown = s;
            ui.text('MAIN_INFO', s, 0, 'Text', { literal: true });
        }
        info();
        // 0.1.56: the 45 s limit of a log report is checked only while one is sending (no timer otherwise)
        function logWatch() {
            const sending = !!(model.logs && model.logs.state === 'sending');
            if (sending && !logTimer) {
                logTimer = setInterval(() => {
                    try { model.checkLogs(Date.now(), LOGS_MS); } catch (e) { log.error('logs', e); }
                    if (!model.logs || model.logs.state !== 'sending') { clearInterval(logTimer); logTimer = null; }
                }, 1000);
            } else if (!sending && logTimer) { clearInterval(logTimer); logTimer = null; }
        }
        logWatch();

        /* ---------- playing ---------- */
        // the decoder's picture size. Full-screen layout: the whole screen, for the full view (anidec fits, or
        // fills when that crops at most 15 %; the fill setting, on by default, always crops); the player draws the same frame
        // smaller (op 19 fits it into vbox, below). The daemon has no rect change, so the size is the full view's
        // from the start. Else the box in screen pixels.
        function rect() {
            const pl = ctx.display && ctx.display.place, s = (pl && pl.scale) || 1;
            const even = (v, max) => Math.min(max, Math.max(16, Math.round(v / 2) * 2));
            if (pl && pl.full) return even(pl.w, 2048) + 'x' + even(pl.h, 2048);
            return even(BOX.w * s, 1920) + 'x' + even(BOX.h * s, 720);
        }
        // where op 19 draws: x, y, w, h fitted to the aspect of the rect the video was played with (anidec keeps it for the
        // whole play, a layout change too). The service (0.5.6, noUpscale) sends the picture alone at the video's size, no
        // bars, which the renderer fits in here: the place the bars put it (an older service's frame fills this exactly)
        let playRect = null;
        function vbox(x, y, w, h) {
            const r = (playRect || rect()).split('x'), a = r[0] / r[1];
            return w / h > a ? [x + (w - h * a) / 2, y, h * a, h] : [x, y + (h - w / a) / 2, w, w / a];
        }
        // it: the tile tapped (its title and channel show while the video is prepared)
        // list: the shelf, or the whole grid, it was picked from; the videos after it play next when one ends (autoplay)
        // queue: the list's videos after the one playing (next first); prevs: those before it (the nearest last)
        let queue = [], prevs = [], nextAt = 0;
        const playable = (r) => r && !r.act && !r.live && /^[\w-]{11}$/.test(r.id);
        // a live stream (live:true): the service can't play it yet, so it is not asked; a short note on the page says so
        // stay: play it without showing the player (a steering-wheel skip while browsing, the sound playing on)
        function play(id, it, list, stay) {
            if (it && it.live) { flash(whole("Live videos can't be played yet")); return; }
            if (!stay) show('player');
            if (list) {
                const i = list.findIndex((r) => r.id === id);
                queue = list.slice(i + 1).filter(playable);
                prevs = list.slice(0, Math.max(0, i)).filter(playable);
            }
            nextAt = 0;
            if (model.id === id && model.active()) return;
            playRect = rect();
            model.play(id, playRect, settings.get('fill') !== false, it, { quality: settings.get('quality'), noUpscale: true, next: upcoming() });
            changed();   // 0.1.56: 'Preparing' shows at once (MAIN_INFO), not on the service's first answer
        }
        // what plays next, for the cluster's and head-up display's list (the service lists them after the one playing)
        function upcoming() {
            return queue.slice(0, 5).map((r) => ({ id: r.id, title: String(r.title || ''), channel: String(r.channel || '') }));
        }
        // the one playing, as a list item (what Previous and Next step over)
        const current = () => model.item(model.id) || { id: model.id, title: model.title, channel: model.channel };
        // Next / Previous in the list the video came from: the steering wheel (steer, below), the podcast view's Next,
        // autoplay. Previous: back to the start when more than 3 s in or
        // nothing is before it (as music players do), else the video before it
        function skipNext(stay) {
            if (!queue.length) return false;
            if (model.id) prevs.push(current());
            const r = queue.shift();
            play(r.id, r, null, stay);
            return true;
        }
        function skipPrev(stay) {
            if (!model.id) return false;
            if (model.elapsed > 3000 || !prevs.length) {
                if (model.state === 'playing' || model.state === 'paused') model.skip(-model.elapsed);
                else play(model.id, current(), null, stay);                  // ended or failed: from the start again
                return true;
            }
            queue.unshift(current());
            const r = prevs.pop();
            play(r.id, r, null, stay);
            return true;
        }
        // Close: the video ends here and now (the daemon stops the sound, gives the speakers back and ends the decoder),
        // nothing plays next, and the list it came from shows again
        function closeVideo() {
            if (!model.active() && model.state !== 'ended' && model.state !== 'error') return;
            queue = []; prevs = []; nextAt = 0;
            model.stop();
            goBack(browse);
        }
        // an X: the Close control's glyph
        const xGlyph = (cv, x, y, r, c) => { cv.line(x - r, y - r, x + r, y + r, 6, c); cv.line(x - r, y + r, x + r, y - r, 6, c); };
        // from render: ended with a next one -> 5 s to see what comes, then it plays (back to the list cancels)
        function autoNext() {
            const up = model.state === 'ended' && mode === 'player' ? queue[0] || null : null;
            if (!up) { nextAt = 0; return null; }
            if (!nextAt) { nextAt = Date.now() + 5000; wake(); }
            if (Date.now() < nextAt) return up;
            skipNext(false);
            return null;
        }
        let lastPlay = null, lastList = null, lastAcct = null, lastCaps = null;
        function labels() {
            const caps = [model.can('hist'), model.can('health'), model.can('download')];
            if (String(caps) !== lastCaps && ui.visible) { lastCaps = String(caps); ui.visible('BTN_HIST', caps[0]); ui.visible('BTN_HEALTH', caps[1]); ui.visible('BTN_LIB', caps[2]); }
            const p = model.state === 'playing' ? 'Pause' : 'Play';
            if (p !== lastPlay) { lastPlay = p; ui.text('BTN_PLAY', translate(p)); }
            const l = mode === 'player' ? NAMES[browse] : model.active() ? 'Now playing' : 'Player';
            if (l !== lastList) { lastList = l; ui.text('BTN_LIST', translate(l)); }
        }
        ui.onClick('BTN_PLAY', () => model.toggle());
        ui.onClick('BTN_RW', () => model.skip(-10000));
        ui.onClick('BTN_FF', () => model.skip(10000));
        ui.onClick('BTN_LIST', () => show(mode === 'player' ? browse : 'player'));
        if (ctx.onTab) ctx.onTab((i) => { if (TABS[i]) show(TABS[i]); });
        ui.onClick('BTN_FIND', () => ui.open('MAIN'));
        // where the kit runs the screen: no bar at all (the rail and the player's overlay do its jobs), so the
        // pages reach the screen's bottom; the HMI's own screen keeps all five
        if (ctx.hideButton) ['BTN_PLAY', 'BTN_RW', 'BTN_FF', 'BTN_LIST', 'BTN_FIND'].forEach((b) => ctx.hideButton(b, true));
        labels();

        /* ---------- the player's overlay (where the kit runs the screen): shown on a tap or the controller ---------- */
        // the knob turned on the progress bar: 10 s a detent, one seek once it rests 350 ms (the bar moves at once)
        let pend = 0, pendT = null;
        function turnSeek(d) {
            if (model.state !== 'playing' && model.state !== 'paused') return;
            pend += d * 10000; wake();
            clearTimeout(pendT);
            pendT = setTimeout(() => { const ms = pend; pend = 0; model.skip(ms); dirty = true; }, 350);
        }
        // a finger on the progress bar (where the kit runs the screen): pressed or dragged, the bar, the time and a
        // bubble follow it; one seek where it lets go. seekBar: where the last frame drew the bar (overlay px, its
        // touch band, the overlay's scale); scrub: {ms, bar} while a finger holds it
        let seekBar = null, scrub = null;
        const barMs = (b, sx) => Math.round(Math.max(0, Math.min(1, (sx / b.s - b.x0) / b.w)) * model.total);
        // a double tap on the picture's left or right third: -10 s / +10 s, each further quick tap 10 s more (one seek
        // once they stop, as the knob). A single tap still shows or hides the controls, a tap on a control is the
        // control's. picArea: the video player's last frame {SW, s, ctls: the controls shown (overlay px)};
        // taps: the last tap counted {dir, t, x, y, n, ctls: the controls shown at the first}; tapFx: the hint drawn
        let picArea = null, taps = null, tapFx = null, tapHeld = false, downAt = null;
        const TAP_MS = 400;
        const live = () => model.state === 'playing' || model.state === 'paused';
        const third = (a, x) => (x >= a.SW ? 0 : x < a.SW * 0.35 ? -1 : x > a.SW * 0.65 ? 1 : 0);   // (right of SW: the side pane)
        const onCtl = (ctls, x, y) => ctls.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
        function tapDown(sx, sy) {
            const a = picArea, now = Date.now();
            downAt = { sx, sy, t: now };
            if (!a || mode !== 'player' || !live() || !taps || now - taps.t > TAP_MS) return false;
            const x = sx / a.s, y = sy / a.s, dir = third(a, x);
            // the first tap's side, near it, and not on a control that was there then (one it showed doesn't count)
            if (dir !== taps.dir || Math.abs(x - taps.x) > 240 || Math.abs(y - taps.y) > 240 || onCtl(taps.ctls, x, y)) return false;
            Object.assign(taps, { t: now, x, y, n: taps.n + 1 });
            turnSeek(dir);
            tapFx = { dir, n: taps.n, until: now + 900 };
            tapHeld = true;
            wake();
            return true;
        }
        // a tap the page got (short, not moved): counted when it was on the picture's left or right third, off the controls
        function tapUp(sx, sy) {
            const a = picArea, d = downAt, now = Date.now();
            downAt = null; taps = null;
            if (!a || !d || mode !== 'player' || !live() || now - d.t > 300 || Math.abs(sx - d.sx) > 30 || Math.abs(sy - d.sy) > 30) return;
            const x = sx / a.s, y = sy / a.s, dir = third(a, x);
            if (dir && !onCtl(a.ctls, x, y)) taps = { dir, t: now, x, y, n: 0, ctls: a.ctls };
        }
        if (ctx.onTouch) ctx.onTouch((phase, sx, sy) => {
            if (phase === 1) {
                scrub = null; tapHeld = false;
                const b = seekBar, x = b ? sx / b.s : 0, y = b ? sy / b.s : 0;
                const onBar = b && mode === 'player' && model.total > 0 && live() && x >= b.x0 - 24 && x <= b.x0 + b.w + 24 && y >= b.y0 && y <= b.y1;
                if (!onBar) return tapDown(sx, sy);
                taps = null;
                clearTimeout(pendT); pend = 0;                     // (a knob seek not sent yet: the finger wins)
                scrub = { ms: barMs(b, sx), bar: b };
                wake();
                return true;
            }
            if (tapHeld) { if (phase === 3) tapHeld = false; return true; }
            if (!scrub) { if (phase === 3) tapUp(sx, sy); return false; }
            scrub.ms = barMs(scrub.bar, sx);
            if (phase === 3) { const ms = scrub.ms; scrub = null; model.skip(ms - model.elapsed); }
            wake();
            return true;
        });
        const shownAt = () => (scrub ? scrub.ms : Math.max(0, Math.min(model.total > 0 ? model.total : Infinity, model.elapsed + pend)));
        // while a finger holds the bar: the time it would go to (and its chapter) in a bubble over the scrubber
        function scrubBubble(cv, fx, y) {
            if (!scrub) return;
            const ex = model.extras && model.extras.id === model.id ? model.extras : null;
            let ch = null;
            if (ex) ex.chapters.forEach((k) => { if (k[0] <= scrub.ms) ch = k[1]; });
            const t = clock(scrub.ms) + (ch ? '  ·  ' + ch : ''), tw = Math.min(520, cv.textWidth(t, 26, LITB) + 36);
            const bx = Math.max(16, Math.min(fx - tw / 2, (cv.place ? cv.place.w / cv.place.scale : W) - tw - 16));
            cv.roundRect(bx, y - 62, tw, 46, 12, '#000000e0');
            cv.text(fit(cv, t, 26, tw - 36, LITB), bx + 18, y - 30, 26, '#ffffff', LITB);
        }
        // preparing: its percentage, or the network lost and the daemon trying again
        const prepText = () => (model.retry ? message('No connection - trying again ({count})...', { count: model.retry }) : message('Preparing... {percent} %', { percent: Math.round(model.pct || 0) }));
        // a failed play: Try again (the same video, the queue kept)
        const again = () => { if (model.id) play(model.id, model.item(model.id)); };
        // two buttons for 10 s after a play the service resumed: "Resumed at 12:34" (keep it, the notice goes) and
        // "Start over" (back to the start). Drawn by the player and podcast mode where the kit runs the screen; true when drawn
        function resumePill(cv, x, y, h, size, tg, run) {
            const r = model.resumedNow(Date.now());
            if (!r) return false;
            const pill = (tt, key, fn) => {
                const w = cv.textWidth(tt, size, LITB) + h, f = focusKey === key;
                cv.roundRect(x, y, w, h, h / 2, f ? '#ffffff' : '#3a3a3ae6');
                cv.text(tt, x + h / 2, y + Math.round(h / 2 + size * 0.36), size, f ? '#0f0f0f' : '#ffffff', LITB);
                tg(x, y, w, h, run(fn), key, h / 2);
                x += w + Math.round(h / 3);
            };
            pill(whole('Resumed at {time}', { time: clock(r.ms) }), 'ov:resume', () => { model.resumed = null; });
            pill(whole('Start over'), 'ov:startover', () => model.startOver());
            return true;
        }

        /* ---------- the steering wheel's next / previous ---------- */
        // The car's media player never sees them while an app plays (no forwarded button reaches it), so the app reads
        // the steering wheel's skip rocker itself: SteeringWheelPushButton.statusSearchSwitch1, 1 = down / skip left
        // (previous), 2 = up / skip right (next), 0 = released, 3 = no signal (ignored); names or numbers. As a music
        // player: a tap (let go within HOLD_MS) skips to the next / previous video when it is let go; held, it seeks,
        // 10 s a step every HOLD_STEP_MS, 30 s a step after HOLD_FAST steps, the bar moving with it and one seek once
        // it is let go (turnSeek, as the knob on the bar). Only while RideAni's sound is on (playing, preparing), or its
        // page shows (paused, finished): a press while the radio plays stays the radio's. A car without the interface
        // installs RideAni without it (app.json _optional).
        const ROCKER = { 1: 'prev', 2: 'next', SUCHLAUF_ABWAERTS_MENUE_SKIP_LINKS: 'prev', SUCHLAUF_AUFWAERTS_MENUE_SKIP_RECHTS: 'next' };
        const HOLD_MS = 600, HOLD_STEP_MS = 300, HOLD_FAST = 10;
        let rocker = null, held = null;                           // held: {dir, steps, wait, rep} while pressed (ours)
        const steerable = () => !!model.id && (model.state === 'playing' || model.state === 'preparing'
            || ((model.state === 'paused' || model.state === 'ended') && ui.isVisible('VIEW')));
        function holdStep() {
            if (!held) return;
            held.steps++;
            turnSeek((held.dir === 'next' ? 1 : -1) * (held.steps > HOLD_FAST ? 3 : 1));
        }
        // a tap of next, first match wins: the next video in the list;
        // the list done, the next chapter; else the first related video (watch-next)
        function wheelNext(stay) {
            if (queue.length) { skipNext(stay); return; }
            const ex = live() && model.extras && model.extras.id === model.id ? model.extras : null;
            const ch = ex && !ex.ask ? ex.chapters.find((k) => k[0] > model.elapsed + 1000) : null;   // (Ask's moments are highlights: Next stays the next video)
            if (ch) { model.skip(ch[0] - model.elapsed); return; }
            skipNext(stay);
        }
        function steer(v) {
            const raw = v && typeof v === 'object' ? v.operationPushButtonAudioAutomaticTuningSteeringWheel : v;
            if (raw === 3 || raw === 'SIGNAL_UNBEFUELLT') return;   // no signal: nothing changes (a hold goes on)
            const dir = ROCKER[raw] || null;
            if (dir === rocker) return;                           // the same again
            rocker = dir;
            kick();
            const was = held;
            held = null;
            if (was) {                                            // let go (or turned the other way)
                clearTimeout(was.wait); clearInterval(was.rep);
                if (!was.steps) {                                 // a tap: skip
                    log.info('steering wheel: ' + was.dir);
                    const stay = mode !== 'player';
                    if (was.dir === 'next') wheelNext(stay); else skipPrev(stay);
                    changed();
                }
            }
            if (!dir || !steerable()) return;
            const h = held = { dir, steps: 0, wait: null, rep: null };
            h.wait = setTimeout(() => { if (held !== h) return; log.info('steering wheel: seek ' + dir); holdStep(); h.rep = setInterval(holdStep, HOLD_STEP_MS); }, HOLD_MS);
        }
        Promise.resolve(ctx.signals.watch('de.bmw.infotainment.controlelements.SteeringWheelPushButton', '1', { statusSearchSwitch1: steer }, log))
            .catch((e) => log.warn('steering wheel: ' + e));

        /* ---------- the controller's touchpad: two fingers scroll the page, as on an iPhone (kit/touchpad.js) ---------- */
        // the pad sends fingers only in touch mode: on while our page shows where the kit runs the screen, off after
        const padWanted = () => ui.isVisible('VIEW') && (!ui.hasFocus || ui.hasFocus('VIEW')) && !!(last && last.own);   // (last: the frame drawn last)
        // two fingers scroll, one finger moves the pointer, a tap presses what it is on
        let padRest = 0;   // two fingers on the side pane: the px short of its next line
        // what the pad did, one log line every 5 s while in use (car reports: nothing / not in touch mode / moves)
        const padN = { frames: 0, other: 0, moves: 0, scrolls: 0, taps: 0 };
        setInterval(() => {
            if (!padN.frames) return;
            log.info('touchpad: ' + Object.keys(padN).map((k) => k + ' ' + padN[k]).join(', ') + ' (' + mode + ')');
            Object.keys(padN).forEach((k) => { padN[k] = 0; });
        }, 5000);
        const pad = new Touchpad((dy) => {
            padN.scrolls++;
            if (ctx.scroll && ctx.scroll(dy)) dirty = true;
        },
            (dx, dy) => { padN.moves++; if (ctx.pointer) ctx.pointer.move(dx, dy); }, () => { padN.taps++; if (ctx.pointer) ctx.pointer.tap(); });
        const touchMode = ctx.signals.proxy && ctx.signals.set ? new TouchMode(ctx.signals, log) : null;
        Promise.resolve(ctx.signals.watch('de.bmw.infotainment.ControllerElements', '1', {
            ZBETouchFrontSide: (v) => {
                if (!padWanted()) { pad.reset(); return; }
                padN.frames++; if (v && v.statusSystemModeFrontSide !== PAD_MODE) padN.other++;
                if (v && v.statusSystemModeFrontSide !== PAD_MODE && touchMode) touchMode.lost();
                pad.feed(v);
            },
        }, log)).catch((e) => log.warn('touchpad: ' + e));
        if (touchMode) {
            setInterval(() => { try { touchMode.want(padWanted()); } catch (e) { log.error('touch mode', e); } }, 500);
            if (ctx.app && ctx.app.on) ctx.app.on('shutdown', () => touchMode.want(false));
        }

        /* ---------- the volume: the car's audio manager tells each change; a pill over the page shows it 2 s ---------- */
        // MainSink carries cabin volume. AudioManager exposes the car's 0..100 visual volume via MSP 44
        // and sinkNotification 91 / 1; raw volumeChanged stays active until a visual volume event arrives.
        let vol = null, mainSink = 1, volMuted = false, visVol = null, visSeen = false, rawVol = null, rawMax = VOL_RAW_MAX, volLogs = 0;
        const isVis = (v) => typeof v === 'number' && v >= 0 && v <= VOL_VIS_MAX;
        function volShow(v, max, was, muted, visual) {
            if (typeof v !== 'number') return;
            const now = Date.now();
            const m = !!muted;
            const same = vol && now <= vol.until && vol.v === v && vol.muted === m && vol.max === max;
            if (same) { vol.until = now + VOL_MS; return; }
            const dir = m !== volMuted ? 0 : (typeof was === 'number' ? Math.sign(v - was) : 0);
            if (volLogs < 20) { volLogs++; log.info('volume: ' + (visual ? 'visual ' : 'raw ') + v + '/' + max + (m ? ' muted' : '') + ' (was ' + was + ')'); }
            vol = { v, max, dir, muted: m, until: now + VOL_MS };
            dirty = true; kick();
        }
        function onVisualVol(sink, v) {
            if (sink !== mainSink || !isVis(v)) return;
            const was = visVol;
            visVol = v;
            visSeen = true;
            volShow(v, VOL_VIS_MAX, was, volMuted, true);
        }
        function onRawVol(sink, v) {
            if (sink !== mainSink || typeof v !== 'number' || v < 0) return;
            const was = rawVol;
            rawVol = v;
            rawMax = Math.max(rawMax, v);
            if (visSeen) return;
            volShow(v, rawMax, was, volMuted, false);
        }
        Promise.resolve().then(() => ctx.signals.proxy('org.genivi.am.commandinterface.CommandControl', '1')).then((p) => {
            ctx.signals.call(p, 'getListMainSinks', {}).then((r) => {
                const l = (r && r.listMainSinks) || [];
                log.info('volume: sinks ' + l.map((k) => k.sinkID + ' ' + JSON.stringify(k.name) + ' ' + k.volume + ' ' + k.muteState).join(', '));
                const ms = l.find((k) => k && /^mainsink$/i.test(String(k.name || ''))) || l.find((k) => k && k.sinkID === 1);
                if (ms) {
                    if (typeof ms.sinkID === 'number') mainSink = ms.sinkID;
                    if (typeof ms.volume === 'number' && ms.volume >= 0) { rawVol = ms.volume; rawMax = Math.max(rawMax, ms.volume); }
                    volMuted = ms.muteState === 'MS_MUTED' || ms.muteState === 1;
                }
                return ctx.signals.call(p, 'getListMainSinkSoundProperties', { sinkID: mainSink }).then((sp) => {
                    const props = (sp && sp.listSoundProperties) || [];
                    const ent = props.find((k) => k && k.type === MSP_ENT_VOL);
                    if (ent && isVis(ent.value) && visVol === null) visVol = ent.value;
                }, () => {});
            }, (e) => log.warn('volume: sinks ' + e));
            ctx.signals.on(p, 'mainSinkSoundPropertyChanged', (m) => {
                if (m && m.soundProperty && m.soundProperty.type === MSP_ENT_VOL) onVisualVol(m.sinkID, m.soundProperty.value);
            }, log);
            ctx.signals.on(p, 'sinkNotification', (m) => {
                const n = m && m.notification;
                if (n && (n.type === NT_ACT_VOL || n.type === NT_ENT_VOL)) onVisualVol(m.sinkID, n.value);
            }, log);
            ctx.signals.on(p, 'volumeChanged', (m) => { if (m) onRawVol(m.sinkID, m.volume); }, log);
            ctx.signals.on(p, 'sinkMuteStateChanged', (m) => {
                if (!m || m.sinkID !== mainSink) return;
                const next = m.muteState === 'MS_MUTED' || m.muteState === 1;
                const cur = visSeen ? visVol : rawVol;
                const max = visSeen ? VOL_VIS_MAX : rawMax;
                volShow(cur, max, cur, next, visSeen);
                volMuted = next;
            }, log);
        }).catch((e) => log.warn('volume: ' + e));
        // the pill: a speaker, the level as a bar and a number, an arrow up or down; top middle of the screen
        function drawVolume(cv) {
            if (!vol || Date.now() > vol.until) return;
            const full = !!(cv.own && cv.place && cv.place.full && mode === 'player');
            if (full) cv.xf(1, 0, 0); else cv.xf();
            const ww = full ? cv.place.w : W, w = 460, h = 84, x = ww / 2 - w / 2, y = full ? 28 : 14, my = y + h / 2;
            cv.roundRect(x, y, w, h, h / 2, '#1f1f1ff2');
            const sx = x + 50;
            cv.fillRect(sx - 18, my - 9, 11, 18, '#ffffff');
            cv.quad([[sx - 8, my - 9], [sx + 7, my - 22], [sx + 7, my + 22], [sx - 8, my + 9]], '#ffffff');
            if (vol.muted) {
                cv.polyline([[sx + 16, my - 10], [sx + 34, my + 10]], 4, C.red);
                cv.polyline([[sx + 34, my - 10], [sx + 16, my + 10]], 4, C.red);
            } else {
                if (vol.v > 0) cv.arc(sx + 8, my, 14, 18, 40, 140, '#ffffff');
                if (vol.v > vol.max / 2) cv.arc(sx + 8, my, 24, 28, 40, 140, '#ffffff');
            }
            const bx = x + 110, bw = 220, k = vol.muted || !vol.max ? 0 : Math.max(0, Math.min(1, vol.v / vol.max));
            cv.roundRect(bx, my - 6, bw, 12, 6, '#ffffff38');
            if (k > 0) cv.roundRect(bx, my - 6, Math.max(12, bw * k), 12, 6, C.red);
            const nx = x + w - 76;
            cv.text(vol.muted ? '-' : String(vol.v), nx, my + 12, 34, '#ffffff', { literal: true, font: 'bold', align: 'center' });
            if (vol.dir) {
                const ax = x + w - 28, d = vol.dir > 0 ? -1 : 1;   // up: the point at the top
                cv.quad([[ax - 11, my - 7 * d], [ax + 11, my - 7 * d], [ax, my + 10 * d], [ax - 11, my - 7 * d]], vol.dir > 0 ? '#7ddc8a' : '#ffb35c');
            }
            cv.xf();
        }

        /* ---------- the 12 V battery while parked: a warning 5 points above the setting's level, paused below it ---------- */
        let soc = null, socWarned = false;
        Promise.resolve(ctx.signals.watch('de.bmw.infotainment.vehicle.CDS', '1', {
            statusBattery2: (v) => { const k = v && v.conditionBatteryChargingCondition; if (typeof k === 'number' && k > 0 && k <= 100) soc = k; },
        }, log, { pollMs: 10000 })).catch((e) => log.warn('battery: ' + e));
        function batteryGuard() {
            const lim = Number(settings.get('battery'));
            if (!lim || soc === null) return;
            if (soc >= lim + 5) socWarned = false;
            if (parked.moving() || model.state !== 'playing') return;          // driving charges it
            if (soc < lim) {
                model.toggle();
                model.toast = { text: message('12 V battery at {soc} % - paused. Start the car to keep watching', { soc }), until: Date.now() + 15000, warn: true };
            } else if (soc < lim + 5 && !socWarned) {
                socWarned = true;
                model.toast = { text: message('12 V battery at {soc} % - it pauses at {limit} %', { soc, limit: lim }), until: Date.now() + 8000, warn: true };
            } else return;
            wake(); changed();
        }
        setInterval(() => { try { batteryGuard(); } catch (e) { log.error('battery', e); } }, 1000);
        let ovUntil = 0;
        function wake() { ovUntil = Date.now() + OVERLAY_MS; dirty = true; kick(); }
        // the overlay's -10 s / +10 s (#18): a tap (finger or controller press) seeks 10 s; held SKIP_HOLD_MS the
        // button turns into previous / next video, and letting go takes it. skipHold: {dir, armed, t} while held
        let skipHold = null;
        const SKIP_HOLD_MS = 600;
        const skipHeld = (dir) => !!skipHold && skipHold.dir === dir && skipHold.armed;
        const skipBtn = (dir) => (down, on) => {
            if (down) {
                clearTimeout(skipHold && skipHold.t);
                const h = skipHold = { dir, armed: false, t: null };
                h.t = setTimeout(() => { if (skipHold === h) { h.armed = true; wake(); } }, SKIP_HOLD_MS);
                wake(); return;
            }
            const h = skipHold;
            skipHold = null;
            if (!h || h.dir !== dir) return;
            clearTimeout(h.t);
            if (on !== false) {
                if (!h.armed) model.skip(dir * 10000);
                else if (dir < 0) skipPrev(false);
                else skipNext(false, true);
            }
            wake();
        };
        // it stays while there is no moving picture to look at
        const pinned = () => model.state !== 'playing' || !videoShown || noVideo() || !!scrub || !!model.resumedNow(Date.now());   // (paneBody: the pane drawn in the last frame)
        const overlay = () => pinned() || Date.now() < ovUntil;
        // a tap beside the controls (no target): hides them
        if (ctx.onTap) ctx.onTap(() => { if (mode === 'player' && !pinned() && overlay()) { ovUntil = 0; dirty = true; } });
        // the controller pushed left in the player: back to the list it came from; pushed left at a channel's
        // edge (the rail): back to Subscriptions (a playlist's: to Playlists). Both put the controller back on the tile it left from
        if (ctx.onBack) ctx.onBack((edge) => {
            if (mode === 'player') { goBack(browse); return true; }
            // the question pages: as their Cancel (logs, Video while driving: the setting off) or OK (the clock warning)
            if (mode === 'logs') { if (!model.logs || model.logs.state !== 'sending') { model.dropLogs(); goBack(logsFrom); } return true; }   // (sending: stays for the code)
            if (mode === 'risk') { goBack(riskFrom); return true; }
            if (mode === 'clock') { goBack(clockFrom); return true; }
                        return false;
        });

        /* ---------- video gate: on screen and parked; else off (sound plays on) ---------- */
        let ino = null, videoShown = false;
        const gpu = () => (ctx.display && ctx.display.gpu && ctx.display.gpu.native ? ctx.display.gpu : null);
        function sync() {
            const shown = ui.isVisible('VIEW') && (!ui.hasFocus || ui.hasFocus('VIEW'));
            const want = mode === 'player' && shown && !noVideo();
            model.setWantVideo(want);
            // the file anidec writes; a new one (anidec restarted) is named to the renderer again
            let cur = null;
            if (want && (model.state === 'playing' || model.state === 'paused')) {
                try { const st = fs.statSync(VPATH); cur = st.isFile() ? st.ino : null; } catch (e) { cur = null; }
            }
            const g = gpu();
            if (g) {
                if (!cur || cur !== ino) g.dropVideo(VID);
                if (cur) g.video(VID, VPATH);
            }
            ino = cur;
            const on = !!(cur && g);
            if (on !== videoShown) { videoShown = on; dirty = true; }
        }
        setInterval(() => { try { sync(); } catch (e) { log.error('sync', e); } }, 250);
        ui.onVisible((name, v) => { if (name === 'VIEW') { sync(); dirty = true; } });
        if (ui.onFocus) ui.onFocus(() => sync());
        if (ctx.onLayout) ctx.onLayout(() => { dirty = true; });

        /* ---------- drawing ---------- */
        const fit = (cv, s, size, w, opts) => {
            s = String(s || '');
            if (cv.textWidth(s, size, opts) <= w) return s;
            let lo = 0, hi = s.length;
            while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cv.textWidth(s.slice(0, m) + '…', size, opts) <= w) lo = m; else hi = m - 1; }
            return s.slice(0, lo).replace(/\s+$/, '') + '…';     // (no trimEnd on the unit's Node 8)
        };
        const LIT = { literal: true }, LITB = { literal: true, font: 'bold' };
        const C = { bg: '#0f0f0f', card: '#212121', ph: '#272727', text: '#f1f1f1', dim: '#aaaaaa', red: '#ff3f8e', cyan: '#3ad6ff', amber: '#ffd36b' };   // YouTube's dark greys   // red: the accent (neon pink)
        const browsing = () => mode !== 'player';

        // thumbs: a pool of picture ids by video, least recently drawn reused (the renderer holds 64 pictures an app)
        const pool = new Map(), free = Array.from({ length: POOL }, (_, i) => POOL0 + i);
        let frameNo = 0;
        function slot(id, th) {
            let e = pool.get(id);
            if (!e) {
                let pid = free.pop();
                if (pid === undefined) {
                    let old = null;
                    pool.forEach((x, k) => { if (x.t < frameNo && (!old || x.t < pool.get(old).t)) old = k; });
                    if (!old) return null;                 // all drawn in this frame already
                    pid = pool.get(old).pid; pool.delete(old);
                }
                pool.set(id, e = { pid, th: null, t: 0 });
            }
            if (e.th !== th) { e.th = th; setImage(e.pid, th.w, th.h, th.buf); }
            e.t = frameNo;
            return e.pid;
        }

        // a title in at most two lines of TW px (the second one ellipsised), cached by title and width
        const wraps = new Map();
        function wrap(cv, s) {
            const wk = TW + '|' + s;
            let v = wraps.get(wk);
            if (v) return v;
            const words = s.split(/\s+/).filter(Boolean);
            let l1 = '', i = 0;
            for (; i < words.length; i++) { const t = l1 ? l1 + ' ' + words[i] : words[i]; if (cv.textWidth(t, 24, LITB) > TW) break; l1 = t; }
            let rest = words.slice(i).join(' ');
            if (!l1 && rest) {                           // one word wider than the tile: cut it
                let n = rest.length;
                while (n > 1 && cv.textWidth(rest.slice(0, n), 24, LITB) > TW) n--;
                l1 = rest.slice(0, n); rest = rest.slice(n);
            }
            v = rest ? [l1, fit(cv, rest, 24, TW, LITB)] : [l1];
            if (wraps.size > 400) wraps.clear();
            wraps.set(wk, v);
            return v;
        }
        if (ctx.onLayout) ctx.onLayout(() => wraps.clear());          // (text widths follow the scale)

        // a play triangle pointing right, centred on cx, cy, s px tall
        const tri = (cv, cx, cy, s, c) => cv.quad([[cx - s * 0.38, cy - s / 2], [cx + s * 0.5, cy], [cx - s * 0.38, cy + s / 2], [cx - s * 0.38, cy - s / 2]], c);
        // Try again: a circle arrow (cv.arc's ring, its head at the top)
        const retryGlyph = (cv, cx, cy, r, c) => { cv.arc(cx, cy, r - 5, r, 40, 340, c); cv.quad([[cx - 4, cy - r - 9], [cx + 10, cy - r + 2], [cx - 4, cy - r + 12], [cx - 4, cy - r - 9]], c); };
        // RideAni's mark: a cyan screen outline with the pink play mark in it
        const logo = (cv, cx, cy, w) => { cv.strokeRoundRect(cx - w / 2, cy - w * 0.33, w, w * 0.66, w * 0.16, Math.max(3, Math.round(w * 0.06)), C.cyan); tri(cv, cx + w * 0.04, cy, w * 0.32, C.red); };

        // a playlist: three lines and a play mark (the rail's icon, a playlist tile's count)
        const listGlyph = (cv, x, y, s, c) => {
            const k = s / 36;
            [0, 1, 2].forEach((i) => cv.roundRect(x - 18 * k, y + (i * 10 - 15) * k, (i === 2 ? 15 : 27) * k, 4 * k, 2 * k, c));
            tri(cv, x + 9 * k, y + 8 * k, 16 * k, c);
        };
        /* the left rail: TV, Movies (the AniDownloader server's library) and Now playing (the player) */
        const tvGlyph = (cv, x, y, c, bg) => {
            cv.roundRect(x - 19, y - 15, 38, 27, 5, c); cv.fillRect(x - 13, y - 9, 26, 15, bg);
            cv.fillRect(x - 9, y + 13, 18, 3, c);
        };
        const movieGlyph = (cv, x, y, c, bg) => {
            cv.roundRect(x - 18, y - 16, 36, 32, 4, c);
            [-12, 12].forEach((dx) => { cv.fillRect(x + dx - 2, y - 12, 4, 4, bg); cv.fillRect(x + dx - 2, y + 8, 4, 4, bg); });
            tri(cv, x + 3, y, 14, bg);
        };
        // the rail: [mode, name, glyph]; the player entry is always there (the car's Now playing)
        const RAIL = [
            ['tv', 'TV', tvGlyph],
            ['movies', 'Movies', movieGlyph],
            ['player', 'Now playing', (cv, x, y, c) => { [10, 20, 14].forEach((h, k) => cv.roundRect(x - 15 + k * 11, y + 8 - h, 8, h + 8, 2, c)); }],
            ['settings', 'Settings', (cv, x, y, c, bg) => { cv.roundRect(x - 15, y - 15, 30, 30, 8, c); cv.roundRect(x - 6, y - 6, 12, 12, 3, bg); }],
        ];
        // pages: mode -> draw(cv), dispatched by render
        const PAGES = {};
        const railSel = () => (mode === 'series' ? 'tv' : mode);   // the entry lit
        function drawRail(cv) {
            const sel = railSel(), bottom = H + (cv.own ? cv.extra : 0);
            const n = RAIL.length, pitch = cv.own ? bottom / n : Math.min(100, (bottom - 156) / (n - 1));
            RAIL.forEach(([m, name, glyph], i) => {
                const cx = 62 + RX, cy = cv.own ? Math.round(pitch * (i + 0.5)) - 4 : 96 + Math.round(i * pitch), on = m === sel, bg = on ? '#2c2c2c' : C.bg, c = on ? '#ffffff' : C.dim;
                if (on) { cv.roundRect(18 + RX, cy - 38, 90, 84, 16, bg); cv.roundRect(18 + RX, cy - 14, 5, 28, 2.5, C.red); }
                glyph(cv, cx, cy - 8, c, bg);
                cv.text(fit(cv, translate(name), 18, 90, { literal: true, font: on ? 'bold' : 'label' }), cx, cy + 34, 18, c, { literal: true, align: 'center', font: on ? 'bold' : 'label' });
                const th = Math.min(84, Math.floor(pitch));     // (the targets as tall as the pitch, never overlapping)
                if (cv.own) cv.target(16 + RX, cy + 4 - th / 2, 92, th, () => (m === 'settings' ? openSettings() : show(m)), 'rail:' + m, 16);
            });
        }

        // the tile the controller or the touchpad's pointer is on: a lighter card in a white frame, seen at a glance
        const focusCard = (cv, x, y) => { cv.roundRect(x - 10, y - 10, TW + 20, TILE_H + 16, 18, '#333333'); cv.strokeRoundRect(x - 10, y - 10, TW + 20, TILE_H + 16, 18, 4, '#ffffff'); };
        /* a tile: the 16:9 thumb, its length, two lines of title, the channel and the tile's meta (views, age) */
        function drawTile(cv, r, x, y, key) {
            const cur = r.id === model.id && model.active();
            if (key === focusKey) focusCard(cv, x, y);
            const th = model.thumbs[r.id];
            if (!th) model.wantThumb(r.id);
            const pid = th && cv.place ? slot(r.id, th) : null;
            if (pid) cv.picture(pid, x, y, TW, TH, 12);
            else { cv.roundRect(x, y, TW, TH, 12, C.ph); cv.circle(x + TW / 2, y + TH / 2, 30, '#ffffff10'); tri(cv, x + TW / 2 + 2, y + TH / 2, 24, '#ffffff38'); }
            const p = model.pos[r.id];   // watched (here, else on the account): a bar along the thumbnail's foot
            const frac = p ? (p.done ? 1 : Math.min(1, p.ms / p.total)) : r.watched_pct > 0 ? r.watched_pct / 100 : 0;
            if (frac > 0) {
                const pw = Math.max(8, Math.round(TW * frac));
                cv.fillRect(x, y + TH - 5, TW, 5, '#ffffff55');
                cv.fillRect(x, y + TH - 5, pw, 5, C.red);
            }
            if (r.live) {
                const lt = translate('LIVE'), lw = cv.textWidth(lt, 20, LITB) + 16;
                cv.roundRect(x + TW - 8 - lw, y + TH - 36, lw, 28, 6, '#cc0000');     // YouTube's live red
                cv.text(lt, x + TW - 16, y + TH - 15, 20, '#ffffff', { literal: true, font: 'bold', align: 'right' });
            }
            if (r.duration_s > 0) {
                const d = clock(r.duration_s * 1000), dw = cv.textWidth(d, 20, LITB) + 16;
                cv.roundRect(x + TW - 8 - dw, y + TH - 36, dw, 28, 6, '#000000cc');
                cv.text(d, x + TW - 16, y + TH - 15, 20, '#ffffff', { literal: true, font: 'bold', align: 'right' });
            }
            if (cur) {
                cv.strokeRoundRect(x - 2, y - 2, TW + 4, TH + 4, 14, 3, C.red);
                const pw = cv.textWidth(translate('NOW PLAYING'), 16, { literal: true, font: 'bold', spacing: 1 }) + 20;
                cv.roundRect(x + 10, y + 10, pw, 28, 6, C.red);
                cv.text(translate('NOW PLAYING'), x + 20, y + 30, 16, '#ffffff', { literal: true, font: 'bold', spacing: 1 });
            }
            const lines = wrap(cv, String(r.title || r.id));
            lines.forEach((l, k) => cv.text(l, x, y + TH + 32 + k * 30, 24, C.text, LITB));
            const my = y + TH + 32 + lines.length * 30 - 2;
            const meta = [r.channel].concat(Array.isArray(r.meta) ? r.meta : []).filter((m) => typeof m === 'string' && m).join(' · ');
            if (r.ready === false) cv.text(fit(cv, dlText(r), 20, TW, LITB), x, my, 20, r.error ? '#ff8a80' : '#ffd27a', LITB);   // a download not on the car yet
            else if (meta) cv.text(fit(cv, meta, 20, TW, LIT), x, my, 20, C.dim, LIT);
        }
        // a download's state, as its tile and the player's button say it
        const dlText = (r) => (r.error === 'not enough space' ? translate('Not enough space') : r.error ? translate('Download failed')
            : r.pct > 0 ? message('Downloading {percent} %', { percent: r.pct }) : translate('Downloading...'));
        // Continue watching and On this car: what plays signed out, offline (cap download for the second)
        const offlineSecs = () => (model.resume.length ? [{ title: translate('Continue watching'), items: model.resume }] : [])
            .concat(model.library.length ? [{ title: translate('On this car'), items: model.library.slice(0, SHELF_MAX) }] : []);
        PAGES.library = (cv) => {
            if (!model.connected) return say(cv, OFF, OFF2);
            const n = model.downloaded().length, secs = (model.library.length ? [{ title: translate('On this car'), sub: count(n, '{count} video', '{count} videos'), items: model.library, grid: true }] : [])
                .concat(model.resume.length ? [{ title: translate('Continue watching'), items: model.resume }] : []);
            if (!secs.length) return say(cv, translate('Nothing on this car yet'), translate('Download a video in the player to watch it with no internet'));
            drawPage(cv, secs);
        };

        /* the AniDownloader server's library: TV (series posters; tapped: the series' episodes with stills), Movies.
           Played as lib-<n> ids (the daemon's library items), never YouTube. */
        const libSub = (r) => (Array.isArray(r.meta) ? r.meta : []).filter((x) => typeof x === 'string' && x).join(' · ');
        // a series tile: its poster (160 x 240, drawn TH tall) centred in the tile, its title and counts under
        function drawSeriesTile(cv, r, x, y, key) {
            if (key === focusKey) focusCard(cv, x, y);
            const pw = Math.round(TH * 160 / 240), px = x + Math.round((TW - pw) / 2);
            const th = model.libThumbs['sr:' + r.id];
            if (th === undefined) model.wantLibThumb('sr', r.id);
            const pid = th && cv.place ? slot('sr:' + r.id, th) : null;
            if (pid) cv.picture(pid, px, y, pw, TH, 10);
            else { cv.roundRect(px, y, pw, TH, 10, C.ph); tri(cv, px + pw / 2 + 2, y + TH / 2, 24, '#ffffff38'); }
            const lines = wrap(cv, String(r.title || ''));
            lines.forEach((l, k) => cv.text(l, x, y + TH + 32 + k * 30, 24, C.text, LITB));
            const my = y + TH + 32 + lines.length * 30 - 2;
            const meta = [r.seasonCount > 0 ? count(r.seasonCount, '{count} season', '{count} seasons') : null,
                r.episodeCount > 0 ? count(r.episodeCount, '{count} episode', '{count} episodes') : null].filter(Boolean).join(' · ');
            if (meta) cv.text(fit(cv, meta, 20, TW, LIT), x, my, 20, C.dim, LIT);
        }
        // an episode tile: its still (320 x 180), its title in two lines, "S1 E3" under
        function drawEpTile(cv, r, x, y, key) {
            if (key === focusKey) focusCard(cv, x, y);
            const e = r.ep, th = model.libThumbs['ep:' + e.id];
            if (th === undefined) model.wantLibThumb('ep', e.id);
            const pid = th && cv.place ? slot('ep:' + e.id, th) : null;
            if (pid) cv.picture(pid, x, y, TW, TH, 12);
            else { cv.roundRect(x, y, TW, TH, 12, C.ph); tri(cv, x + TW / 2 + 2, y + TH / 2, 24, '#ffffff38'); }
            const lines = wrap(cv, String(r.title || ''));
            lines.forEach((l, k) => cv.text(l, x, y + TH + 32 + k * 30, 24, C.text, LITB));
            const my = y + TH + 32 + lines.length * 30 - 2;
            const meta = libSub(r);
            if (meta) cv.text(fit(cv, meta, 20, TW, LIT), x, my, 20, C.dim, LIT);
        }
        // a movie tile (no picture yet): its title in a card, its year under
        function drawMovieTile(cv, r, x, y, key) {
            if (key === focusKey) focusCard(cv, x, y);
            cv.roundRect(x, y, TW, TH, 12, C.ph);
            const lines = wrap(cv, String(r.title || ''));
            lines.slice(0, 3).forEach((l, k) => cv.text(l, x + 16, y + 56 + k * 34, 26, C.text, LITB));
            if (r.year) cv.text(String(r.year), x + 16, y + TH - 18, 22, C.dim, LIT);
        }
        const episodeRec = (x, st) => ({ id: 'lib-' + x.id, title: x.episodeTitle || translate('Episode') + ' ' + x.episode,
            channel: st, duration_s: 0, meta: ['S' + x.season + ' E' + x.episode], ep: x });
        const movieRec = (x) => ({ id: 'lib-' + x.id, title: String(x.title || ''), channel: '', duration_s: 0, meta: x.year ? [String(x.year)] : [], year: x.year });
        const libFail = (cv, st) => say(cv, translate('The AniDownloader server is not reachable'), st.msg || st.error);

        // TV: the series, as posters; tapped: its episodes
        PAGES.tv = (cv) => {
            if (!model.connected) return say(cv, OFF, OFF2);
            if (!model.can('library')) return say(cv, translate('The TV library needs a newer rideani-d on the car'));
            const s = model.series;
            if (!s) model.reqSeries();   // (the first draw; each entry asks again, see show)
            if (!s || (s.loading && !s.items.length)) return say(cv, translate('Loading...'));
            if (s.error) return libFail(cv, s);
            if (!s.items.length) return say(cv, translate('No TV series yet'), translate('Series from the AniDownloader server show here'));
            drawPage(cv, [{ title: translate('TV'), sub: count(s.items.length, '{count} series', '{count} series'), items: s.items, grid: true, draw: drawSeriesTile,
                open: (r) => { openSeries = { id: r.id, title: String(r.title || '') }; show('series'); } }]);
        };
        // one series' episodes, a grid of stills
        PAGES.series = (cv) => {
            if (!model.connected) return say(cv, OFF, OFF2);
            if (!openSeries) return say(cv, translate('No series chosen'));
            const id = openSeries.id, e = model.episodes[id];
            if (!e) model.reqEpisodes(id);
            if (!e || (e.loading && !e.items.length)) return say(cv, translate('Loading...'));
            if (e.error) return libFail(cv, e);
            if (!e.items.length) return say(cv, translate('No episodes here yet'));
            const rows = e.items.map((x) => episodeRec(x, openSeries.title));
            drawPage(cv, [{ title: openSeries.title, sub: count(rows.length, '{count} episode', '{count} episodes'), items: rows, grid: true, draw: drawEpTile }]);
        };
        // Movies: the movie list, a grid of cards; tapped: played
        PAGES.movies = (cv) => {
            if (!model.connected) return say(cv, OFF, OFF2);
            if (!model.can('library')) return say(cv, translate('The movie library needs a newer rideani-d on the car'));
            const m = model.movies;
            if (!m) model.reqMovies();
            if (!m || (m.loading && !m.items.length)) return say(cv, translate('Loading...'));
            if (m.error) return libFail(cv, m);
            if (!m.items.length) return say(cv, translate('No movies here yet'), translate('Movies from the AniDownloader server show here'));
            drawPage(cv, [{ title: translate('Movies'), sub: count(m.items.length, '{count} movie', '{count} movies'), items: m.items.map(movieRec), grid: true, draw: drawMovieTile }]);
        };

        // a shelf's arrow for touch: shifts it by four tiles. Its target goes before the tiles' (a tap on it is not
        // the tile under it), the drawing after them (returned: drawn by the caller once the tiles are)
        function chevron(cv, cx, cy, dir, run, key) {
            cv.target(cx - 32, cy - 32, 64, 64, run, key, 32);
            return () => {
                cv.circle(cx, cy, 32, '#00000099'); cv.circle(cx, cy, 29, key === focusKey ? '#ffffff' : '#303030');
                cv.polyline([[cx - 5 * dir, cy - 11], [cx + 6 * dir, cy], [cx - 5 * dir, cy + 11]], 4.5, key === focusKey ? '#0f0f0f' : '#ffffff');
            };
        }

        /*
         * A browsing page: rows of tiles, each a shelf (its own sideways offset, a title) or a grid's row of four.
         * sections [{ title, items, grid }]. Scrolls up and down (a finger, the controller); targets for the tiles
         * shown and one more past each edge of a shelf, on every row, drawn or not (the knob turns through all of
         * them, whatever the page's scroll; onPageFocus brings the one it is on into view). Keys: <mode letter>:<row>:<video id>.
         */
        const view = {};                                  // mode -> { sy, off: { row: first tile shown } }
        const vs = (m) => view[m] || (view[m] = { sy: 0, max: 0, off: {} });
        let laid = { mode: null, rows: [], viewH: 0, where: {} }, focusKey = null;
        function layout(sections) {
            const rows = [];
            let y = 10;
            sections.forEach((sc) => {
                const chunks = sc.grid ? [] : [sc.items];
                if (sc.grid) for (let i = 0; i < sc.items.length; i += PER_ROW) chunks.push(sc.items.slice(i, i + PER_ROW));
                chunks.forEach((items, k) => {
                    const title = k === 0 ? sc.title : null, h = (title ? HEAD_H : 0) + TILE_H + (sc.grid && k < chunks.length - 1 ? GRID_GAP : SHELF_GAP);
                    // all: what a tile played goes on with (autoplay): a grid's whole list, not its row of four
                    rows.push({ title, sub: k === 0 ? sc.sub : null, items, all: sc.items, y, h, hs: !sc.grid && items.length > PER_ROW, chan: !!sc.chan, pl: !!sc.pl, draw: sc.draw, open: sc.open });
                    y += h;
                });
            });
            return { rows, h: y };
        }
        function drawPage(cv, sections) {
            const st = vs(mode), bottom = H + (cv.own ? cv.extra : 0), viewH = bottom - TOP, L = layout(sections);
            st.max = Math.max(0, L.h - viewH);
            st.sy = Math.max(0, Math.min(st.max, st.sy));
            const where = {}, letter = mode[0];
            const ys = L.rows.map((r) => TOP + r.y - st.sy);
            const vis = L.rows.map((r, i) => ys[i] + r.h > TOP && ys[i] < bottom);
            const after = [];
            cv.clip(RAIL_W, TOP, W - RAIL_W, bottom - TOP);
            L.rows.forEach((row, ri) => {
                const y = ys[ri], shown = vis[ri], n = row.items.length, ty = y + (row.title ? HEAD_H : 0);
                if (row.title && shown) {
                    const tw = cv.text(fit(cv, row.title, 30, 1100, LITB), X0, y + 34, 30, '#ffffff', LITB);
                    if (row.sub) cv.text(row.sub, X0 + tw + 18, y + 34, 22, C.dim, LIT);
                }
                const max = row.hs ? n - PER_ROW : 0, off = Math.max(0, Math.min(max, st.off[ri] || 0));
                st.off[ri] = off;
                // touch: arrows where tiles are hidden (recorded first: a tap on one is not the tile under it)
                if (cv.own && shown && row.hs) {
                    if (off > 0) after.push(chevron(cv, X0 + 4, ty + TH / 2, -1, () => { st.off[ri] = Math.max(0, off - PER_ROW); dirty = true; }, letter + ':' + ri + ':<'));
                    if (off < max) {
                        if (!FILL) after.push(() => { for (let k = 0; k < 6; k++) cv.fillRect(W - 108 + k * 16, ty - 10, 16, TILE_H + 16, [15, 15, 15, Math.round(255 * (0.3 + k * 0.14))]); });
                        after.push(chevron(cv, W - 48, ty + TH / 2, 1, () => { st.off[ri] = Math.min(max, off + PER_ROW); dirty = true; }, letter + ':' + ri + ':>'));
                    }
                }
                // every tile a target (the knob enters a row at its first tile, whatever its offset), the ones in view drawn
                for (let i = 0; i < n; i++) {
                    const r = row.items[i], x = X0 + (i - off) * PITCH, key = letter + ':' + ri + ':' + r.id;
                    if (shown && i >= off - 1 && i <= off + PER_ROW && x + TW > RAIL_W && x < W) (row.draw || drawTile)(cv, r, x, ty, key);
                    const run = r.act ? () => r.act() : row.open ? () => row.open(r) : () => play(r.id, r, row.all);
                    if (cv.own) { cv.target(x - 10, ty - 10, TW + 20, TILE_H + 16, run, key, 18); where[key] = { ri, i }; }
                }
            });
            after.forEach((fn) => fn());
            cv.noclip();
            laid = { mode, rows: L.rows, viewH, where };
            // a finger drags the page; the knob goes tile to tile (onPageFocus scrolls), no page-wide scroll place
            if (cv.own && st.max > 0) cv.scroll = { tiles: true };
        }
        // the controller on a tile: its shelf turned and the page scrolled so that it shows whole
        if (ctx.onPageFocus) ctx.onPageFocus((key, how) => {
            if (key !== focusKey) dirty = true;
            focusKey = key;
            if (key && key.indexOf('ov:') === 0) { wake(); return; }      // the controller in the player: its overlay (and the pane's place it is on, in view)
            if (how === 'pointer') return;                                 // the pointer picks what shows: the page stays put
            const w = key && laid.mode === mode && laid.where[key];
            if (!w) return;
            const st = vs(mode), row = laid.rows[w.ri];
            if (row.hs) {
                const off = st.off[w.ri] || 0;
                if (w.i < off) st.off[w.ri] = w.i; else if (w.i > off + PER_ROW - 1) st.off[w.ri] = w.i - PER_ROW + 1;
            }
            const top = row.y - 8, bot = row.y + row.h;
            if (top < st.sy) st.sy = Math.max(0, top); else if (bot > st.sy + laid.viewH) st.sy = Math.min(st.max, bot - laid.viewH);
            dirty = true;
        });
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (!browsing()) return false;
            const st = vs(mode), y = Math.max(0, Math.min(st.max, st.sy + dy)), moved = y !== st.sy;
            st.sy = y;
            if (moved) dirty = true;
            return moved;
        });

        // a message in the middle of the page (RideAni's mark over it), a grey line under it
        let MID = (RAIL_W + W) / 2;
        // "fill" draws the page from the screen's left edge, under the HMI's back arrow column (x 0..84), whose
        // taps stay the HMI's (they close the app): the rail, the tiles and the pages start right of it
        function inset(cv) {
            const pl = cv.place;
            // taps start at touchX (the kit: 0 where the renderers give fill apps the back column, else HMI.left)
            const fill = !!(pl && pl.scale && pl.ox === 0 && pl.oy === 0), tx = pl && pl.touchX !== undefined ? pl.touchX : HMI.left;
            RX = pl && pl.scale ? Math.max(0, Math.ceil((tx - pl.ox) / pl.scale) + 4 - 16) : 0;   // (16: the rail's targets' left)
            FILL = fill || RX > 0; RAIL_W = RAIL0 + RX; X0 = TILE_X + RX; MID = (RAIL_W + W) / 2;
            // fill: the whole screen is the app's, so the page starts near the top and four tiles reach the right edge
            // (W - 16; a shelf's next arrow sits over the fourth tile); otherwise four tiles and the fifth peeking
            if (fill && !RX) { TOP = 12; TW = 342; TH = 192; PITCH = 368; } else if (RX) { TOP = 12; TW = 328; TH = 184; PITCH = 354; } else { TOP = 38; TW = 320; TH = 180; PITCH = 348; }
            TILE_H = TH + 98;
        }
        function say(cv, msg, sub) {
            if (browsing()) logo(cv, MID, 200, 76);
            cv.text(fit(cv, msg, 34, 1360, LIT), browsing() ? MID : W / 2, 290, 34, '#ffffff', { literal: true, align: 'center' });
            if (sub) cv.text(fit(cv, sub, 24, 1360, LIT), browsing() ? MID : W / 2, 336, 24, C.dim, { literal: true, align: 'center' });
        }
        let OFF = translate('The RideAni service (rideani-d) is not running');
        let OFF2 = translate('Install the RideAni service (rideani-d) from the MGU Store');
        PAGES.health = require('./health')({ model, say, fit, t: whole, message: whole, count, C, focus: () => focusKey, edge: () => (FILL ? RX === 0 : null), get X0() { return X0; }, get TOP() { return TOP; }, H, W, get OFF() { return OFF; }, get OFF2() { return OFF2; } });
        let OFFLINE = translate('The video service is not reachable - check the car\'s internet connection');
        // Send logs to the developer: the question (Send / Cancel), Sending..., the code, or why not
        function drawLogs(cv) {
            if (!model.connected) return say(cv, OFF, OFF2);
            const l = model.logs || { state: 'confirm' };
            const btn = (x, label, key, fn, accent) => {
                const w = 300, h = 76, y = 400;
                cv.roundRect(x - w / 2, y, w, h, 38, key === focusKey ? '#ffffff' : accent ? C.red : C.card);
                cv.text(whole(label), x, y + 49, 30, key === focusKey ? '#0f0f0f' : '#ffffff', { literal: true, font: 'bold', align: 'center' });
                if (cv.own) cv.target(x - w / 2, y, w, h, () => { fn(); dirty = true; }, key, 38);
            };
            const send = () => { model.sendLogs(APP_VERSION); logWatch(); }, back = () => { model.dropLogs(); goBack(logsFrom); };
            if (l.state === 'sending') return say(cv, whole('Sending...'));
            if (l.state === 'sent') {
                say(cv, whole('Sent. Report code:'));
                cv.text(l.code, MID, 360, 54, '#ffffff', { literal: true, font: 'bold', spacing: 6, align: 'center' });
                if (cv.own) btn(MID, 'Close', 'logs:close', back);
                return undefined;
            }
            if (l.state === 'error') say(cv, whole(LOGS_ERR[l.msg] || LOGS_ERR.failed));
            else say(cv, whole('Send RideAni\'s recent logs to the developer?'), whole('Account details and the videos you watched are removed first.'));
            if (!cv.own) return cv.text(whole('To send them, press Send logs to the developer in the menu again'), MID, 390, 24, C.dim, { literal: true, align: 'center' });
            btn(MID - 180, l.state === 'error' ? 'Try again' : 'Send', 'logs:send', send, true);
            btn(MID + 180, 'Cancel', 'logs:cancel', back);
            return undefined;
        }
        // lines of at most maxW: breaks at spaces, and between Chinese characters (Chinese has no spaces)
        function paragraph(cv, text, size, maxW) {
            const ls = [];
            for (const tok of String(text).match(/[\u3000-\u9fff\uff00-\uffef]|[^\s\u3000-\u9fff\uff00-\uffef]+|\s+/g) || []) {
                const t = ls.length ? ls[ls.length - 1] + tok : tok;
                if (ls.length && cv.textWidth(t.replace(/\s+$/, ''), size, LIT) <= maxW) ls[ls.length - 1] = t;
                else if (!/^\s+$/.test(tok)) ls.push(tok);
            }
            return ls.map((l) => l.trim());
        }
        // the wrong-clock warning: drawn as the logs page; OK (or any other page) goes back to where it showed over
        function drawClock(cv) {
            const lines = paragraph(cv, whole(CLOCK_MSG, { date: model.clock || '?' }), 28, 1240);
            cv.text(whole('Security warning'), MID, 104, 34, C.amber, { literal: true, font: 'bold', align: 'center' });
            lines.slice(0, 6).forEach((l, i) => cv.text(l, MID, 160 + i * 40, 28, '#ffffff', { literal: true, align: 'center' }));
            if (!cv.own) return cv.text(whole('Pick any page to go on'), MID, 440, 24, C.dim, { literal: true, align: 'center' });
            const w = 300, h = 76, y = 410, f = focusKey === 'clock:ok';
            cv.roundRect(MID - w / 2, y, w, h, 38, f ? '#ffffff' : C.red);
            cv.text(whole('OK'), MID, y + 49, 30, f ? '#0f0f0f' : '#ffffff', { literal: true, font: 'bold', align: 'center' });
            cv.target(MID - w / 2, y, w, h, () => { goBack(clockFrom); dirty = true; }, 'clock:ok', 38);
            return undefined;
        }
        // the Video while driving disclaimer: I agree turns the setting on for real, Cancel (or any other page) turns it off
        function drawRisk(cv) {
            const lines = paragraph(cv, whole(RISK_MSG), 28, 1240);
            cv.text(whole('Video while driving'), MID, 104, 34, C.amber, { literal: true, font: 'bold', align: 'center' });
            lines.slice(0, 6).forEach((l, i) => cv.text(l, MID, 160 + i * 40, 28, '#ffffff', { literal: true, align: 'center' }));
            if (!cv.own) return cv.text(whole('Agreeing needs the touchscreen. Pick any page to leave it off'), MID, 440, 24, C.dim, { literal: true, align: 'center' });
            const btn = (x, label, key, fn, accent) => {
                const w = 300, h = 76, y = 410;
                cv.roundRect(x - w / 2, y, w, h, 38, key === focusKey ? '#ffffff' : accent ? C.red : C.card);
                cv.text(whole(label), x, y + 49, 30, key === focusKey ? '#0f0f0f' : '#ffffff', { literal: true, font: 'bold', align: 'center' });
                cv.target(x - w / 2, y, w, h, () => { fn(); dirty = true; }, key, 38);
            };
            btn(MID - 180, 'I agree', 'risk:ok', () => { riskAgreed = true; riskAsk = false; log.info('video while driving: agreed'); goBack(riskFrom); }, true);
            btn(MID + 180, 'Cancel', 'risk:cancel', () => goBack(riskFrom));
            return undefined;
        }
        function drawPlayer(cv) {
            cv.fillRect(0, TOP, W, H - TOP, videoShown ? '#000000' : C.bg);
            if (videoShown) cv.fillRect(BOX.x, BOX.y, BOX.w, BOX.h, '#000000');
            if (videoShown) cv.video(VID, ...vbox(BOX.x, BOX.y, BOX.w, BOX.h), 0);
            // 0.2.0: the subtitle line at the play position, over a dark strip near the bottom (text only)
            const subLines = videoShown && model.subtitleAt ? String(model.subtitleAt(model.elapsed) || '').split('\n') : [];
            // 0.1.47: no background strip; each line centred across the picture
            {
                const size = 42, lh = 54, top = BOX.y + BOX.h - 60 - subLines.length * lh;   // 0.1.50: 42
                subLines.forEach((ln, i) => {
                    const t = fit(cv, ln, size, BOX.w - 80, LIT);
                    subText(cv, t, BOX.x + Math.round((BOX.w - cv.textWidth(t, size, LIT)) / 2), top + size + i * lh, size, LIT);
                });
            }
            const cx = BOX.x + BOX.w / 2, cy = BOX.y + BOX.h / 2 - 10, bot = BOX.y + BOX.h;
            // the title and channel over a scrim at the top
            if (model.title) {
                cv.gradientRect(BOX.x, BOX.y, BOX.w, 130, [[0, '#000000d0'], [1, '#00000000']]);
                const it = model.item(model.id);
                cv.text(fit(cv, model.title, 30, BOX.w - 60, LITB), BOX.x + 30, BOX.y + 48, 30, '#ffffff', LITB);
                if (it && it.channel) cv.text(fit(cv, it.channel, 22, BOX.w - 60, LIT), BOX.x + 30, BOX.y + 82, 22, '#cccccc', LIT);
            }
            let mid = null;
            if (!model.connected) mid = translate('The RideAni service (rideani-d) is not running');
            else if (model.state === 'preparing') {
                const p = Math.max(0, Math.min(100, model.pct || 0));
                cv.circle(cx, cy - 20, 54, '#00000099');
                cv.arc(cx, cy - 20, 44, 52, 0, 360, '#ffffff26');
                if (p > 0) cv.arc(cx, cy - 20, 44, 52, 0, p * 3.6, C.red, { round: true });
                cv.text(Math.round(p) + '%', cx, cy - 10, 30, '#ffffff', { literal: true, font: 'bold', align: 'center' });
                cv.text(prepText(), cx, cy + 82, 26, '#dddddd', { literal: true, align: 'center' });
            } else if (model.state === 'error') mid = translate('Error: ') + (model.error ? whole(model.error) : translate('playback stopped'));
            else if (!model.active()) mid = model.state === 'ended' ? translate('Finished') : translate('Pick a video on Home or Search');
            else if (noVideo()) mid = translate('Video stops while driving - the sound plays on');
            else if (model.state === 'playing' && model.videoFailed) mid = translate('Error: ') + translate('the picture failed - sound only');
            else if (model.state === 'playing' && model.buffering) mid = translate('Loading...');   // 0.1.24
            else if (!cv.place || !gpu()) mid = translate('The picture needs the GPU renderer (mgu-render) - the sound plays');
            else if (!videoShown) mid = translate('Starting the picture...');
            if (model.state === 'paused' && !mid) { cv.circle(cx, cy, 60, '#000000a0'); cv.arc(cx, cy, 57, 60, 0, 360, '#ffffff50'); tri(cv, cx + 5, cy, 46, '#ffffff'); }
            if (mid) {
                if (model.state === 'paused') { cv.circle(cx, cy - 40, 46, '#000000a0'); tri(cv, cx + 4, cy - 40, 36, '#ffffff'); }
                cv.text(fit(cv, mid, 34, 1500, LIT), W / 2, BOX.y + BOX.h / 2 + (model.state === 'paused' ? 50 : 12), 34, '#ffffff', { literal: true, align: 'center' });
                if (offlineHint()) cv.text(fit(cv, offlineHint(), 26, 1500, LIT), W / 2, BOX.y + BOX.h / 2 + 56, 26, '#ffd27a', { literal: true, align: 'center' });
            }
            // 0.1.35: the service's last log lines over the video's top-left, small: where a playback stops, seen on the screen
            if (model.tail && model.tail.length) model.tail.forEach((l, i) => cv.text(l, BOX.x + 14, BOX.y + 26 + i * 22, 18, '#ffffffd0', { literal: true }));
            // the progress bar at the bottom: the track, the part played, the scrubber; the times under it
            if (model.total > 0 && model.active() && model.state !== 'preparing') {
                cv.gradientRect(BOX.x, bot - 120, BOX.w, 120, [[0, '#00000000'], [1, '#000000d8']]);
                const tx = BOX.x + 30, tw = BOX.w - 60, ty = bot - 62, k = Math.min(1, model.elapsed / model.total), fx = tx + Math.round(tw * k);
                cv.roundRect(tx, ty, tw, 6, 3, '#ffffff55');
                cv.roundRect(tx, ty, fx - tx, 6, 3, C.red);
                cv.circle(fx, ty + 3, 9, C.red);
                cv.text(clock(model.elapsed), tx, bot - 20, 24, '#ffffff', LITB);
                cv.text(clock(model.total), tx + tw, bot - 20, 24, '#dddddd', { literal: true, font: 'bold', align: 'right' });
            }
        }
        /*
         * The player where the kit runs the screen: the video over the whole surface (no header, no bar), the
         * overlay over it, drawn in screen px / scale (sharp text) at the screen's origin. Its targets go back into
         * the page's px (dx, dy). Hidden, the same keys cover the whole screen and only show it again (the
         * controller stays on its key, so a turn or a press wakes it; a tap anywhere too).
         */
        const OVK = ['ov:back', 'ov:close', 'ov:rw', 'ov:play', 'ov:ff', 'ov:zoom', 'ov:bar', 'ov:subm', 'ov:subp'];
        const ovKeys = () => {
            const k = OVK.slice();
            return model.can('download') && model.id ? k.slice(0, 1).concat('ov:dl', k.slice(1)) : k;
        };
        // a play failed with no internet while downloads are on the car: where they are
        const offlineHint = () => (model.state === 'error' && model.errorOffline && model.downloaded().length ? translate('Downloaded videos still play - Library') : null);
        // podcast mode (driving): artwork, title, chapter, the bar with chapter ticks and skipped segments, controls
        // a glove can hit (-10 s, play/pause, +10 s (held: previous / next), Close), the next video, a skipped-sponsor notice
        function drawPodcast(cv, SW, SH, LX, tg, run, live) {
            cv.fillRect(0, 0, SW, SH, C.bg);
            const x0 = LX + 46, top = 40, ch = model.channel || (model.item(model.id) || {}).channel;
            cv.text('RideAni', x0, top + 30, 34, '#ffffff', LITB);
            const chip = translate('Podcast mode · driving'), cw = cv.textWidth(chip, 22, LIT) + 40;
            cv.roundRect(x0 + 170, top, cw, 40, 20, C.ph);
            cv.text(chip, x0 + 170 + cw / 2, top + 28, 22, C.dim, { literal: true, align: 'center' });
            cv.text(translate('Video returns when parked'), SW - 60, top + 28, 22, '#717171', { literal: true, align: 'right' });
            // laid out from the bottom: the notice / up-next row, the controls, the bar; the artwork takes what is left
            const cy = SH - 178, by = cy - 128, ay = top + 72, ah = Math.max(120, by - 56 - ay), aw = Math.round(ah * 16 / 9), ax = x0;
            const th = model.thumbs[model.id];
            if (!th) model.wantThumb(model.id);
            const pid = th && cv.place ? slot(model.id, th) : null;
            if (pid) cv.picture(pid, ax, ay, aw, ah, 24); else { cv.roundRect(ax, ay, aw, ah, 24, C.ph); tri(cv, ax + aw / 2 + 4, ay + ah / 2, 50, '#ffffff38'); }
            // title block
            const tx = ax + aw + 70, tw = SW - tx - 60;
            if (ch) cv.text(fit(cv, ch, 28, tw, LIT), tx, ay + 30, 28, C.dim, LIT);
            const words = String(model.title || model.id || '').split(/\s+/).filter(Boolean);
            let l1 = '', i = 0;
            for (; i < words.length; i++) { const t = l1 ? l1 + ' ' + words[i] : words[i]; if (l1 && cv.textWidth(t, 44, LITB) > tw) break; l1 = t; }
            [fit(cv, l1, 44, tw, LITB), fit(cv, words.slice(i).join(' '), 44, tw, LITB)].filter(Boolean).forEach((l, k) => cv.text(l, tx, ay + 84 + k * 52, 44, '#ffffff', LITB));
            const chap = model.chapter();
            if (chap) cv.text(fit(cv, chap, 28, tw, LIT), tx, ay + ah - 6, 28, '#3ea6ff', LIT);
            // the bar
            const bw = SW - x0 - 60, tot = model.total, ex = model.extras && model.extras.id === model.id ? model.extras : null;
            const at = (ms) => x0 + Math.round(bw * Math.min(1, tot ? ms / tot : 0));
            let barT = null;                // the bar's target, recorded last: the knob seeks there, so turning ends on it
            cv.roundRect(x0, by, bw, 10, 5, '#3f3f3f');
            if (tot > 0) {
                const el = shownAt(), bf = focusKey === 'ov:bar';
                cv.roundRect(x0, by, Math.max(10, at(el) - x0), 10, 5, C.red);
                if (ex) ex.chapters.forEach((k) => { if (k[0] > 0) cv.fillRect(at(k[0]) - 2, by, 4, 10, C.bg); });
                if (bf) cv.circle(at(el), by + 5, 24, '#3ea6ff');
                cv.circle(at(el), by + 5, bf || scrub ? 18 : 14, C.red);
                barT = () => tg(x0 - 10, by - 36, bw + 20, 80, run(() => model.toggle()), 'ov:bar', 0, turnSeek);
                seekBar = { x0, w: bw, y0: by - 40, y1: by + 50, s: cv.place.scale };
                scrubBubble(cv, at(el), by - 6);
                cv.text(clock(el), x0, by + 50, 26, C.dim, LIT);
                cv.text('-' + clock(tot - el), x0 + bw, by + 50, 26, C.dim, { literal: true, align: 'right' });
            } else if (model.state === 'preparing') cv.text(prepText(), x0, by + 50, 26, C.dim, LIT);
            // controls
            const mid = x0 + bw / 2 + 100;                        // four buttons: previous, play, next, Close
            const big = (key, x, r, light, fn, glyph, hold) => {
                const f = focusKey === key;
                cv.circle(x, cy, r, f ? '#3ea6ff' : light ? '#ffffff' : C.ph);
                glyph(light && !f ? C.bg : '#ffffff');
                tg(x - r - 10, cy - r - 10, 2 * r + 20, 2 * r + 20, run(fn), key, r + 10, undefined, hold);
            };
            // -10 s / +10 s; held, previous / next video, as the overlay's
            const skip = (key, x, dir) => big(key, x, 58, false, () => model.skip(dir * 10000), (c) => {
                if (!skipHeld(dir)) { cv.text(dir < 0 ? '-10' : '+10', x, cy + 14, 38, c, { literal: true, font: 'bold', align: 'center' }); return; }
                cv.quad([[x - 18 * dir, cy - 26], [x - 18 * dir, cy + 26], [x + 16 * dir, cy], [x - 18 * dir, cy - 26]], c);
                cv.fillRect(dir > 0 ? x + 17 : x - 26, cy - 26, 9, 52, c);
            }, skipBtn(dir));
            if (live) {
                skip('ov:rw', mid - 300, -1);
                big('ov:play', mid - 100, 72, true, () => model.toggle(), (c) => {
                    if (model.state === 'paused') tri(cv, mid - 92, cy, 60, c);
                    else { cv.roundRect(mid - 124, cy - 32, 16, 64, 4, c); cv.roundRect(mid - 92, cy - 32, 16, 64, 4, c); }
                });
                skip('ov:ff', mid + 100, 1);
            }
            else if (model.state === 'error' && model.id) big('ov:play', mid - 100, 72, true, again, (c) => retryGlyph(cv, mid - 100, cy, 30, c));
            if (model.active()) {
                // Close, after the other controls
                const kx = mid + 300;
                big('ov:close', kx, 58, false, closeVideo, (c) => xGlyph(cv, kx, cy, 20, c));
            }
            if (queue.length) {
                const up = translate('Up next') + '  ·  ' + String(queue[0].title || queue[0].id), uw = Math.min(700, cv.textWidth(up, 26, LIT) + 50);
                cv.roundRect(SW - 60 - uw, SH - 96, uw, 64, 16, '#1c1c1c');
                cv.text(fit(cv, up, 26, uw - 50, LIT), SW - 60 - uw + 25, SH - 54, 26, '#dddddd', LIT);
            }
            if (resumePill(cv, x0, SH - 100, 72, 30, tg, run)) {
                // (the resume notice)
            } else if (model.toast && Date.now() < model.toast.until) {
                const tt = model.toast.warn ? model.toast.text : translate(model.toast.text), w2 = cv.textWidth(tt, 26, LIT) + 60, wn = model.toast.warn;
                cv.roundRect(x0, SH - 96, w2, 64, 32, wn ? '#4a3a10' : '#1f3d1f');
                cv.text(tt, x0 + 30, SH - 54, 26, wn ? '#ffd27a' : '#7ee07e', LIT);
            }
            if (model.state === 'error') cv.text(fit(cv, translate('Error: ') + (model.error ? whole(model.error) : translate('playback stopped')), 28, bw, LIT), x0, SH - 54, 28, '#ff6b6b', LIT);
            if (barT) barT();
        }
        let removeArmed = null;   // {id, t}: the player's Downloaded pressed once (ov:dl)
        function drawFull(cv) {
            const pl = cv.place, s = pl.scale, FW = pl.w / s, SH = pl.h / s, dx = pl.ox / s, dy = pl.oy / s;
            let SW = FW;                                   // the video's part: all of it, or left of the side pane
            cv.chrome = null;              // no header or bar composed over it (display.js present)
            // read: the page stays placed as the browsing pages (reaching down), so oy, and the targets with it, hold
            void cv.extra;
            const ctls = [];                               // the controls this frame shows (a double tap on them is theirs)
            const tg = (x, y, w, h, run, key, r, turn, hold) => { ctls.push({ x, y, w, h }); return cv.target(x - dx, y - dy, w, h, run, key, r, turn, hold); };
            cv.xf(1, 0, 0).fillRect(0, 0, pl.w, pl.h, '#000000');
            seekBar = null;                                // (set again where this frame draws the bar)
            const pod = model.active() && noVideo();   // driving: podcast mode (no picture, big controls, always shown)
            picArea = pod ? null : { SW, s, ctls };        // double taps: the video player only (podcast mode has its big buttons)
            if (videoShown && !pod) cv.video(VID, ...vbox(0, 0, pl.w, pl.h), 0);
            // 0.1.46: the full-screen player (the car's own screen) draws the subtitle here, in device px right after the picture
            if (videoShown && !pod) {
                const subs = model.subtitleAt ? String(model.subtitleAt(model.elapsed) || '').split('\n') : [];
                const fsz = Math.round(42 * s), flh = Math.round(54 * s);   // 0.1.50: 42 (was 34 in 0.1.46)
                // 0.1.47: no background strip; each line centred across the picture
                const top = pl.h - Math.round(60 * s) - subs.length * flh;
                subs.forEach((ln, i) => {
                    const t = fit(cv, ln, fsz, SW * s - Math.round(80 * s), LIT);
                    subText(cv, t, Math.round((SW * s - cv.textWidth(t, fsz, LIT)) / 2), top + fsz + i * flh, fsz, LIT);
                });
            }
            if (!overlay() && !pod) {
                cv.xf(); ovKeys().forEach((k) => tg(0, 0, SW, SH, wake, k, 0, k === 'ov:bar' ? turnSeek : undefined));
                picArea.ctls = [];                         // (hidden: those keys only wake it, no control under a tap)
                return;
            }
            cv.xf(s, 0, 0);
            const LX = HMI.left / s, act = model.active(), live = model.state === 'playing' || model.state === 'paused';
            const cx = SW / 2, cy = SH / 2 - 6, run = (fn) => () => { fn(); wake(); };
            if (pod) { drawPodcast(cv, SW, SH, LX, tg, run, live); hmiIcons(cv); return; }
            // a round control: dark, white when the controller is on it (its glyph dark then)
            const ctl = (key, x, y, r, fn, glyph, hold) => {
                const f = focusKey === key;
                cv.circle(x, y, r, f ? '#ffffff' : '#00000099');
                glyph(f ? '#0f0f0f' : '#ffffff');
                tg(x - r - 6, y - r - 6, 2 * r + 12, 2 * r + 12, run(fn), key, r + 6, undefined, hold);
            };
            // top: back to the list, the title and channel over a scrim
            cv.gradientRect(0, 0, SW, 160, [[0, '#000000d8'], [1, '#00000000']]);
            const bx = LX + 44, by = 52, topAt = cv.targets.length;
            ctl('ov:back', bx, by, 30, () => goBack(browse), (c) => cv.polyline([[bx + 5, by - 12], [bx - 7, by], [bx + 5, by + 12]], 5, c));
            const ch = model.channel || (model.item(model.id) || {}).channel;
            // top right, Download (cap download), left of On phone: a press downloads the video; on one downloaded (or on its
            // way), the first press asks "Press again to remove" for 5 s (as Sign out), the second removes it
            let tright = SW - 64;
            if (model.id && model.can('download')) {
                const sv = model.saved(model.id), dlx = SW - 150 - 42 - cv.textWidth(translate('On phone'), 24, LIT) - 70;
                const armed = !!removeArmed && removeArmed.id === model.id && !!sv && !sv.error;
                const label = armed ? translate('Press again to remove') : !sv ? translate('Download') : sv.ready ? translate('Downloaded') : dlText(sv);
                ctl('ov:dl', dlx, by, 30, () => {
                    if (!sv || sv.error) { model.download(model.id, String(settings.get('quality') || 'auto')); return; }
                    if (removeArmed) clearTimeout(removeArmed.t);
                    if (armed) { removeArmed = null; model.remove(model.id); return; }
                    const a = removeArmed = { id: model.id, t: setTimeout(() => { if (removeArmed === a) { removeArmed = null; dirty = true; } }, 5000) };
                }, (c) => {
                    if (sv && sv.ready) cv.polyline([[dlx - 12, by], [dlx - 3, by + 10], [dlx + 13, by - 9]], 5, c);
                    else { cv.line(dlx, by - 15, dlx, by + 4, 4, c); cv.polyline([[dlx - 9, by - 5], [dlx, by + 5], [dlx + 9, by - 5]], 4, c); cv.roundRect(dlx - 13, by + 10, 26, 4, 2, c); }
                    if (sv && !sv.ready && !sv.error && sv.pct > 0) cv.arc(dlx, by, 27, 31, 0, sv.pct * 3.6, C.red, { round: true });
                });
                const lw = cv.textWidth(label, 24, LIT);
                cv.text(label, dlx - 42, by + 9, 24, sv && sv.error ? '#ff8a80' : '#ffffff', Object.assign({}, LIT, { align: 'right' }));
                tright = dlx - 42 - lw - 24;
            }
            if (model.title) cv.text(fit(cv, model.title, 30, Math.min(SW - LX - 160, tright - LX - 96), LITB), LX + 96, by - 4, 30, '#ffffff', LITB);
            if (ch) cv.text(fit(cv, ch, 22, Math.min(SW - LX - 300, tright - LX - 96), LIT), LX + 96, by + 30, 22, '#cccccc', LIT);
            // laid out from the right, so declared out of order: the knob goes through them as they read, left to right
            cv.targets.splice(topAt, Infinity, ...cv.targets.slice(topAt).sort((p, q) => p.x - q.x));
            // middle left, Close: the video ends and the list shows again (mirrors Quality / Zoom on the right)
            if (act) {
                const kx = LX + 150;
                ctl('ov:close', kx, cy, 42, closeVideo, (c) => xGlyph(cv, kx, cy, 15, c));
                cv.text(translate('Close'), kx, cy + 76, 22, '#dddddd', { literal: true, align: 'center' });
            }
            // middle: -10 s, play / pause, +10 s (held: previous / next); preparing: the ring with the percentage
            let mid = null;
            if (!model.connected) mid = OFF;
            else if (model.state === 'error') mid = translate('Error: ') + (model.error ? whole(model.error) : translate('playback stopped'));
            const up = upNext;
            if (up) {
                mid = message('Up next in {seconds} s: {title}', { seconds: Math.max(1, Math.ceil((nextAt - Date.now()) / 1000)), title: up.title || up.id });
                ctl('ov:play', cx, cy, 58, () => { nextAt = 1; }, (c) => tri(cv, cx + 5, cy, 46, c));
            } else if (!act && model.state !== 'error') mid = model.state === 'ended' ? translate('Finished') : translate('Pick a video on Home or Search');
            else if (noVideo()) mid = translate('Video stops while driving - the sound plays on');
            else if (!gpu()) mid = translate('The picture needs the GPU renderer (mgu-render) - the sound plays');
            else if (live && model.videoFailed) mid = translate('Error: ') + translate('the picture failed - sound only');
            else if (live && model.buffering) mid = translate('Loading...');   // 0.1.24: the sound is not there yet
            else if (live && !videoShown) mid = translate('Starting the picture...');
            if (model.state === 'preparing') {
                const p = Math.max(0, Math.min(100, model.pct || 0));
                cv.circle(cx, cy, 56, '#00000099');
                cv.arc(cx, cy, 44, 52, 0, 360, '#ffffff26');
                if (p > 0) cv.arc(cx, cy, 44, 52, 0, p * 3.6, C.red, { round: true });
                cv.text(Math.round(p) + '%', cx, cy + 10, 30, '#ffffff', { literal: true, font: 'bold', align: 'center' });
                cv.text(prepText(), cx, cy + 100, 26, '#dddddd', { literal: true, align: 'center' });
            } else if (live) {
                // -10 s / +10 s; held, previous / next video (#18: the button shows it, letting go takes it)
                const skip = (key, x, dir) => ctl(key, x, cy, 42, () => model.skip(dir * 10000), (c) => {
                    if (skipHeld(dir)) {
                        cv.quad([[x - 14 * dir, cy - 20], [x - 14 * dir, cy + 20], [x + 12 * dir, cy], [x - 14 * dir, cy - 20]], c);
                        cv.fillRect(dir > 0 ? x + 13 : x - 20, cy - 20, 7, 40, c);
                        return;
                    }
                    cv.arc(x, cy, 19, 23.5, dir < 0 ? 0 : 60, dir < 0 ? 300 : 360, c);
                    cv.quad([[x - 1 * dir, cy - 29], [x + 9 * dir, cy - 21], [x - 1 * dir, cy - 13], [x - 1 * dir, cy - 29]], c);
                    cv.text('10', x, cy + 7, 18, c, { literal: true, font: 'bold', align: 'center' });
                }, skipBtn(dir));
                skip('ov:rw', cx - 210, -1);
                ctl('ov:play', cx, cy, 58, () => model.toggle(), (c) => {
                    if (model.state === 'paused') tri(cv, cx + 5, cy, 46, c);
                    else if (model.buffering && !model.videoFailed) cv.arc(cx, cy, 20, 27, 0, 300, c);   // 0.1.24: loading, not a pause
                    else { cv.roundRect(cx - 17, cy - 22, 12, 44, 3, c); cv.roundRect(cx + 5, cy - 22, 12, 44, 3, c); }
                });
                skip('ov:ff', cx + 210, 1);
                // 0.1.48: subtitle sync, 1 s a press: - (earlier) left of -10 s, + (later) right of +10 s; the value under them
                const subBtn = (key, x, d) => ctl(key, x, cy, 42, () => model.nudgeSub(d * 1000), (c) => {
                    cv.text((d < 0 ? '-' : '+') + '1', x, cy + 8, 24, c, { literal: true, font: 'bold', align: 'center' });
                });
                subBtn('ov:subm', cx - 300, -1);
                subBtn('ov:subp', cx + 300, 1);
                cv.text('SUB ' + ((model.subDelay || 0) / 1000 >= 0 ? '+' : '') + ((model.subDelay || 0) / 1000).toFixed(1) + ' s', cx + 300, cy + 66, 18, '#ffffff', { literal: true, font: 'bold', align: 'center' });
                // right: zoom (fill crops)
                const fl = settings.get('fill') !== false, zx = SW - 150;
                ctl('ov:zoom', zx, cy, 42, () => { settings.set('fill', !fl); model.fill(!fl); }, (c) => {
                    cv.strokeRoundRect(zx - 22, cy - 15, 44, 30, 4, 3, c);
                    if (fl) cv.fillRect(zx - 22, cy - 15, 44, 30, c); else cv.fillRect(zx - 12, cy - 15, 24, 30, c);
                });
                cv.text(translate(fl ? 'Unzoom' : 'Zoom'), zx, cy + 76, 22, '#dddddd', { literal: true, align: 'center' });
            } else if (model.state === 'error' && model.id && model.connected) {
                const tx = cx - 105, lx = cx + 105; // the pair centred under the title
                ctl('ov:play', tx, cy, 58, again, (c) => retryGlyph(cv, tx, cy, 26, c));
                cv.text(translate('Try again'), tx, cy + 100, 26, '#dddddd', { literal: true, align: 'center' });
                // beside it: the logs page (an arrow going up, out of the car)
                ctl('ov:logs', lx, cy, 42, openLogs, (c) => { cv.line(lx, cy + 15, lx, cy - 14, 5, c); cv.polyline([[lx - 12, cy - 2], [lx, cy - 14], [lx + 12, cy - 2]], 5, c); });
                cv.text(whole('Send logs'), lx, cy + 100, 26, '#dddddd', { literal: true, align: 'center' });
            } else if (model.state === 'ended' && model.id) {
                // 0.1.52: the video ended: a play button shows again, the same video from its start (the list stays behind Close)
                ctl('ov:play', cx, cy, 58, again, (c) => tri(cv, cx + 5, cy, 46, c));
                cv.text(translate('Play again'), cx, cy + 100, 26, '#dddddd', { literal: true, align: 'center' });
                // 0.1.53: the next video of the list, a button and its title under the picture's end (taps play it now)
                if (queue.length) {
                    const nx = cx + 230;
                    ctl('ov:next', nx, cy, 58, () => skipNext(false), (c) => {
                        tri(cv, nx - 8, cy, 40, c);
                        cv.fillRect(nx + 16, cy - 20, 7, 40, c);
                    });
                    cv.text(translate('Next'), nx, cy + 100, 26, '#dddddd', { literal: true, align: 'center' });
                    const nl = translate('Up next') + ': ' + String(queue[0].title || queue[0].id);
                    cv.text(fit(cv, nl, 26, SW - 2 * LX, LIT), cx, cy + 190, 26, '#ffffff', { literal: true, align: 'center' });
                }
            }
            if (mid) cv.text(fit(cv, mid, 30, SW - 2 * LX, LIT), cx, model.state === 'preparing' || live || up || ((model.state === 'error' || model.state === 'ended') && model.id) ? cy + 150 : cy + 10, 30, '#ffffff', { literal: true, align: 'center' });
            if (mid && offlineHint()) cv.text(fit(cv, offlineHint(), 26, SW - 2 * LX, LIT), cx, model.id ? cy + 196 : cy + 56, 26, '#ffd27a', { literal: true, align: 'center' });
            // bottom: the progress bar (the track, the part played, the scrubber) and the times; its target recorded
            // last (after Skip and Start over): the knob seeks there, so turning ends on it
            let barT = null;
            if (model.total > 0 && live) {
                cv.gradientRect(0, SH - 150, SW, 150, [[0, '#00000000'], [1, '#000000d8']]);
                const x0 = LX + 40, w = SW - x0 - 40, y = SH - 66, el = shownAt(), fx = x0 + Math.round(w * Math.min(1, el / model.total)), bf = focusKey === 'ov:bar';
                const at = (ms) => x0 + Math.round(w * Math.min(1, ms / model.total)), ex = model.extras && model.extras.id === model.id ? model.extras : null;
                cv.roundRect(x0, y, w, 6, 3, '#ffffff55');
                cv.roundRect(x0, y, fx - x0, 6, 3, C.red);
                if (ex) ex.chapters.forEach((c) => { if (c[0] > 0) cv.fillRect(at(c[0]) - 2, y, 4, 6, '#000000'); });
                if (bf) cv.circle(fx, y + 3, 18, '#ffffff');
                cv.circle(fx, y + 3, bf || scrub ? 14 : 10, C.red);
                barT = () => tg(x0 - 10, y - 34, w + 20, 70, run(() => model.toggle()), 'ov:bar', 0, turnSeek);
                seekBar = { x0, w, y0: y - 40, y1: y + 40, s };
                scrubBubble(cv, fx, y - 8);
                const tt0 = clock(el) + ' / ' + clock(model.total), tw = cv.textWidth(tt0, 24, LITB), chap = model.chapter();
                cv.text(tt0, x0, SH - 22, 24, '#ffffff', LITB);
                if (chap) cv.text(fit(cv, '·  ' + chap, 24, w - tw - 20, LIT), x0 + tw + 14, SH - 22, 24, '#dddddd', LIT);
            }
            const resumed = live && resumePill(cv, LX + 40, SH - 170, 60, 26, tg, run);
            if (!resumed && model.toast && Date.now() < model.toast.until && live) {
                const tt = model.toast.warn ? model.toast.text : translate(model.toast.text), tw2 = cv.textWidth(tt, 24, LIT) + 48, wn = model.toast.warn;
                cv.roundRect(LX + 40, SH - 150, tw2, 50, 25, wn ? '#4a3a10e6' : '#1f3d1fe6');
                cv.text(tt, LX + 64, SH - 116, 24, wn ? '#ffd27a' : '#7ee07e', LIT);
            }
            // a double tap's hint on its side: « 10 s / 20 s » (10 s a tap after the first)
            if (tapFx && Date.now() < tapFx.until) {
                const t = (tapFx.dir < 0 ? '«  ' : '') + tapFx.n * 10 + ' s' + (tapFx.dir > 0 ? '  »' : ''), tw = cv.textWidth(t, 34, LITB) + 56;
                const hx = tapFx.dir < 0 ? LX + 60 : SW - 60 - tw, hy = cy - 150;
                cv.roundRect(hx, hy, tw, 64, 32, '#000000b0');
                cv.text(t, hx + tw / 2, hy + 44, 34, '#ffffff', { literal: true, font: 'bold', align: 'center' });
            }
            if (barT) barT();
            hmiIcons(cv);
        }
        // the HMI's home and back arrow column: its taps stay the HMI's, but no black hole over the video;
        // the same two icons where the HMI has them (screen px), on the scrim
        function hmiIcons(cv) {
            cv.xf(1, 0, 0);
            cv.circle(44, 42, 30, '#00000099');
            cv.quad([[44, 26], [63, 43], [25, 43], [44, 26]], '#ffffff');   // the home mark (the HMI's)
            cv.fillRect(31, 41, 26, 19, '#ffffff'); cv.fillRect(40, 50, 8, 10, '#1a1a1a');
            cv.circle(52, 398, 30, '#00000099');
            cv.polyline([[60, 384], [46, 398], [60, 412]], 5, '#ffffff');
            cv.xf();
        }
        // the controller (in use) on a key this frame lacks - the page changed under it (a tile played, a question page
        // came up, the player went to podcast mode): onto the page's own place. Never onto I agree or Send: a push there acts
        const SAFE = { risk: 'risk:cancel', logs: 'logs:cancel', clock: 'clock:ok', player: 'ov:play' };
        // A question page just come up takes it onto its safe answer, even from the rail
        let focusMode = null;
        function keepFocus(cv) {
            const fresh = mode !== focusMode;
            focusMode = mode;
            if (!focusKey || !cv.own || !ctx.focus) return;
            const ks = cv.targets.map((x) => x.key), ask = fresh && /^(risk|logs|clock)$/.test(mode) && ks.indexOf(SAFE[mode]) >= 0;
            if (!ks.length || (ks.indexOf(focusKey) >= 0 && !ask)) return;
            const k = [SAFE[mode], backKey[mode]].find((x) => x && ks.indexOf(x) >= 0)
                || ks.find((x) => !/^rail:|:[<>]$|^risk:ok$|^logs:send$/.test(x)) || (ks.indexOf('rail:' + railSel()) >= 0 ? 'rail:' + railSel() : ks[0]);
            focusKey = k;
            setImmediate(() => ctx.focus(k));
        }
        let last = null, lastRev = -1, lastT = 0, upNext = null;
        function render() {
            const now = Date.now();
            upNext = autoNext();
            // the wrong-clock warning, the first time a page (not the player or the logs) is drawn this app session
            if (model.clock && !clockSeen && mode !== 'clock' && mode !== 'player' && mode !== 'logs' && mode !== 'risk') { clockFrom = mode; show('clock'); }
            else if (mode === 'clock' && !model.clock) goBack(clockFrom);   // set right meanwhile
            // redraw on a change (and 4 times a second); unchanged, the same frame again keeps the layer alive (>= 1 message/s)
            if (!last || dirty || model.rev !== lastRev || now - lastT > 250) {
                dirty = false; lastRev = model.rev; lastT = now;
                const cv = ctx.canvas(W, H).clear(C.bg);
                frameNo++;
                inset(cv);
                if (mode === 'player' && cv.own && cv.place && cv.place.full) drawFull(cv);
                else {
                    if (browsing()) drawRail(cv);
                    if (mode === 'player') drawPlayer(cv); else if (mode === 'logs') drawLogs(cv); else if (mode === 'clock') drawClock(cv); else if (mode === 'risk') drawRisk(cv); else if (PAGES[mode]) PAGES[mode](cv);
                    if (browsing() && note && now < note.until) {
                        const nt = note.text, nw = cv.textWidth(nt, 26, LIT) + 60, ny = H + (cv.own ? cv.extra : 0) - 96;
                        cv.roundRect(MID - nw / 2, ny, nw, 64, 32, '#4a3a10');
                        cv.text(nt, MID, ny + 42, 26, '#ffd27a', { literal: true, align: 'center' });
                    }
                }
                drawVolume(cv);
                last = cv;
                keepFocus(cv);
            }
            return ui.image('VIEW_GFX', last);
        }
        viewLoop = ctx.loop('VIEW', 10, render);
        // the car's country changed: hello again with its region (feeds, search and related come in it), the page shown
        // asks again, every text drawn or sent again
        function relang() {
            const hi = hello();
            if (JSON.stringify(hi) === helloSent) return;   // same language and country
            helloSent = JSON.stringify(hi);
            log.info('YouTube ' + hi.lang + (hi.region ? '-' + hi.region : ''));
            model.relang(hi);
            OFF = translate('The RideAni service (rideani-d) is not running');
            OFF2 = translate('Install the RideAni service (rideani-d) from the MGU Store');
            OFFLINE = translate('The video service is not reachable - check the car\'s internet connection');
            lastPlay = lastList = null;
            labels(); info();
            dirty = true;
        }
        if (settings.onChange) settings.onChange((key) => {
            if (key === 'pcm_sound') { model.audio(settings.get('pcm_sound') === true); return; }   // the sound switch: the service
            if (key !== 'video_driving') return;
            if (settings.get('video_driving') !== true) { riskAgreed = false; if (mode === 'risk' && riskAsk) { riskAsk = false; goBack(riskFrom); } }
            else if (!riskAgreed && mode !== 'risk') { riskFrom = mode; show('risk'); }
        });
        if (ctx.hmiLanguage) ctx.hmiLanguage(() => relang());   // the country follows the car in every mode
        log.info('RideAni app started');
    },
});
