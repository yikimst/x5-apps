'use strict';
/**
 * ani.js - RideAni's link to the car daemon rideani-d (anid.js) and its playback state.
 *
 *   Ctl    the control socket /run/rideani-d/ctl.sock: JSON lines, reconnects every 2 s.
 *          App -> daemon: search{q} thumb{id} play{id,rect:"WxH",fill,noUpscale} pause resume seek{ms} stop quality{quality} fill{on} video{on} status
 *                         auth_status auth sign_out feed{which:home|subs|wl|hist} channels channel{id} playlists playlist{id}
 *                         send_logs{app}: the service's recent log, redacted, to the developer
 *                         hello{app,lang,region?}: on connect, after the rest; the service's caps come back
 *                         health (cap health), related{id} (cap related)
 *                         comments{id} (cap comments), summary{id} (cap summary), gemini_key{key:null}: the Gemini key removed
 *                         library, download{id,meta,quality}, remove{id}, auto_download{max} (cap download)
 *          Daemon -> app: (a played video is deleted from the car once stopped; a download stays until removed and
 *                         plays with no network)
 *                         results{q,items:[{id,title,channel,duration_s,meta?}]} thumb{id,w,h,rgba(base64)}: 160x90 or 320x180
 *                         state{state:idle|preparing|playing|paused|ended|error,pct,id,title} time{elapsed,total} error{msg}
 *                         auth{state:signed_out|code|signed_in|error,code,url,expires,msg}
 *                         feed{which,items,shelves?|error}: shelves [{title,items}] in the service's page order (0.1.6 on;
 *                         absent or [] = none); meta: ["125K views","1 day ago"] as the service words them
 *                         channels{items:[{id,title,handle}]|error}: every subscription, A-Z
 *                         channel{id,items,shelves|error}: a channel's page
 *                         playlists{items:[{id,title,count,meta,thumb}]|error}: the account's playlists (thumb: a video id)
 *                         playlist{id,title?,items|error}: a playlist's videos
 *                         logs_sent{id}: the code to quote in a GitHub issue; logs_error{msg:closed|busy|offline|failed}
 *                         hello{service,caps}: what the service really answers (0.4.0 on); an older one answers
 *                         error "unknown cmd hello": no caps. Entries for a feature hide unless can(<its cap>)
 *                         hello's clock "2026-10-13", then clock{clock|null}: the head unit's clock is wrong and the
 *                         service skips the certificate dates (main.js warns the driver); an older service: never
 *                         health{key,ok,text} per check, then health{done:true}; related{id,items|error}
 *                         comments{id,items:[{a,t,l,r,w}],count|error}; summary{id,text,from|error:nokey|noask|badkey|quota|failed|offline}
 *                         ask{id,title,note,foot,chips|error:signin|noask|offline}; ask_answer{id,i,blocks,chips|error:stale|failed|...}
 *                         gemini{set}: whether the service holds a Gemini key (after hello, and when it changes)
 *                         library{items:[{id,title,channel,duration_s,ready,pct?,error?,auto?}]}: the downloads, newest
 *                         first, on every change; auto_download{max}; error{msg,offline:true}: a play failed with no network
 *                         a tile may carry short:true (a Short: shown only with the Show Shorts setting)
 *          Thumbs are asked lazily (Model.wantThumb, from the screens' draw path): only for the tiles drawn.
 *          The daemon signs in itself (TV device sign-in) and keeps the tokens; none come here.
 *          The daemon stops playback within 1 s of this socket closing, so the app keeps it open hidden too.
 *   Model  what the screens show, from the daemon's events; the commands the buttons send. Pure: no HMI, no timers.
 */
const net = require('net');

const SOCKET = '/run/rideani-d/ctl.sock';
const MAX_LINE = 1 << 20;            // a 320x180 thumb is 307 kB of base64; anything far past that is not ours
const SIZES = ['160x90', '320x180']; // the thumb sizes the daemon sends
const LOG_ERRORS = ['closed', 'busy', 'offline', 'failed'];   // logs_error's msg; 'old': a service without send_logs
const SHELF_MAX = 12;             // a shelf's videos (the library's and Continue watching)
const VID_RE = /^[\w-]{11}$/;
const isVid = (x) => typeof x === 'string' && VID_RE.test(x);

class Ctl {
    constructor(path, log) {
        this.path = path || SOCKET;
        this.log = log;
        this.sock = null;
        this.up = false;
        this.buf = '';
        this.closed = false;
        this.handlers = { msg: [], up: [], down: [] };
    }
    on(ev, fn) { this.handlers[ev].push(fn); return this; }
    _emit(ev, a) { this.handlers[ev].forEach((fn) => { try { fn(a); } catch (e) { this.log.error('rideani-d ' + ev, e); } }); }
    connect() {
        if (this.closed) return this;
        const s = this.sock = net.createConnection(this.path);
        s.setEncoding('utf8');
        s.on('connect', () => { this.up = true; this.buf = ''; this.log.info('rideani-d: connected'); this._emit('up'); });
        s.on('data', (d) => this._data(d));
        s.on('error', (e) => { if (!this.errLogged) { this.errLogged = true; this.log.warn('rideani-d: ' + e.message); } });
        s.on('close', () => {
            const was = this.up;
            this.up = false; this.sock = null;
            if (was) { this.errLogged = false; this.log.warn('rideani-d: connection closed'); this._emit('down'); }
            if (!this.closed) this.retry = setTimeout(() => this.connect(), 2000);
        });
        return this;
    }
    _data(d) {
        this.buf += d;
        if (this.buf.length > MAX_LINE && this.buf.indexOf('\n') < 0) { this.log.warn('rideani-d: line too long, dropped'); this.buf = ''; return; }
        let i;
        while ((i = this.buf.indexOf('\n')) >= 0) {
            const line = this.buf.slice(0, i);
            this.buf = this.buf.slice(i + 1);
            if (!line.trim()) continue;
            let m;
            try { m = JSON.parse(line); } catch (e) { this.log.warn('rideani-d: bad line ' + line.slice(0, 80)); continue; }
            if (m && typeof m.ev === 'string') this._emit('msg', m);
        }
    }
    /** false when not connected (the command is dropped: the screen shows the daemon is missing) */
    send(obj) {
        if (!this.up || !this.sock) return false;
        this.sock.write(JSON.stringify(obj) + '\n');
        return true;
    }
    close() {
        this.closed = true;
        clearTimeout(this.retry);
        if (this.sock) this.sock.destroy();
    }
}

const ACTIVE = ['preparing', 'playing', 'paused'];

class Model {
    /** send(obj): Ctl.send; hi: {app, lang, region} for hello */
    constructor(send, hi) {
        this.send = send;
        this.hi = hi || {};
        this.caps = [];              // hello's: what the service answers beyond 0.3 (none from an older one)
        this.clock = null;           // hello's clock: the head unit's wrong date while the service skips the certificate dates
        this.connected = false;
        this.thumbs = {};            // id -> { w, h, buf } (RGBA, 160x90 or 320x180), for ids some list shows
        this.pending = new Set();    // ids whose thumb was asked and has not come yet
        this.state = 'idle'; this.pct = 0; this.id = null; this.title = ''; this.channel = '';
        this.elapsed = 0; this.total = 0;
        this.error = null;
        this.videoOn = true;         // what the daemon was last told
        this.wantVideo = false;      // player shown and parked
        // the AniDownloader server's library (rideani-d library_* cmds): null until asked; each {items, error, msg, loading, t}
        this.series = null;          // TV: the series list
        this.movies = null;          // movies: the movie list
        this.episodes = {};          // series id -> its episode list
        this.libThumbs = {};         // 'ep:<id>' (320x180 still) | 'sr:<id>' (160x240 poster) -> {w, h, buf}, or null (failed)
        this.libPending = new Set(); // library picture keys asked and not yet come
        this.librarySettings = null; // the daemon's answer to library_settings / library_status: {configured, server, error, msg}
        // the account: unknown (not asked yet) | asking | signed_out | code | signed_in | error | unsupported (older daemon)
        this.auth = { state: 'unknown', code: null, url: null, msg: null };
        this.pos = {};               // id -> {ms, total, done, title, channel, duration_s}: where each video was left
        this.resume = [];            // Continue watching: started, not finished, newest first
        this.extras = null;          // the playing video's {id, chapters: [[ms, title]], segments: [[ms, ms, category]]}
        this.toast = null;           // {text, until}: a skipped sponsor
        this.logs = null;            // a log report: {state: confirm|sending|sent|error, code (sent), msg (error), t}
        this.health = null;          // the health check (cap health): {items:[{key, ok, text}], loading, error, t}
        this.resumeWait = false;     // a fresh play: its first tick says whether the service resumed it
        this.resumed = null;         // {id, ms, until}: "Resumed at 12:34 · Start over" shows until then
        this.storeProxy = true;      // "Use the MGU Store's proxy", told the same way (cap proxy)
        this.library = [];           // the downloads (cap download): [{id, title, channel, duration_s, ready, pct?, error?, auto?}]
        this.errorOffline = false;   // the last play error came with no network
        this.rev = 0;                // bumped on every change the screens show
    }
    active() { return ACTIVE.indexOf(this.state) >= 0; }
    /** the service answers this (hello's caps: health, related, hist, anidlp, remote, proxy, stream, download, loop) */
    can(cap) { return this.caps.indexOf(cap) >= 0; }
    _changed() { this.rev++; }

    /** a new display language (the Language setting): hello again with it (the service keeps a connection's last
     *  hello), so the feeds, search and related come in it; watch-next is asked again, the page shown reloads (main.js) */
    relang(hi) {
        this.hi = hi;
        this._changed();
        return this.connected ? this.send(Object.assign({ cmd: 'hello' }, this.hi)) : false;
    }
    setConnected(on) {
        this.connected = on;
        if (on) { this.send(Object.assign({ cmd: 'hello' }, this.hi)); this.send({ cmd: 'status' }); this.send({ cmd: 'positions' }); this.videoOn = null; this._video(); } else {
            this.caps = []; this.clock = null; this.library = []; this.state = 'idle'; this.pending.clear();
            if (this.logs && this.logs.state === 'sending') this.logs = { state: 'error', msg: 'failed' };
        }
        this._changed();
    }
    /** a daemon event */
    onMsg(m) {
        if (m.ev === 'thumb') {
            if (typeof m.rgba !== 'string' || !this._known(m.id)) return;
            const w = m.w === undefined ? 160 : m.w, h = m.h === undefined ? 90 : m.h, buf = Buffer.from(m.rgba, 'base64');
            if (SIZES.indexOf(w + 'x' + h) < 0 || buf.length !== w * h * 4) return;     // (stays asked: not asked again)
            this.pending.delete(m.id);
            this.thumbs[m.id] = { w, h, buf };
        } else if (m.ev === 'log') {   // 0.1.35: the daemon's last log lines, shown on the player
            this.tail = (this.tail || []).concat([String(m.line || '').slice(0, 120)]).slice(-10);
        } else if (m.ev === 'state') {
            const was = this.state;
            this.state = String(m.state || 'idle');
            this.buffering = m.buffering === true;   // 0.1.24: waiting for the sound (the picture waits too): loading, not a pause
            this.versions = { daemon: m.daemon || null, anidec: m.anidec || null };   // 0.1.34: shown in the settings
            if (typeof m.pct === 'number') this.pct = m.pct;
            // either way the daemon's title wins unless it is only the id (said while preparing)
            if (m.id !== undefined && m.id !== this.id) { const r = this.item(m.id); this.id = m.id; this.title = r ? String(r.title || '') : ''; this.channel = r ? String(r.channel || '') : ''; }
            const t = m.title === undefined ? '' : String(m.title || '');
            if (t && (t !== this.id || !this.title)) this.title = t;
            if (this.state !== 'error') this.error = null;
            if (this.state !== 'preparing') this.retry = 0;
            // a new play starts with its picture: the failed-picture note goes with the last one
            if (this.state === 'idle' || this.state === 'preparing') this.videoFailed = false;
            if (this.state === 'idle' || (was !== 'preparing' && this.state === 'preparing')) { this.elapsed = 0; this.total = 0; }
            // a fresh anidec starts with video on: tell it again where we are
            if (this.state === 'playing' && was !== 'playing' && was !== 'paused') { this.videoOn = null; this._video(); }
        } else if (m.ev === 'positions') {
            this.pos = {};
            valid(m.items, 300).forEach((r) => { if (r.total > 0) this.pos[r.id] = r; });
            this.resume = valid(m.items, 300).filter((r) => r.total > 0 && !r.done && r.ms > 10000).slice(0, SHELF_MAX);
            this._prune();
        } else if (m.ev === 'logs_sent' || m.ev === 'logs_error') {
            if (!this.logs || this.logs.state !== 'sending') return;
            this.logs = m.ev === 'logs_sent' && /^[A-Za-z0-9]{4,16}$/.test(String(m.id)) ? { state: 'sent', code: String(m.id) }
                : { state: 'error', msg: LOG_ERRORS.indexOf(m.msg) >= 0 ? m.msg : 'failed' };
        } else if (m.ev === 'retry') {
            if (m.id === this.id) this.retry = Number(m.n) || 1;   // the fetch failed (the network): the daemon tries again
        } else if (m.ev === 'hello') {
            this.caps = Array.isArray(m.caps) ? m.caps.filter((x) => typeof x === 'string') : [];
            this.ev_clock(m);
            if (this.can('proxy')) this.send({ cmd: 'proxy', mode: 'store' });   // the MGU Store's proxy when the Store sets one (no setting)
        } else if (m.ev === 'subtitle') {
            if (m.id === this.id) this.subs = Array.isArray(m.cues) ? m.cues : [];
        } else if (m.ev === 'time') {
            if (typeof m.elapsed === 'number') this.elapsed = m.elapsed;
            if (typeof m.total === 'number') this.total = m.total;
            this._resumeTick(Date.now());
        } else if (m.ev === 'proxy') {
            if (this.onStoreProxy) this.onStoreProxy(m.store === true);   // whether the Store has a proxy (the switch follows it)
        } else if (m.ev === 'error') {
            // a service older than 0.4.0: no caps, nothing wrong; a frozen command it has not built: nothing to show
            if (m.msg === 'unknown cmd hello') { this.caps = []; this._changed(); return; }
            if (m.cmd && /^not implemented /.test(m.msg)) return;
            // a service older than send_logs: the logs page says so, nothing wrong with playback
            if (m.msg === 'unknown cmd send_logs') {
                if (this.logs && this.logs.state === 'sending') this.logs = { state: 'error', msg: 'old' };
                this._changed(); return;
            }
            this.error = String(m.msg || 'error').replace(/^fetch: /, '');   // the service's stage name means nothing to a driver
            this.errorOffline = m.offline === true;
            // the daemon gave up on the picture (anidec died twice): the sound goes on, the screen says so instead of "Loading..."
            if (m.msg === 'video failed, audio only') this.videoFailed = true;
        } else if (typeof this['ev_' + m.ev] === 'function') this['ev_' + m.ev](m);   // events of later packages: an ev_<name> method
        else return;
        this._changed();
    }

    _items() {
        return this.resume.concat(this.library);
    }
    _known(id) { return this._items().some((r) => r.id === id); }
    /** an item by its id (the first list that has it), or null */
    item(id) { return this._items().find((r) => r.id === id) || null; }
    /** drop the thumbs (and the requests) of ids no list shows any more */
    _prune() {
        const ids = new Set(this._items().map((r) => r.id));
        Object.keys(this.thumbs).forEach((id) => { if (!ids.has(id)) delete this.thumbs[id]; });
        this.pending.forEach((id) => { if (!ids.has(id)) this.pending.delete(id); });
    }
    /** the chapter playing (its title), or null */
    chapter() {
        const x = this.extras;
        if (!x || x.id !== this.id || !x.chapters.length) return null;
        let c = null;
        x.chapters.forEach((k) => { if (k[0] <= this.elapsed) c = k; });
        return c ? String(c[1]) : null;
    }
    /** the screens draw item id: its thumb asked once (until it comes, or the item goes), if not held; true when asked now */
    wantThumb(id) {
        if (this.thumbs[id] || this.pending.has(id) || !this.connected || !this._known(id)) return false;
        if (!this.send({ cmd: 'thumb', id })) return false;
        this.pending.add(id);
        return true;
    }
    /** a search with no answer after ms: an error, never a screen waiting for ever */
    /** it: the tile tapped ({title, channel}), else the lists' item: shown until the daemon says its own title */
    /** o: { quality, skip, noUpscale } (the settings; noUpscale: frames at the video's size), sent as they are */
    /** the subtitle line at ms of the playing video ('' when none): the daemon's cues [start, end, text] */
    subtitleAt(ms) {
        const cues = this.subs;
        if (!cues || !cues.length) return '';
        const t = ms - (this.subDelay || 0);   // 0.1.48: the sync buttons: + shows the subtitles later
        for (const c of cues) if (t >= c[0] && t < c[1]) return String(c[2]);
        return '';
    }
    /** 0.1.48: the subtitle sync, d ms (the -1 s / +1 s buttons); kept to a minute either way */
    nudgeSub(d) { this.subDelay = Math.max(-60000, Math.min(60000, (this.subDelay || 0) + d)); this._changed(); }
    play(id, rect, fill, it, o) {
        const r = it || this.item(id);
        this.id = id; this.title = r ? String(r.title || '') : ''; this.channel = r ? String(r.channel || '') : ''; this.state = 'preparing'; this.pct = 0; this.elapsed = 0; this.total = 0; this.error = null; this.retry = 0;
        this.resumeWait = true; this.resumed = null;
        this._changed();
        // the account's own resume point (the tile's), used by the daemon when this car never played it
        this.subs = null;   // 0.2.0: the library item's subtitles, asked with the play (the daemon fetches them when not kept)
        this.subDelay = 0;  // 0.1.48: the sync of this play's subtitles (the buttons)
        if (String(id).indexOf('lib-') === 0 && this.can('subtitle')) this.send({ cmd: 'subtitle', id });
        return this.send(Object.assign({ cmd: 'play', id, rect, fill: !!fill }, r && r.start_s > 0 ? { at: r.start_s * 1000 } : {}, o || {}));
    }
    toggle() {
        if (this.state === 'playing') return this.send({ cmd: 'pause' });
        if (this.state === 'paused') return this.send({ cmd: 'resume' });
        return false;
    }
    /** seek by delta ms, clamped into the video */
    skip(delta) { return this.seekTo(this.elapsed + delta); }
    /** seek to ms (an Ask answer's moment), clamped into the video */
    seekTo(ms) {
        if (this.state !== 'playing' && this.state !== 'paused') return false;
        if (this.total > 0) ms = Math.min(ms, Math.max(0, this.total - 1000));
        ms = Math.max(0, Math.round(ms));
        this.elapsed = ms;
        this._changed();
        return this.send({ cmd: 'seek', ms });
    }
    /** ask the daemon for a sign-in code (it says the one shown again, or signed in); retry: after an error too */
    /** (re)load feed which (home|subs|wl); its items stay shown meanwhile */
    /** a feed with no answer after ms: an error, as for searches */
    stop() { return this.active() ? this.send({ cmd: 'stop' }) : false; }
    /** fill (crop to the screen) or fit (the whole picture) for the playing video */
    fill(on) { return this.active() ? this.send({ cmd: 'fill', on: !!on }) : false; }
    // 0.1.54: the sound switch (on = PCM through the CarLife input, off = the media player); the service applies it at the next play
    audio(pcm) { return this.connected ? this.send({ cmd: 'audio', pcm: !!pcm }) : false; }
    /** the "Delete all downloaded videos" button: the daemon deletes every video kept but not saved as a download */
    clearCache() { return this.connected && this.can('clear_cache') ? this.send({ cmd: 'clear_cache' }) : false; }
    /** (re)load the subscribed channels (the daemon keeps them 10 min); shown meanwhile */
    /** the channels whose name starts with q (one letter or digit), else holds q (also the @handle); case and accents aside */
    /** show channel id's page (title: its name, until it loads) */
    /** (re)load the account's playlists; the ones held stay shown meanwhile */
    /** show playlist id's videos (title: its name, until it loads) */
    /** the log report: the confirm step (askLogs), sent with this app's version, dropped; never two at once */
    askLogs() { if (this.logs && this.logs.state === 'sending') return; this.logs = { state: 'confirm' }; this._changed(); }
    dropLogs() { if (this.logs && this.logs.state === 'sending') return; this.logs = null; this._changed(); }
    sendLogs(app) {
        if (this.logs && this.logs.state === 'sending') return false;
        const sent = this.send({ cmd: 'send_logs', app });
        this.logs = sent ? { state: 'sending', t: Date.now() } : { state: 'error', msg: 'failed' };
        this._changed();
        return sent;
    }
    /** a report with no answer after ms (the service times out at 30 s): failed, never "Sending..." for ever */
    checkLogs(now, ms) {
        if (!this.logs || this.logs.state !== 'sending' || now - this.logs.t < ms) return false;
        this.logs = { state: 'error', msg: 'failed' };
        this._changed();
        return true;
    }
    /** video wanted (player on screen and the car parked): tells the daemon when that changes */
    setWantVideo(on) { this.wantVideo = !!on; this._video(); }
    _video() {
        if (!this.connected || this.videoOn === this.wantVideo) return;
        if (this.send({ cmd: 'video', on: this.wantVideo })) this.videoOn = this.wantVideo;
    }

    /* ---------- 0.4.0 (caps): watch-next, the health check, the resume notice ---------- */
    /** the videos YouTube lists after id (watch-next); asked once per id (the service caches them 10 min) */
    /** the side pane's comments (what: 'comments') or Gemini summary ('summary') of id, asked once per id */
    /** the comments in the other order (top or new): asked again, the opened comment closed */
    /** comment c (an id the comments gave) opened with its first replies, or closed when it was the one open */
    /** the picture of a comment shown (URL u, its `p`): asked once, until it comes or the comments change */
    /** the playing video's Ask moments (cap ask, signed in), asked once per video when its extras say it has no chapters */
    // a video with no chapters of its own: its Ask moments are its chapters (the bar's marks, the chapter shown)
    /** the Ask pane of id (cap ask): YouTube's suggested questions on the account; once per id unless force */
    /** ask suggested question i: a turn {q, blocks} under the last; its follow-ups replace the chips. One at a time */
    /** a summary can be asked: YouTube's Ask on the account, or the user's Gemini key */
    /** the Remove key button: the service forgets the Gemini key */
    /** run the service's health check (rows replace the last run's as they come); never two at once */
    runHealth() {
        if (!this.can('health') || (this.health && this.health.loading)) return false;
        this.health = { items: [], loading: true, error: null, t: Date.now() };
        this._changed();
        if (this.send({ cmd: 'health' })) return true;
        this.health.loading = false; this.health.error = 'The RideAni service (rideani-d) is not running';
        return false;
    }
    ev_health(m) {
        const h = this.health;
        if (!h || !h.loading) return;                                            // a run nobody waits for
        h.t = Date.now();                                                        // (the timeout counts from the last row)
        if (m.done) { h.loading = false; return; }
        if (typeof m.key !== 'string' || !m.key) return;
        const row = { key: m.key, ok: m.ok === true, text: typeof m.text === 'string' ? m.text : '' };
        const i = h.items.findIndex((x) => x.key === row.key);
        if (i >= 0) h.items[i] = row; else h.items.push(row);
    }
    /** the clock went wrong or right again (hello's clock, then clock events): a date as YYYY-MM-DD, else none */
    ev_clock(m) { this.clock = typeof m.clock === 'string' && /^\d{4}-\d\d-\d\d$/.test(m.clock) ? m.clock : null; }
    /** a fresh play's first tick past 10 s while playing: the service resumed it there (10 s notice: Resumed at, Start over) */
    _resumeTick(now) {
        if (!this.resumeWait || this.state !== 'playing') return;
        this.resumeWait = false;
        if (this.elapsed > 10000) this.resumed = { id: this.id, ms: this.elapsed, until: now + 10000 };
    }
    /** the resume notice to show now, or null */
    resumedNow(now) {
        const r = this.resumed;
        return r && r.id === this.id && now < r.until && (this.state === 'playing' || this.state === 'paused') ? r : null;
    }
    /** Start over: from the very start (the service seeks to 1 ms for 0) */
    startOver() { this.resumed = null; return this.skip(-this.elapsed); }

    /* ---------- 0.6.0 (cap download): downloads, kept on the car and played with no network ---------- */
    ev_library(m) {
        if (m.what !== undefined) return this.libReply(m);     // the AniDownloader server's answers (library_* cmds)
        this.library = valid(m.items, 300); this._prune();
    }
    // ---- the AniDownloader server's library, through the car daemon: TV series, their episodes, movies, pictures
    /** the series list, asked from the server each time the TV screen is entered (the items stay until the answer) */
    reqSeries() {
        if (!this.connected || !this.can('library')) return false;
        this.series = Object.assign({}, this.series, { items: (this.series && this.series.items) || [], error: null, msg: null, loading: true, t: Date.now() });
        return this.send({ cmd: 'library_series', offset: 0, limit: 200 });
    }
    /** the movie list */
    reqMovies() {
        if (!this.connected || !this.can('library')) return false;
        this.movies = Object.assign({}, this.movies, { items: (this.movies && this.movies.items) || [], error: null, msg: null, loading: true, t: Date.now() });
        return this.send({ cmd: 'library_movies', offset: 0, limit: 200 });
    }
    /** a series' episodes (season, episode order), asked from the server each time the series is entered */
    reqEpisodes(id) {
        if (!this.connected || !this.can('library')) return false;
        const prev = this.episodes[id];
        this.episodes[id] = Object.assign({}, prev, { items: (prev && prev.items) || [], error: null, msg: null, loading: true, t: Date.now() });
        return this.send({ cmd: 'library_series_episodes', id });
    }
    /** the AniDownloader server's address and token, kept by the daemon (the token never comes back to the app) */
    /** the server's address as the daemon kept it (library_status: never the token) */
    /** the picture of a library episode ('ep', 320x180) or series ('sr', 160x240 poster): asked once until it comes; true when asked now */
    wantLibThumb(kind, id) {
        const key = kind + ':' + id;
        if (this.libThumbs[key] !== undefined || this.libPending.has(key) || !this.connected) return false;
        if (!this.send({ cmd: 'library_thumb', key, kind, id })) return false;
        this.libPending.add(key);
        return true;
    }
    /** the daemon's answer to a library_* cmd */
    libReply(m) {
        const err = m.error ? { error: m.error.code || 'failed', msg: m.error.msg || null } : {};
        const put = (items) => Object.assign({ items: err.error ? [] : items, error: null, msg: null, loading: false, t: Date.now() }, err);
        if (m.what === 'settings' || m.what === 'status') {   // the server's address set (or refused): kept for the screens
            this.librarySettings = m.what === 'settings' && m.error ? { configured: false, server: null, error: m.error.code, msg: m.error.msg || null }
                : { configured: !!m.configured, server: m.server || null, error: null, msg: null };
            this._changed();
            return;
        }
        if (m.what === 'series') this.series = put(libRows(m.data));
        else if (m.what === 'movies') this.movies = put(libRows(m.data));
        else if (m.what === 'series_episodes' && m.id !== undefined) this.episodes[m.id] = put(libRows(m.data));
        this._changed();
    }
    ev_libthumb(m) {
        if (typeof m.key !== 'string') return;
        this.libPending.delete(m.key);
        const w = m.w, h = m.h;
        if (typeof m.rgba !== 'string' || !Number.isInteger(w) || !Number.isInteger(h)) { this.libThumbs[m.key] = null; return; }   // failed: not asked again
        const buf = Buffer.from(m.rgba, 'base64');
        if (buf.length !== w * h * 4) { this.libThumbs[m.key] = null; return; }
        this.libThumbs[m.key] = { w, h, buf };
        const keys = Object.keys(this.libThumbs);
        if (keys.length > 300) keys.slice(0, 100).forEach((k) => { delete this.libThumbs[k]; });   // bounded: the oldest out
        this._changed();
    }
    ev_cache_cleared(m) { if (this.onCacheCleared) this.onCacheCleared(m); }
    /** id's download: its library item, or null */
    saved(id) { return this.library.find((r) => r.id === id) || null; }
    /** the downloads on the car, ready to play */
    downloaded() { return this.library.filter((r) => r.ready); }
    /** download id (its title and channel from the lists) at the quality setting */
    download(id, quality) {
        if (!this.can('download') || !isVid(id)) return false;
        const r = this.item(id) || (id === this.id ? { title: this.title, channel: this.channel } : {});
        const total = id === this.id && this.total > 0 ? Math.round(this.total / 1000) : null;
        return this.send(Object.assign({ cmd: 'download', id, meta: { title: r.title || '', channel: r.channel || '', duration_s: r.duration_s || total } }, quality ? { quality } : {}));
    }
    remove(id) { return this.can('download') && isVid(id) ? this.send({ cmd: 'remove', id }) : false; }
}

/** "Élise Atelier" -> "elise atelier": what a channel search compares */
// at most n videos and n Shorts (short:true): Shorts never push videos out, so with Show Shorts off (main.js) a
// Shorts-heavy list still shows its n videos
// a service's comments (or a comment's replies): {a, t, l, r, w, i (its id), p (its author's picture URL)}, strings
/** the server's rows: an object's array (a paged answer's items, or a plain array) with a whole id each */
function libRows(d) {
    const a = d && Array.isArray(d.items) ? d.items : Array.isArray(d) ? d : [];
    return a.filter((x) => x && typeof x === 'object' && Number.isSafeInteger(x.id)).slice(0, 500);
}
function valid(items, n) {
    let v = 0, s = 0;
    n = n || 100;
    return (Array.isArray(items) ? items : []).filter((r) => r && typeof r.id === 'string' && (r.short ? s++ < n : v++ < n));
}

/** 83000 -> "1:23", 3723000 -> "1:02:03" */
function clock(ms) {
    const s = Math.max(0, Math.floor((ms || 0) / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = s % 60;
    const p = (n) => (n < 10 ? '0' : '') + n;
    return h ? h + ':' + p(m) + ':' + p(ss) : m + ':' + p(ss);
}

// The drive lock of "Video while driving": the setting counts only once it is on while parked, so a press while moving
// cannot bring the picture up; off works at once. That parked yes is kept with the settings (video_driving_ok), so a
// restart while driving (an update, the head unit) keeps the passenger's picture. Settings from before 0.6.3 have no
// video_driving_ok: on there counts as said yes (as riskAgreed does), and every check saves the answer, false too.
// Returns (on, moving) => no video.
function driveLock(settings) {
    let ok = settings.get('video_driving') === true && settings.get('video_driving_ok') !== false;
    return (on, moving) => {
        ok = moving ? ok && on : on;
        if (settings.get('video_driving_ok') !== ok) settings.set('video_driving_ok', ok);
        return moving && !ok;
    };
}

module.exports = { Ctl, Model, clock, SOCKET, SHELF_MAX, driveLock };
