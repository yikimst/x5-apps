'use strict';
// SPDX-License-Identifier: GPL-3.0-or-later
// rideani-d daemon (RideAni): plays a video on the MGU. Audio goes through BMW's
// MediaPlayer over SOME/IP, video through
// anidec, paced by the MediaPlayer clock. The app talks to it on /run/rideani-d/ctl.sock (JSON
// lines; README.md has the protocol). Node 8: no ?. / ?? / catch without binding.
// 0.1.6: feed{which, items, shelves:[{title, items}]}, items carry meta (the tile's second line).
// The car fetches (anifetch.py), searches (InnerTube) and makes thumbs (thumb.js) itself, all as the fetch uid; playback starts while the video is still being fetched.
// 0.5.0: downloads (library / download / remove, cache/saved/<id>): kept until removed, played with no network.
// It never exits on its own: a stray exception is logged, audio is released, it goes idle.
const fs = require('fs');
const path = require('path');
const net = require('net');
const https = require('https');
const crypto = require('crypto');
const cp = require('child_process');
const readline = require('readline');
const proxy = require('./proxy.js');
const { Library } = require('./library.js');
const { PcmAudio } = require('./pcm_audio.js');   // 0.1.192: the PCM sound backend (phase 1: switch only)

const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const isVid = (id) => typeof id === 'string' && ID_RE.test(id);   // (String(['x...']) would pass ID_RE, then break path.join)
// a library item (RideAni library.js, the AniDownloader server's): cache/lib-<n>, its playlist in stateDir/library/<n>/
const LIB_ID_RE = /^lib-\d{1,10}$/;
const isLib = (id) => typeof id === 'string' && LIB_ID_RE.test(id);
const libNo = (id) => Number(id.slice(4));
const SOURCE_ID = 1046, SINK_ID = 1024;
const MEDIA_FILES = ['audio.m4a', 'index.bin', 'video.h264'];
// a video's folder: BMW's media engine (its own uid, no capabilities) opens audio.m4a in it, so it must be able to
// pass through; no read bit, so nobody lists it (and the cache above is 0711: the video ids aren't listed either)
const VIDEO_DIR_MODE = 0o711;
// 0.1.149: the verbose log lines are commented out (search 'VERBOSE 0.1.149'): the car's log stays small. Restore: remove the // there.
const VERSION = '0.1.222';   // component.json's (test_anid.js checks): sent with a log report
// the day this build was released (UTC), bumped with VERSION at each release (tools/release.py refuses one in the
// future). A head unit clock before it is provably wrong: only then does TLS skip the certificate dates (certTime)
const BUILT = '2026-12-16';
// what `hello` says this build answers for real. The frozen names: health, related, hist (feed hist|liked), anidlp,
// remote, proxy, stream, download (library, download, remove, auto_download). A package adds its name here (through the integrator) once its command works
const CAPS = ['health', 'proxy', 'library', 'clear_cache', 'subtitle'];
const LANG_RE = /^[a-z]{2}$/, REGION_RE = /^[A-Z]{2}$/;   // hello's lang ("ru") and region ("RU")
// the log relay (send_logs posts <REPORT_URL>/v1/report): the only place reports go. MGU_ANI_REPORT_URL or opts.reportUrl override it
const REPORT_URL = '';   // 0.1.39: none here: the reports go to the library's server and token (library.js cfg), MGU_ANI_REPORT_URL/TOKEN override
const RING_MAX = 1500, REPORT_MAX = 200 * 1024, OS_MAX = 2048; // log lines kept for a report; its log and os caps (bytes)

function defaults() {
    const env = process.env;
    const here = __dirname;
    return {
        someip: env.MGU_ANI_SOMEIP || '/usr/lib/someip.node',
        srcGen: env.MGU_ANI_SRCGEN || '/usr/lib/oap-mainapp/src-gen',
        // where a service MainApp's src-gen lacks is described from (Audio.descriptions): the unit's SOME/IP catalog, the
        // firmware's own generator (inside AppManagement.js), and kit/tools/oapgen/gen.js (shipped as oapgen.js) to load it
        catalog: env.MGU_ANI_CATALOG || '/etc/oap/someip/someip-interfaces.json',
        appMgmt: '/usr/lib/oap-mainapp/src/AppManagement/AppManagement.js',
        oapgen: path.join(here, 'oapgen.js'),
        someipGenCmd: [process.execPath, __filename, '--someip-gen'],
        someipRetryMs: 5000, // the SOME/IP services not up yet (boot): tried again after this
        anidec: env.MGU_ANI_ANIDEC || path.join(here, 'anidec'),
        cacheDir: env.MGU_ANI_CACHE || '/var/opt/rideani-d/cache',
        logDir: env.MGU_ANI_LOGDIR || '/var/opt/rideani-d/log',
        sock: env.MGU_ANI_SOCK || '/run/rideani-d/ctl.sock',
        audioMode: env.MGU_ANI_AUDIO === 'mediaplayer' ? 'mediaplayer' : 'pcm',   // 0.1.219: PCM (tidal-player over CarLife) is the default; MGU_ANI_AUDIO=mediaplayer keeps the MediaPlayer backend
        sockGid: 12202, // tm_oap_app
        accountFile: env.MGU_ANI_ACCOUNT || '/var/opt/rideani-d/state/account.json',
        reportUrl: env.MGU_ANI_REPORT_URL || REPORT_URL,
        reportTimeoutMs: 30000,
        httpRequest: null,     // null: each request in a child as the fetch uid (fetchRequest)
        // the fetch uid's pick (pickFetchUid) and the helper it runs
        stateDir: env.MGU_ANI_STATE || '/var/opt/rideani-d/state',
        etcDir: '/etc',
        oapRoot: '/var/opt/public/oap',
        mgrUid: 12201,       // MainApp's uid: its registry must be owned by it (or root)
        toolRoot: '/var/opt',
        procDir: '/proc',
        mainapps: MAINAPPS,
        fetchCmd: [process.execPath, '--max-http-header-size=65536', __filename, '--fetch'],
        fetcher: ['/var/opt/mgu-python/current/bin/python3', '-I', path.join(here, 'anifetch.py')],
        thumbCmd: ['/var/opt/jap-node22/current/bin/node', path.join(here, 'thumb.js')],
        startVideoMs: 6000,  // video fetched ahead before playback starts (later the buffering pause covers a slow link)
        fetchRetryMs: [3000, 8000], // a fetch failing before playback (the network): tried again after these waits
        h264Only: env.MGU_ANI_H264 === '1', // internal escape hatch: never VP9 (anifetch.py --avc1)
        spare: true,         // keep a anifetch.py serve (yt-dlp loaded) waiting while the app is in use
        warmMs: 600000,      // ... for this long after the app's last command
        infoMaxMs: 1500000,
        leaseFile: '/run/mgu-uplink/lease.json',
        storeConf: proxy.STORE_CONF,   // the MGU Store's settings: its `proxy` line carries RideAni's traffic too (proxy.js)
        anidlpFirstMs: 120000,      // yt-dlp updates (anifetch.py update): looked for this long after start,
        anidlpEveryMs: 86400000,    // ... then once a day,
        anidlpRetryMs: 3600000,     // ... an hour after a failed look, and after a failed play once this long has passed
        anidlpMaxMs: 900000,        // ... and a look still running after this long is killed
        resume: true,        // a play starts where the video was left (positions.json)
        sponsorBlock: 'https://sponsor.ajay.app/api/skipSegments/',
        skip: ['sponsor', 'selfpromo', 'interaction', 'intro'], // SponsorBlock categories skipped (the play's own `skip` wins)
        sbCategories: ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'music_offtopic'], // looked up, sent in extras  // a prefetched stream lookup is used this long (anifetch: 30 min, URLs: ~6 h)
        headMarginMs: 1500,  // on the head file: wait for audio.m4a this close to the head's end
        chunkFiles: true,    // 0.1.46 (was false): the anidec binary handles open/chunk/chunk_done (kit/rideani-anidec/src/player.cpp). 0.1.26: a library video plays from its own chunk files (anifetch --chunks, anidec `open`): on after the anidec binary with `open` is built
        libSwitchMs: 5,      // 0.1.21: a library sound chunk's switch starts this close to its end (the next one from its start). 0.1.185: was 300 (the player's start, measured 7-36 ms in 0.1.184's logs): 300 cut the old chunk's last 0.3 s at each boundary (the pop). 0.1.186: 20 -> 5
        tickGapMaxMs: 2000,  // no player time for longer = the car holds our sound: the clock stays where the times stopped
        audioRetryMs: 1000,  // the audio start (connect + playFile) failed: tried once more after this
        audioBusyWaitsMs: [1000, 2000, 3000, 4000],   // the car refused the route (E_NOT_POSSIBLE): asked again after each
        underrunWaitMs: 500, // the player ran dry (underrun): started again at the clock after this
        unplayableWaitMs: 2000, // ITEM_UNPLAYABLE before the first tick: the file given to the player once more after this
        thumbMax: 150,
        httpTimeoutMs: 10000,
        keep: 0,             // played videos kept in the cache besides the downloads (0: deleted once played)
        minFreeMb: 4096,
        dlStopFreeMb: 1024,  // a download under way stops below this much free (it starts again from scratch with minFreeMb)     // a download starts only with this much free where the cache is (/var/opt, shared with the Store)
        freeMb: null,        // (tests) dir -> MB free; null: df
        heldStopMs: 3000,    // paused but the player plays on: STOP again at most this often, then release the audio
        micHoldMs: 150000,   // Majordome's mic hold not released this long (it crashed): released by itself
        dlNetWaitMs: 60000,  // a download failing for the network (not counted): the queue waits this long
        dlTries: 3,          // a download failing this often (network, not the video) is given up until it is asked again
        autoEveryMs: 1800000, // auto-downloads: Subscriptions looked at this often, on Wi-Fi only
        autoMaxS: 3600,      // ... and longer videos left out
        // WP8: only a window of the playing video is kept: in RAM (ramDir, the unit's capped tmpfs), or in the video's
        // cache folder on flash when RAM is short or there is no such mount; the audio stays on flash. anifetch.py fetches
        // the video at most streamAheadMs past playback and punches it streamBehindMs behind (both cut to ~48 MiB at the
        // format's bitrate); a seek outside the window, or playback streamJumpMs past what is fetched (a dropped link),
        // starts the video's fetch again at that point.
        ramDir: env.MGU_ANI_RAM || '/run/rideani-media',
        ramCheck: true,      // ramDir must be a tmpfs mount point itself (/proc/mounts), never a folder on /run or /dev/shm; tests turn it off
        streamAheadMs: 120000,
        streamBehindMs: 45000,
        streamJumpMs: 30000,
        restreamMs: 10000,   // a catch-up restart at most this often
        ramBudget: 256 << 20, // bytes of RAM a stream may plan for (the unit's tmpfs is 256 MB)
        watchdogMs: 5000,
                tickMs: 5000,
        availWaitMs: 5000,
        log: function (m) { console.log(laStamp(new Date()) + ' ' + m); }
    };
}

function monoMs() {
    const t = process.hrtime(); // CLOCK_MONOTONIC on Linux
    return Math.floor(t[0] * 1000 + t[1] / 1e6);
}
// the app's Video quality: 360 | 480 | 720, else auto: 720 on Wi-Fi (the uplink's wlan*) or no uplink known, 480 on phone data
function qualityHeight(q, lease) {
    if ([360, 480, 720].indexOf(Number(q)) >= 0) return Number(q);
    return lease && lease.interface && !/^wlan/.test(String(lease.interface)) ? 480 : 720;
}
// members-only (or members-first) videos: a badge somewhere in the tile, its shape unknown (no capture) - matched on the text
// shortcut: a JSON scan of the tile, swap for the badge's field once a real members tile is captured
const isMembers = (t) => /BADGE_STYLE_TYPE_MEMBERS|"Members (only|first)"/i.test(JSON.stringify(t));
// live now or upcoming (a premiere): the overlay's style (LIVE / UPCOMING) or its English text, a lockup's LIVE badge, a
// LIVE_NOW line badge; never a length
// shortcut: the values are YouTube's live enums from its other clients, no TVHTML5 live capture in test/; check on the first one
const LIVE_VALUES = ['LIVE', 'UPCOMING', 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE', 'BADGE_STYLE_TYPE_LIVE_NOW'];
const isLive = (marks, duration) => duration === null && marks.some((x) => LIVE_VALUES.indexOf(x) >= 0);
// \bage\b: "confirm your age", "age-restricted"; never yt-dlp's "Unable to download API page / webpage" (the network)
const PERMANENT_RE = /^(unsupported|encrypted|audio: no sound|library): |unavailable|private|removed|terminated|copyright|members|\bage\b|not available in your country|can't be played|can't play|head unit clock|blocking this connection/i;   // the last: anifetch.py BOT_MSG, no retry nor yt-dlp update
// a fetch that failed for the network (the car offline), not for the video
const NET_RE = /internet uid|name resolution|resolve|getaddrinfo|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timed out|unreachable|No route to host|Connection refused|urlopen error|offline/i;
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function withTimeout(p, ms, what) {
    return new Promise(function (resolve, reject) {
        const t = setTimeout(function () { reject(new Error(what + ' timed out')); }, ms);
        p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
    });
}
// root-owned trees only: a fetch-uid folder goes through Daemon.rmTree (a symlink swapped in between lstat and
// readdir would point root elsewhere)
function rmrf(p) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isDirectory()) {
        fs.readdirSync(p).forEach(function (n) { rmrf(path.join(p, n)); });
        fs.rmdirSync(p);
    } else {
        fs.unlinkSync(p);
    }
}
function mkdirp(p) {
    if (fs.existsSync(p)) return;
    mkdirp(path.dirname(p));
    fs.mkdirSync(p, 0o755);
}

// ---------------------------------------------------------------- playback cache (a played video goes, a download stays)
// the downloads asked for: cache/saved/<id> (root's, 0700), a JSON marker {title, channel, duration_s, height, at, auto?,
// failed?}; the files are the video's folder as a play leaves it. Kept until removed: prune and the thumbs' cap skip them
const SAVED_DIR = 'saved';
// null when saved/ is there but cannot be read: the cleanups then delete nothing (none would be known as a download)
function savedIds(cacheDir) {
    try { return fs.readdirSync(path.join(cacheDir, SAVED_DIR)).filter((n) => ID_RE.test(n)); } catch (e) { return e.code === 'ENOENT' ? [] : null; }
}
// MB free in dir's file system (Node 8 has no statfs: df -Pk), null when it cannot be read
function freeMb(dir) {
    try {
        const l = cp.execFileSync('df', ['-Pk', dir], { encoding: 'utf8', timeout: 3000 }).trim().split('\n').pop().trim().split(/\s+/);
        const kb = Number(l[l.length - 3]);
        return kb >= 0 ? Math.floor(kb / 1024) : null;
    } catch (e) { return null; }
}
// a file in a folder the fetch uid owns, read by root: no symlink (last component), only a regular file (a FIFO would
// block root, a device feed it forever), ok(size) true; read from that fd. null on anything else (treated as missing)
function readFetchFile(f, ok) {
    let fd = null;
    try {
        fd = fs.openSync(f, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const st = fs.fstatSync(fd);
        if (!st.isFile() || !ok(st.size)) return null;
        const b = Buffer.alloc(st.size);
        let n = 0, r = 1;
        while (n < b.length && r > 0) { r = fs.readSync(fd, b, n, b.length - n, n); n += r; }
        return n === b.length ? b : null;
    } catch (e) {
        return null;
    } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* closed */ } }
    }
}
// 0.1.184: a m4a's real length in ms (its moov/mvhd box), for the sound log at each chunk switch; null when unreadable
function m4aMs(f) {
    const b = readFetchFile(f, (n) => n <= (64 << 20));
    if (!b) return null;
    const boxes = (from, to) => {
        const out = [];
        for (let i = from; i + 8 <= to;) {
            let size = b.readUInt32BE(i), hdr = 8;
            if (size === 1) { if (i + 16 > to) break; size = Number(b.readBigUInt64BE(i + 8)); hdr = 16; }
            else if (size === 0) size = to - i;
            if (size < hdr || i + size > to) break;
            out.push({ type: b.toString('latin1', i + 4, i + 8), body: i + hdr, end: i + size });
            i += size;
        }
        return out;
    };
    const moov = boxes(0, b.length).find((x) => x.type === 'moov');
    const mvhd = moov && boxes(moov.body, moov.end).find((x) => x.type === 'mvhd');
    if (!mvhd) return null;
    const v1 = b[mvhd.body] === 1;   // mvhd: version+flags, then creation, modification, timescale, duration
    const ts = b.readUInt32BE(mvhd.body + (v1 ? 20 : 12));
    const dur = v1 ? Number(b.readBigUInt64BE(mvhd.body + 24)) : b.readUInt32BE(mvhd.body + 16);
    return ts ? Math.round(dur * 1000 / ts) : null;
}
const META_MAX = 64 << 10;
function readMeta(dir, id) {
    try {
        const b = readFetchFile(path.join(dir, 'meta.json'), (n) => n <= META_MAX); // anifetch writes it
        if (!b) throw new Error('no meta');
        const m = JSON.parse(b.toString('utf8'));
        return { id: id, title: m.title || id, channel: m.channel || '', duration_s: m.duration_s || null };
    } catch (e) { return { id: id, title: id, channel: '', duration_s: null }; }
}
// play's `next` from the app -> [{id, title, channel}]: video ids only, at most HUD_NEXT, the texts one line of 200 at most
const HUD_NEXT = 5;
const hudText = (s) => String(s === undefined || s === null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
function hudNext(next) {
    return (Array.isArray(next) ? next : []).filter((x) => x && typeof x === 'object' && isVid(x.id)).slice(0, HUD_NEXT)
        .map((x) => ({ id: x.id, title: hudText(x.title) || x.id, channel: hudText(x.channel) }));
}
// enough to start without a fetch. No video.h264.part: play() stops any fetcher first, so a .part is a
// dead fetch's leftover that would never complete (fetched again instead)
function isPlayable(dir) {
    const has = (n) => fs.existsSync(path.join(dir, n));
    return has('audio.m4a') && !has('audio.m4a.part') && has('index.bin') && has('video.h264');
}
function isReady(dir) {
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return false; }
    if (names.some(function (n) { return /\.part$/.test(n); })) return false;
    // 0.1.26: a chunk-file video (chunks.json, written last): every chunk's video, index and sound are there
    if (names.indexOf('chunks.json') >= 0) {
        const t = readJson(path.join(dir, 'chunks.json'));
        return !!t && t.complete === true && Array.isArray(t.chunks) && t.chunks.length > 0 && t.chunks.every(function (k) {
            return [k.video, k.index, k.audio].every(function (f) {
                try { return fs.statSync(path.join(dir, f)).isFile(); } catch (e) { return false; }
            });
        });
    }
    return MEDIA_FILES.every(function (n) { return names.indexOf(n) >= 0; });
}
function listCache(cacheDir) {
    let names;
    try { names = fs.readdirSync(cacheDir); } catch (e) { return []; }
    const out = [];
    names.forEach(function (n) {
        if (!ID_RE.test(n)) return;
        const dir = path.join(cacheDir, n);
        let st;
        try { st = fs.statSync(dir); } catch (e) { return; }
        if (!st.isDirectory()) return;
        const item = readMeta(dir, n);
        item.ready = isReady(dir);
        item.mtime = st.mtime.getTime();
        out.push(item);
    });
    out.sort(function (a, b) { return b.mtime - a.mtime; });
    return out;
}
// SponsorBlock answers, cache/.sb/<id>.json: root's (0700), never in a video's folder, which the fetch uid owns
const SB_DIR = '.sb';
// Keep the `keep` most recent ids (dir mtime); never the protected ones (playing/preparing) nor the saved ones (downloads,
// not counted in keep). rm: how a folder goes (the daemon's rmTree; rmrf by default). .sb/<id>.json (SponsorBlock, root's)
// goes with its video's folder.
function pruneCache(cacheDir, keep, protect, log, rm, saved) {
    const items = listCache(cacheDir);
    const removed = [];
    let kept = 0;
    items.forEach(function (it) {
        if (saved && saved.indexOf(it.id) >= 0) return;
        if (protect.indexOf(it.id) >= 0) { kept++; return; }
        if (kept < keep) { kept++; return; }
        try { (rm || rmrf)(path.join(cacheDir, it.id)); removed.push(it.id); } catch (e) { log('lru: ' + it.id + ': ' + e.message); }
    });
    if (removed.length) log('lru removed ' + removed.join(','));
    const sb = path.join(cacheDir, SB_DIR);
    list(sb).forEach(function (n) {
        const id = n.replace(/\.json$/, '');
        if (protect.indexOf(id) < 0 && !fs.existsSync(path.join(cacheDir, id))) { try { fs.unlinkSync(path.join(sb, n)); } catch (e) { /* gone */ } }
    });
    return removed;
}

// ---------------------------------------------------------------- the fetch uid
// mgu-uplink lets out only the uids it lists, never root: every youtube.com request runs in a child
// as our own "fetch" uid, which the uplink learns from uids.d/rideani-d (written here, and by the deploy
// tool from state/internet-uids). Picked as mgu-updater's js/uids.js picks its own: the lowest free
// number above MainApp's app uid ranges, kept in state/uids.json while nothing else holds it.
const SELF = 'rideani-d';
const MAX_UID = 60000; // login.defs UID_MAX
const MAINAPPS = [{ root: '/usr/lib/oap-mainapp', hmi: 'HmiMain3D' }, { root: '/usr/lib/oap-mainapp21', hmi: 'Hmi8' }];
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n'); } catch (e) { return []; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
const list = (d) => { try { return fs.readdirSync(d); } catch (e) { return []; } };
const isId = (n) => n > 0 && n === Math.floor(n);
const inRanges = (cfg, u) => !!cfg && cfg.ranges.some((r) => u >= r.min && u <= r.max);

// MainApp's app uid ranges [{min,max}] and own uids, from the config of the MainApp the unit runs; null unknown
function mainappRanges(o) {
    const have = o.mainapps.filter((m) => fs.existsSync(path.join(m.root, 'config', 'base.json')));
    let m = have.length === 1 ? have[0] : null;
    if (have.length > 1) {
        const running = list(o.procDir).filter((n) => /^\d+$/.test(n)).map((n) => (lines(path.join(o.procDir, n, 'comm'))[0] || '').trim());
        const which = have.filter((x) => running.indexOf(x.hmi) >= 0);
        m = which.length === 1 ? which[0] : null;
    }
    const c = m && readJson(path.join(m.root, 'config', 'base.json'));
    if (!c) return null;
    const rse = c.usableUidsAndGidsRse || {};
    const ranges = [c.usableUidsAndGids].concat(Object.keys(rse).map((k) => rse[k]))
        .filter((r) => r && isId(Number(r.min)) && Number(r.max) >= Number(r.min)).map((r) => ({ min: Number(r.min), max: Number(r.max) }));
    return ranges.length ? { ranges: ranges, own: (Array.isArray(c.mainAppUids) ? c.mainAppUids : []).map(Number).filter(isId) } : null;
}
// every uid and gid in use: /etc/passwd and group, OAP apps (oap_<uid> folders, MainApp's registry and
// uids.txt), other components' uplink drop-ins, mgu-updater's uids.json, MainApp's own; procs: running ones
function takenIds(o, cfg, procs) {
    const ids = {};
    const add = (v) => { const n = Number(v); if (String(v).trim() !== '' && isId(n)) ids[n] = true; };
    lines(path.join(o.etcDir, 'passwd')).forEach((l) => { const f = l.split(':'); add(f[2] || ''); add(f[3] || ''); });
    lines(path.join(o.etcDir, 'group')).forEach((l) => add(l.split(':')[2] || ''));
    list(o.oapRoot).forEach((n) => { const m = /^oap_(\d+)$/.exec(n); if (m) add(m[1]); });
    const mgr = path.join(o.oapRoot, 'oap_12201');
    list(path.join(mgr, 'data', 'apps')).forEach((n) => { const e = readJson(path.join(mgr, 'data', 'apps', n)); add(e && e.userId !== undefined ? e.userId : ''); });
    lines(path.join(mgr, 'security', 'uids.txt')).forEach((l) => add(l.split('=')[0]));
    const dropins = path.join(o.toolRoot, 'mgu-uplink', 'uids.d');
    list(dropins).filter((n) => n !== SELF && !/^\./.test(n))
        .forEach((n) => lines(path.join(dropins, n)).forEach((l) => l.split('#')[0].split(/[\s,]+/).forEach(add)));
    const upd = readJson(path.join(o.toolRoot, 'mgu-updater', 'state', 'uids.json')) || {};
    Object.keys(upd).forEach((k) => add(upd[k]));
    (cfg ? cfg.own : []).forEach(add);
    if (procs) {
        list(o.procDir).filter((n) => /^\d+$/.test(n)).forEach((pid) => lines(path.join(o.procDir, pid, 'status')).forEach((l) => {
            const m = /^[UG]id:\s+(.*)$/.exec(l);
            if (m) m[1].split(/\s+/).forEach(add);
        }));
    }
    return ids;
}
function writeIfChanged(file, text, mode) {
    try { if (fs.readFileSync(file, 'utf8') === text) return; } catch (e) { /* not there yet */ }
    fs.writeFileSync(file + '.tmp', text, { mode: mode });
    fs.renameSync(file + '.tmp', file);
}
// the kept uid of a role ('fetch', or 'web': the phone remote's server, remote.js) while nothing else holds it, else a
// new pick; kept in state/uids.json ({fetch, web}). Only the fetch uid is written for the uplink (internet-uids, uids.d):
// the web uid has no internet. Each role's uid counts as taken for the other. The fetch uid: the lowest free above
// MainApp's app uid ranges, as mgu-updater picks its own; the web uid: the highest free below MAX_UID, so a later pick
// by another component going up (which cannot see a uid in no uplink drop-in) does not land on it. null: none (logged)
function pickUid(o, key) {
    const map = readJson(path.join(o.stateDir, 'uids.json')) || {};
    const kept = Number(map[key]), name = key === 'fetch' ? 'internet uid' : key + ' uid';
    const others = Object.keys(map).filter((k) => k !== key).map((k) => Number(map[k])).filter(isId);
    const cfg = mainappRanges(o);
    const inRange = (u) => inRanges(cfg, u);
    const taken = (procs) => { const t = takenIds(o, cfg, procs); others.forEach((u) => { t[u] = true; }); return t; };
    let uid = null;
    if (isId(kept) && (key === 'fetch' || kept <= MAX_UID) && !taken(false)[kept] && !inRange(kept)) uid = kept;   // (a fetch uid kept from before 0.4.1 may sit above)
    else if (cfg) {
        const all = taken(true), up = key === 'fetch', step = up ? 1 : -1, low = Math.max.apply(null, cfg.ranges.map((r) => r.max)) + 1;
        let u = up ? low : MAX_UID;
        while (u <= MAX_UID && u >= low && (all[u] || inRange(u))) u += step;
        if (u <= MAX_UID && u >= low) { uid = u; o.log(name + ': ' + u + (isId(kept) ? ' (' + kept + ' is taken)' : '')); }
    }
    if (uid === null) {
        o.log(name + ': none: ' + (cfg ? 'no free uid below ' + MAX_UID : "MainApp's config/base.json (its app uid ranges) cannot be read"));
        return null;
    }
    if (!fs.existsSync(o.stateDir)) { mkdirp(path.dirname(o.stateDir)); fs.mkdirSync(o.stateDir, 0o700); }
    const next = {};
    Object.keys(map).forEach((k) => { if (/^[a-z]{1,16}$/.test(k) && isId(Number(map[k]))) next[k] = Number(map[k]); });
    next[key] = uid;
    writeIfChanged(path.join(o.stateDir, 'uids.json'), JSON.stringify(next) + '\n', 0o644);
    if (key !== 'fetch') return uid;
    writeIfChanged(path.join(o.stateDir, 'internet-uids'), uid + '\n', 0o644);
    const uplink = path.join(o.toolRoot, 'mgu-uplink');
    if (fs.existsSync(path.join(uplink, 'current')) || fs.existsSync(path.join(uplink, 'uids.d'))) {
        try { mkdirp(path.join(uplink, 'uids.d')); writeIfChanged(path.join(uplink, 'uids.d', SELF), uid + '\n', 0o644); } catch (e) { o.log('internet uid: uplink drop-in: ' + e.message); }
    }
    return uid;
}
function pickFetchUid(o) { return pickUid(o, 'fetch'); }
// one request in a child as uid (fetchCmd: anid.js --fetch). The request, secrets and all, goes on its stdin
// (argv shows in ps; o.childEnv, the proxy, is the env); {status, body} or {error} comes back on its stdout. Killed past the timeout.
function fetchRequest(o, uid, req) {
    return new Promise(function (resolve, reject) {
        if (!o.childEnv) return reject(new Error('fetchRequest: no childEnv (the proxy setting)'));
        let child;
        try {
            // (o.noSetuid: tests not run as root, which cannot switch uid)
            const ids = o.noSetuid ? {} : { uid: uid, gid: uid };
            child = cp.spawn(o.fetchCmd[0], o.fetchCmd.slice(1), Object.assign(ids, { cwd: '/', env: o.childEnv || {}, stdio: ['pipe', 'pipe', 'ignore'] }));
        } catch (e) { return reject(e); }
        const chunks = [];
        let size = 0, done = false;
        const finish = function (e, v) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (e) { try { child.kill('SIGKILL'); } catch (x) { /* gone */ } reject(e); } else resolve(v);
        };
        const timer = setTimeout(function () { finish(new Error('timeout')); }, (req.timeoutMs || 10000) + 1000);
        child.on('error', finish);
        child.stdin.on('error', function () { /* it died: close says */ });
        child.stdout.on('data', function (c) {
            size += c.length;
            if (size > 24 << 20) return finish(new Error('answer too big')); // 8 MiB of body, JSON-escaped
            chunks.push(c);
            return undefined;
        });
        child.on('close', function () {
            let r = null;
            try { r = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* none */ }
            if (!r) return finish(new Error('fetch helper gave no answer'));
            if (r.error) return finish(new Error(r.error));
            return finish(null, { status: r.status, body: req.binary ? Buffer.from(String(r.body), 'base64') : String(r.body) });
        });
        child.stdin.end(JSON.stringify(req));
    });
}

const TV_UA = 'Mozilla/5.0 (Linux; Tizen 2.4.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/2.4.0 TV Safari/538.1';

// method, url, headers, body (JSON or null) -> {status, body (utf8)}; no redirects (none seen on these URLs).
// via (proxy.js fromEnv's): the TLS goes through its tunnel, the name looked up there; { error } fails every request
function httpRequest(method, url, headers, body, timeoutMs, lookup, via, binary, agents) {
    return new Promise(function (resolve, reject) {
        const u = require('url').parse(url);
        const data = body ? Buffer.from(JSON.stringify(body)) : null;
        const h = Object.assign({ 'User-Agent': TV_UA }, headers || {});
        if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = data.length; }
        let done = false, size = 0;
        const fail = function (e) { if (!done) { done = true; clearTimeout(timer); reject(e); } };
        // plain http only to this machine (a test's fake relay); any other http: URL still goes out as TLS
        const loop = u.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname);
        let req = null;
        const start = function (cc) {
            if (done) return;
            // a custom connection has no agent to give the default port: Host would say :80 (istt1899's fork found it)
            const o = { hostname: u.hostname, port: u.port, path: u.path, method: method, headers: h, lookup: lookup };
            if (cc) Object.assign(o, { port: Number(u.port) || 443, defaultPort: 443, createConnection: cc });
            else if (agents) o.agent = loop ? agents.http : agents.https;   // 0.1.171: the fetch helper kept alive reuses its connection
            req = (loop ? require('http') : https).request(o, function (res) {
                const chunks = [];
                res.on('data', function (c) {
                    size += c.length;
                    if (size > 8 << 20) { fail(new Error('answer too big')); req.abort(); return; }
                    chunks.push(c);
                });
                res.on('end', function () {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    const all = Buffer.concat(chunks);
                    resolve({ status: res.statusCode, body: binary ? all : all.toString('utf8'), range: res.headers['content-range'] || '' });
                });
                res.on('error', fail);
            });
            req.on('error', fail);
            if (data) req.write(data);
            req.end();
        };
        const timer = setTimeout(function () { fail(new Error('timeout')); if (req) req.abort(); }, timeoutMs || 10000);
        if (!via || loop) return start(null);
        return proxy.connect(via, u.hostname, Number(u.port) || 443, { timeoutMs: timeoutMs || 10000, lookup: lookup }, function (e, sock) {
            if (e) return fail(e);
            if (done) return sock.destroy();
            return start(function () { return require('tls').connect({ socket: sock, servername: u.hostname }); });
        });
    });
}

const runsText = (x) => (!x ? '' : typeof x.simpleText === 'string' ? x.simpleText
    : Array.isArray(x.runs) ? x.runs.map((r) => (r && r.text) || '').join('') : '');
function hms(s) { return /^\d+(:\d{1,2}){1,2}$/.test(s) ? s.split(':').reduce((a, p) => a * 60 + Number(p), 0) : null; }
// One TVHTML5 tileRenderer -> {id,title,channel,duration_s,meta}, or null when it is not a video (channels,
// playlists). A short (reelWatchEndpoint) is a video with short:true: the app decides whether it shows them. A live
// stream or an upcoming premiere (isLive) has live:true and no length.
// meta: the texts of the second line, without its "•" and badges ("4K").
function tileItem(t) {
    const sel = t.onSelectCommand || {}, short = t.contentType === 'TILE_CONTENT_TYPE_SHORTS';
    const ep = short ? sel.reelWatchEndpoint : sel.watchEndpoint;
    const id = t.contentId || (ep && ep.videoId);
    if ((t.contentType !== 'TILE_CONTENT_TYPE_VIDEO' && !short) || !ID_RE.test(String(id))) return null;
    const m = (t.metadata && t.metadata.tileMetadataRenderer) || {};
    const lines = (Array.isArray(m.lines) ? m.lines : []).map((l) => ((l && l.lineRenderer && l.lineRenderer.items) || [])
        .map((i) => runsText(i && i.lineItemRenderer && i.lineItemRenderer.text)));
    const ovs = (t.header && t.header.tileHeaderRenderer && t.header.tileHeaderRenderer.thumbnailOverlays) || [];
    const ov = ovs.map((x) => x && x.thumbnailOverlayTimeStatusRenderer).filter(Boolean)[0];
    const rp = ovs.map((x) => x && x.thumbnailOverlayResumePlaybackRenderer).filter(Boolean)[0];   // the account's own progress
    const it = { id: id, title: runsText(m.title) || id, channel: (lines[0] || []).join(''), duration_s: hms(runsText(ov && ov.text)),
        meta: (lines[1] || []).filter((x) => x && x.trim() !== '\u2022') };
    if (short) it.short = true;
    if (rp && rp.percentDurationWatched > 0) it.watched_pct = Math.min(100, Number(rp.percentDurationWatched) || 0);
    if (ep && ep.startTimeSeconds > 0) it.start_s = Number(ep.startTimeSeconds);
    if (isMembers(t)) it.members = true;
    const badges = [].concat.apply([], (Array.isArray(m.lines) ? m.lines : []).map((l) => ((l && l.lineRenderer && l.lineRenderer.items) || [])
        .map((i) => { const b = i && i.lineItemRenderer && i.lineItemRenderer.badge; return b && b.metadataBadgeRenderer && b.metadataBadgeRenderer.style; })));
    if (isLive([ov && ov.style, runsText(ov && ov.text).toUpperCase()].concat(badges), it.duration_s)) it.live = true;
    return it;
}
// One TVHTML5 lockupViewModel (search answers, 2026-11) -> the same, or null when not a video: playlists
// (contentId a list) and channels (no watchEndpoint). A short (LOCKUP_CONTENT_TYPE_SHORT, a reelWatchEndpoint) has
// short:true, a live one live:true. meta: the second metadata row, without badges.
function lockupItem(l) {
    const cc = l.rendererContext && l.rendererContext.commandContext;
    const cmd = (cc && cc.onTap && cc.onTap.innertubeCommand) || {};
    const ep = cmd.watchEndpoint || cmd.reelWatchEndpoint, id = ep && ep.videoId;
    if (!ID_RE.test(String(id)) || id !== l.contentId) return null;
    const m = (l.metadata && l.metadata.lockupMetadataViewModel) || {};
    const cm = m.metadata && m.metadata.contentMetadataViewModel;
    const rows = ((cm && cm.metadataRows) || []).map((r) => ((r && r.metadataParts) || []).map((x) => (x && x.text && x.text.content) || '').filter(Boolean));
    const tv = (l.contentImage && l.contentImage.thumbnailViewModel) || {};
    const ov = (tv.overlays || []).map((x) => x && x.thumbnailBottomOverlayViewModel).filter(Boolean)[0];
    const bvs = ((ov && ov.badges) || []).map((x) => x && x.thumbnailBadgeViewModel).filter(Boolean);
    const len = bvs.map((b) => b.text).filter(Boolean)[0];
    const it = { id: id, title: (m.title && m.title.content) || id, channel: (rows[0] || []).join(''), duration_s: hms(String(len)), meta: rows[1] || [] };
    if (!cmd.watchEndpoint) it.short = true;
    if (isMembers(l)) it.members = true;
    if (isLive([].concat.apply([], bvs.map((b) => [b.badgeStyle, String(b.text || '').toUpperCase()])), it.duration_s)) it.live = true;
    return it;
}
// every video tile (or lockup) under o, in page order, each id once
function videoTiles(o) {
    const out = [], seen = {};
    (function walk(o) {
        if (!o || typeof o !== 'object') return;
        const t = o.tileRenderer || o.lockupViewModel;
        if (t && typeof t === 'object') {
            const it = o.tileRenderer ? tileItem(t) : lockupItem(t);
            if (it && !seen[it.id]) { seen[it.id] = true; out.push(it); }
            return;
        }
        Object.keys(o).forEach((k) => walk(o[k]));
    })(o);
    return out;
}
// A TVHTML5 browse answer -> its video tiles wherever they sit (shelves, tabs, the playlist), each id once.
// root may be an array of pages (a playlist and its continuations): walked the same way, page order.
function feedItems(root) { return videoTiles(root); }
// A playlist page's (or a continuation's) next-page token, or null. TVHTML5 sends 15 videos a page (2026-11, #17).
function nextPageToken(root) {
    let tok = null;
    (function walk(o) {
        if (tok || !o || typeof o !== 'object') return;
        const l = o.playlistVideoListRenderer || o.playlistVideoListContinuation;
        const c = l && l.continuations && l.continuations[0], n = c && (c.nextContinuationData || c.reloadContinuationData);
        if (n && typeof n.continuation === 'string') { tok = n.continuation; return; }
        Object.keys(o).forEach((k) => walk(o[k]));
    })(root);
    return tok;
}
const SHELF_MAX = 8, SHELF_TILES = 12;
// A TVHTML5 browse answer -> [{title, items}], one per shelfRenderer with video tiles, page order. An untitled
// shelf (Subscriptions' per-channel groups) is named after its channel when all its tiles share one.
// No shelfRenderer (Watch later is a playlist): [].
function feedShelves(root) {
    const out = [];
    (function walk(o) {
        if (!o || typeof o !== 'object') return;
        const s = o.shelfRenderer;
        if (s && typeof s === 'object') {
            const items = videoTiles(s.content);
            if (!items.length) return;
            const h = (s.headerRenderer && s.headerRenderer.shelfHeaderRenderer) || {};
            const al = h.avatarLockup && h.avatarLockup.avatarLockupRenderer;
            let title = runsText(al && al.title) || runsText(h.title);
            if (!title && items.every((i) => i.channel === items[0].channel)) title = items[0].channel;
            out.push({ title: title, items: items.slice(0, SHELF_TILES) });
            return;
        }
        Object.keys(o).forEach((k) => walk(o[k]));
    })(root);
    return out.slice(0, SHELF_MAX);
}

// FEchannels (the TV app's "Channels" page: every subscription, A-Z) -> [{id, title, handle}], each channel once
const CHAN_RE = /^UC[\w-]{22}$/;
function channelTiles(root) {
    const out = [], seen = {};
    (function walk(o) {
        if (!o || typeof o !== 'object') return;
        const t = o.tileRenderer;
        if (t && typeof t === 'object') {
            const ep = t.onSelectCommand && t.onSelectCommand.browseEndpoint, id = t.contentId || (ep && ep.browseId);
            if (t.contentType !== 'TILE_CONTENT_TYPE_CHANNEL' || !CHAN_RE.test(String(id)) || seen[id]) return;
            const m = (t.metadata && t.metadata.tileMetadataRenderer) || {};
            const lines = (Array.isArray(m.lines) ? m.lines : []).map((l) => ((l && l.lineRenderer && l.lineRenderer.items) || [])
                .map((i) => runsText(i && i.lineItemRenderer && i.lineItemRenderer.text)).join(''));
            seen[id] = true;
            out.push({ id: id, title: runsText(m.title) || id, handle: lines.filter((x) => x.charAt(0) === '@')[0] || '' });
            return;
        }
        Object.keys(o).forEach((k) => walk(o[k]));
    })(root);
    return out;
}

// The TV app's Playlists page (FEplaylist_aggregation) -> the account's playlists [{id, title, count, meta, thumb}], each once, page order.
// A tileRenderer (TILE_CONTENT_TYPE_PLAYLIST) or a lockupViewModel (LOCKUP_CONTENT_TYPE_PLAYLIST). id: the playlist's
// (its browse id without "VL"); count: the "N videos" text, null when none; meta: the other texts ("Private", "Updated
// today"); thumb: the video whose picture the tile shows (thumb{id} makes it), null when none. Watch later is skipped:
// the app has it as a page of its own.
const PL_RE = /^[\w-]{2,64}$/;
const isPl = (x) => typeof x === 'string' && PL_RE.test(x);
function playlistTiles(root) {
    const out = [], seen = { WL: true };
    const plId = (c) => {
        const be = c && c.browseEndpoint, wp = c && (c.watchPlaylistEndpoint || c.watchEndpoint);
        if (be && /^VL[\w-]{2,64}$/.test(String(be.browseId))) return be.browseId.slice(2);
        return (wp && wp.playlistId) || null;
    };
    const vidOf = (url) => { const m = /\/vi(?:_webp)?\/([\w-]{11})\//.exec(String(url || '')); return m ? m[1] : null; };
    const firstVid = (o) => {                      // the first thumbnail URL under o that names a video
        let v = null;
        (function walk(x) {
            if (v || !x || typeof x !== 'object') return;
            if (typeof x.url === 'string') v = vidOf(x.url);
            Object.keys(x).forEach((k) => walk(x[k]));
        })(o);
        return v;
    };
    const add = (id, title, texts, thumb) => {
        if (!isPl(id) || seen[id]) return;
        seen[id] = true;
        const COUNT = /^(?:([\d.,\s]+)|no)\s+videos?$/i, n = texts.map((s) => COUNT.exec(s.trim())).filter(Boolean)[0];
        out.push({ id: id, title: title || id, count: n ? Number((n[1] || '0').replace(/[^\d]/g, '')) : null,
            meta: texts.filter((s) => s && s.trim() !== '•' && !COUNT.test(s.trim())), thumb: thumb || null });
    };
    (function walk(o) {
        if (!o || typeof o !== 'object') return;
        const t = o.tileRenderer, l = o.lockupViewModel;
        if (t && typeof t === 'object' && /PLAYLIST/.test(String(t.contentType))) {
            const m = (t.metadata && t.metadata.tileMetadataRenderer) || {};
            const texts = [].concat(...(Array.isArray(m.lines) ? m.lines : []).map((x) => ((x && x.lineRenderer && x.lineRenderer.items) || [])
                .map((i) => runsText(i && i.lineItemRenderer && i.lineItemRenderer.text))));
            const ov = ((t.header && t.header.tileHeaderRenderer && t.header.tileHeaderRenderer.thumbnailOverlays) || [])
                .map((x) => runsText(x && x.thumbnailOverlayTimeStatusRenderer && x.thumbnailOverlayTimeStatusRenderer.text)).filter(Boolean);
            const ep = t.onSelectCommand || {};
            add(plId(ep) || t.contentId, runsText(m.title), ov.concat(texts).filter(Boolean),
                (ep.watchEndpoint && ID_RE.test(String(ep.watchEndpoint.videoId)) && ep.watchEndpoint.videoId) || firstVid(t.header));
            return;
        }
        if (l && typeof l === 'object' && /PLAYLIST/.test(String(l.contentType))) {
            const m = (l.metadata && l.metadata.lockupMetadataViewModel) || {};
            const cm = m.metadata && m.metadata.contentMetadataViewModel;
            const texts = [].concat(...((cm && cm.metadataRows) || []).map((r) => ((r && r.metadataParts) || []).map((x) => (x && x.text && x.text.content) || '')));
            const badges = [];
            (function walk(x) {
                if (!x || typeof x !== 'object') return;
                if (x.thumbnailBadgeViewModel && typeof x.thumbnailBadgeViewModel.text === 'string') badges.push(x.thumbnailBadgeViewModel.text);
                Object.keys(x).forEach((k) => walk(x[k]));
            })(l.contentImage);
            const cc = l.rendererContext && l.rendererContext.commandContext, cmd = (cc && cc.onTap && cc.onTap.innertubeCommand) || {};
            add(plId(cmd) || l.contentId, m.title && m.title.content, badges.concat(texts).filter(Boolean), firstVid(l.contentImage));
            return;
        }
        Object.keys(o).forEach((k) => walk(o[k]));
    })(root);
    return out;
}
// A playlist page's name (its header: TVHTML5's entityMetadataRenderer, 2026-11), or ''
function playlistTitle(root) {
    let t = '';
    (function walk(o) {
        if (t || !o || typeof o !== 'object') return;
        const h = o.entityMetadataRenderer || o.playlistHeaderRenderer || o.pageHeaderViewModel;
        if (h) { t = runsText(h.title) || (h.title && h.title.dynamicTextViewModel && h.title.dynamicTextViewModel.text && h.title.dynamicTextViewModel.text.content) || ''; if (t) return; }
        Object.keys(o).forEach((k) => walk(o[k]));
    })(root);
    return t;
}
// playlist/get_add_to_playlist (the Save to playlist list: the playlists the account owns) -> as playlistTiles, with
// no count; meta: its privacy ("Private"); thumb: the video its picture shows, when it names one. Watch later skipped.
function addToPlaylistItems(root) {
    const out = [], seen = { WL: true };
    (function walk(o) {
        if (!o || typeof o !== 'object') return;
        const p = o.playlistAddToOptionRenderer;
        if (p && typeof p === 'object') {
            const id = p.playlistId;
            if (!isPl(id) || seen[id]) return;
            seen[id] = true;
            const pv = String(p.privacy || ''), m = /\/vi(?:_webp)?\/([\w-]{11})\//.exec(JSON.stringify(p.thumbnailRenderer || {}));
            out.push({ id: id, title: runsText(p.title) || id, count: null, meta: pv ? [pv.charAt(0) + pv.slice(1).toLowerCase()] : [], thumb: m ? m[1] : null });
            return;
        }
        Object.keys(o).forEach((k) => walk(o[k]));
    })(root);
    return out;
}

// A Mix (RD + the video it grew from: a saved "Mix - ..." in Playlists) has no browse page (VLRD... -> 400, seen on the
// owner's car 2026-11-20): its videos are the watch page's playlist shelf (/next with playlistId), its title the panel's
// pagesMax: follow a playlist's next pages up to that many videos; parse then gets the array of pages, and the
// first page goes out at once with partial: true (the whole list follows, without it)

// ---------------------------------------------------------------- audio: BMW MediaPlayer
// The player's own reading of the item playing (currentItemMetadata: newer firmware's MediaPlayer has it, read-only;
// the older OAP one has only playFile/setTime). Logged, to see whether it found the tags anifetch writes into the
// file - what the cluster and the media screen show. Keys come as names or as their numbers. Text values are logged
// as their length only: titles and channels must not reach the log a report sends (redactLog matches them whole).
const META_KEYS = { 3: 'TITLE', 5: 'ARTIST', 7: 'ALBUM', 17: 'COVER_FILE', 44: 'LENGTH' };
function metadataLine(v) {
    const out = [];
    (Array.isArray(v) ? v : []).forEach((e) => {
        const k = e && (typeof e.key === 'number' ? META_KEYS[e.key] : e.key);
        if (!k || ['TITLE', 'ARTIST', 'ALBUM', 'COVER_FILE', 'LENGTH'].indexOf(k) < 0) return;
        const x = (e.value && typeof e.value === 'object') ? e.value : { v: e.value };
        const val = x.stringValue !== undefined ? x.stringValue : x.numeric !== undefined ? x.numeric : Object.keys(x).map((n) => x[n])[0];
        out.push(k + (typeof val === 'string' ? '(' + val.length + ' chars)' : '=' + String(val)));
    });
    return out.length ? out.join(' ') : 'no title, artist, album or cover';
}
// The two SOME/IP services' descriptions (the JSON someip.buildProxy takes). Per service, the first source that has it:
// 1. 'MainApp': MainApp's src-gen, made from MainApp's own manifest when MainApp was built (2021 MainApps list neither
//    service: their src-gen has no such file);
// 2. 'catalog': made at start from the unit's catalog (/etc/oap/someip/someip-interfaces.json) by the firmware's own
//    generator, the way MainApp's installer makes an app's someipInterfaces/ (kit/tools/oapgen/gen.js loads it; in a
//    child, anid.js --someip-gen: the catalog is 5 MB of JSON). The catalog is searched by service id, its name may differ;
// 3. 'built-in': BUILTIN below.
const IFACES = [
    { key: 'CommandControl', id: 'org.genivi.am.commandinterface.CommandControl', serviceId: 0xB020, inst: '1',
        proxy: { instances: '1', attributes: { listOfMainConnections: 'rs' }, methods: ['connect', 'disconnect'] },
        uses: { methods: ['connect', 'disconnect'], fields: ['listOfMainConnections'], events: [] } },
    { key: 'MediaPlayer', id: 'de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer', serviceId: 0xB042, inst: 'OapGenericMedia', proxy: '*',
        uses: { methods: ['sendButtonEvent', 'playFile', 'setTime'], fields: ['playerState', 'currentItemTime'], events: ['playbackErrorEvent'] } },
    // 0.1.205: optional (PCM only): source 287 is marked available through it before a connect. Found in the catalog only
    // (no built-in), so without it the PCM backend logs why and skips that step.
    { key: 'RoutingControlObserver', id: 'org.genivi.am.routinginterface.RoutingControlObserver', serviceId: 0xB022, inst: '1', optional: true,
        proxy: { instances: '1', methods: ['hookSourceAvailablityStatusChange'] },
        uses: { methods: ['hookSourceAvailablityStatusChange'], fields: [], events: [] } }
];
// what a description lacks of our instance and of what this file calls, subscribes to or reads ([]: usable)
function lacking(d, i) {
    if (!d || typeof d !== 'object') return ['everything'];
    const out = d.instances && typeof d.instances[i.inst] === 'number' ? [] : ['instance ' + i.inst];
    Object.keys(i.uses).forEach((kind) => i.uses[kind].forEach((n) => { if (!(d[kind] && d[kind][n])) out.push(n); }));
    return out;
}
const usable = (d, i) => lacking(d, i).length === 0;
// Last resort, used only when MainApp's src-gen and the catalog both lack a service: our own minimal description of the
// two services as our P18_23w44 unit (MainApp 8.3.2) has them, limited to what this file uses (the enums it decodes in
// full, the button enum to the three it sends). Ids, versions or instances may differ on other firmware: then the
// service never answers, and Audio.why says the car does not offer it.
const seqEnum = (names) => ({ t: 'Enum', w: 1, e: names.split(' ').reduce((o, n, i) => { o[n] = i; return o; }, {}) });
const named = (n, t) => Object.assign({ n: n }, t);
const struct = function () { return { t: 'Struct', e: Array.prototype.slice.call(arguments) }; };
const u16 = (n) => ({ n: n, t: 'UInt16' }), u32 = (n) => ({ n: n, t: 'UInt32' });
function builtin(key) {
    const amError = () => named('amError', seqEnum('E_OK E_UNKNOWN E_OUT_OF_RANGE E_NOT_USED E_DATABASE_ERROR E_ALREADY_EXISTS E_NO_CHANGE E_NOT_POSSIBLE E_NON_EXISTENT E_ABORTED E_WRONG_FORMAT E_MAX'));
    const ent = () => struct(named('EntError', seqEnum('OK GENERAL_ERROR BAD_ARGUMENT NOT_SUPPORTED NOT_AVAILABLE DESTINATION_FULL NOT_BOOKMARKABLE NOT_ENOUGH_SIMILAR_MUSIC METADATA_PROVIDER_OUT_OF_DATE MAX_NUMBER_DOWNLOADS_REACHED')));
    const rel = (o) => Object.assign(o, { reliable: true });
    if (key === 'CommandControl') {
        return { name: 'CommandControl', serviceId: 0xB020, version: { major: 1, minor: 1 }, instances: { 1: 1 },
            methods: {
                connect: { id: 1, schema: struct(u16('sourceID'), u16('sinkID')), retSchema: struct(u16('mainConnectionID'), amError()) },
                disconnect: { id: 2, schema: struct(u16('mainConnectionID')), retSchema: struct(amError()) }
            },
            fields: { listOfMainConnections: { schema: { n: 'am_MainConnection_L', t: 'ArrayD', nl: 0, xl: 100,
                e: struct(u16('mainConnectionID'), u16('sourceID'), u16('sinkID'), { n: 'delay', t: 'Int16' },
                    named('connectionState', seqEnum('CS_UNKNOWN CS_CONNECTING CS_CONNECTED CS_DISCONNECTING CS_DISCONNECTED CS_SUSPENDED CS_MAX'))) },
            getter: { id: 22 }, event: { id: 32769, groups: [1] } } },
            events: {},
            eventGroups: { fields: { 32769: [1] }, events: {} } };
    }
    return { name: 'MediaPlayer', serviceId: 0xB042, version: { major: 2, minor: 0 }, instances: { OapGenericMedia: 40 },
        methods: {
            sendButtonEvent: rel({ id: 257, schema: struct(named('button', { t: 'Enum', w: 1, e: { PLAY: 0, PAUSE: 1, STOP: 2 } }), named('action', seqEnum('PRESS RELEASE'))), retSchema: ent() }),
            playFile: rel({ id: 258, schema: struct({ n: 'path', t: 'Utf16D', bo: true }, u32('languageCode')), retSchema: ent() }),
            setTime: rel({ id: 264, schema: struct(u32('newTimeElapsed')), retSchema: ent() })
        },
        fields: {
            playerState: { schema: seqEnum('PLAYER_STATE_UNKNOWN PLAYER_STATE_PLAY PLAYER_STATE_STOP PLAYER_STATE_PAUSE PLAYER_STATE_FAST_FORWARD PLAYER_STATE_FAST_BACKWARD'),
                getter: rel({ id: 1 }), event: rel({ id: 32769, groups: [1] }) },
            currentItemTime: { schema: struct(u32('elapsed'), u32('total')), getter: rel({ id: 15 }), event: rel({ id: 32783, groups: [1] }) }
        },
        events: { playbackErrorEvent: rel({ id: 33025, groups: [101],
            schema: struct(named('event', seqEnum('NO_ERROR ITEM_UNPLAYABLE ITEM_CORRUPTED ITEM_CHANGE_DELAYED ITEM_NO_DATA NO_NETWORK DRM PLAYLIST_EMPTY ITEM_BUFFER_UNDERRUN'))) }) },
        eventGroups: { fields: { 32769: [1], 32783: [1] }, events: { 33025: [101] } } };
}
// os-release's VERSION ("P18_23w44.2-1-3"), for the line saying this car's software lacks the services
function osVersion(etcDir) {
    const m = /^VERSION="?([\w.-]{1,40})"?\s*$/m.exec(String(lines(path.join(etcDir, 'os-release')).join('\n')));
    return m ? m[1] : 'unknown';
}
// "v8.3.2-pr-847.1" (the v: a four-part version would read as an IP address to redactLog and health.clean)
function mainappVersion(srcGen) {
    const dir = path.dirname(srcGen);
    const v = (readJson(path.join(dir, 'package.json')) || {}).version || (readJson(path.join(dir, 'manifest.json')) || {}).version;
    return typeof v === 'string' && /^[\w.+-]{1,40}$/.test(v) ? 'v' + v : 'unknown';
}
const hex = (n) => (typeof n === 'number' ? '0x' + n.toString(16).toUpperCase() : '?');
const ver = (v) => (v && v.major !== undefined ? 'v' + v.major + '.' + v.minor : 'v?');
const instText = (m) => (m && typeof m === 'object' ? Object.keys(m).map((k) => k + '=' + m[k]).join(' ') : 'none');
// anid.js --someip-gen <catalog> <out.json> <oapgen.js> <keys JSON> (root, OAP_APPMGMT: the generator's bundle): what the
// catalog says of the two services (names and ids only) and, for the keys asked, their descriptions -> out.json
function someipGen(catalog, out, oapgen, keys) {
    const r = { info: {}, descs: {} };
    try {
        const db = JSON.parse(fs.readFileSync(catalog, 'utf8'));
        const ifs = db.interfaces || {}, manifest = { proxies: {} };
        r.db = String(db.version);
        IFACES.forEach((i) => {
            const name = Object.keys(ifs).filter((n) => ifs[n] && ifs[n].serviceId === i.serviceId)[0];
            if (!name) return;
            r.info[i.key] = { name: name, serviceId: i.serviceId, version: ifs[name].version, instances: (db.instanceIDs || {})[name] || null };
            if (keys.indexOf(i.key) >= 0) manifest.proxies[name] = i.proxy;
        });
        if (Object.keys(manifest.proxies).length) {
            const gen = require(oapgen).load('IFConfigGenerator').generate(db, manifest);
            IFACES.forEach((i) => { if (r.info[i.key] && manifest.proxies[r.info[i.key].name]) r.descs[i.key] = gen[r.info[i.key].name] || null; });
        }
    } catch (e) { r.error = String(e && e.message || e).slice(0, 200); }
    fs.writeFileSync(out, JSON.stringify(r), { mode: 0o600 });
}

function Audio(opts, handlers) {
    this.opts = opts;
    this.h = handlers; // {time(v), state(v), error(v)}
    this.cc = null;
    this.mp = null;
    this.connId = null;
    this.descP = null;     // the descriptions, found once (descriptions)
    this.from = null;      // {CommandControl, MediaPlayer}: 'MainApp' | 'catalog' | 'built-in'
    this.diag = [];        // what the report says of the services: the lines logged once
    this.unsupported = null; // the line saying this car lacks the services (why), while it does
}
// -> {CommandControl, MediaPlayer}: each from the first source that has it; once a daemon, never rejects
Audio.prototype.descriptions = function () {
    if (!this.descP) this.descP = this.resolve();
    return this.descP;
};
Audio.prototype.resolve = async function () {
    const o = this.opts, out = {}, from = {};
    const missing = IFACES.filter((i) => {
        const d = readJson(path.join(o.srcGen, i.id.replace(/\./g, '_') + '.json'));
        if (!d) return true;
        out[i.key] = d;
        from[i.key] = 'MainApp';
        return false;
    });
    const hasCatalog = fs.existsSync(o.catalog);
    const cat = missing.length && hasCatalog ? await this.fromCatalog(missing.map((i) => i.key)) : null;
    missing.forEach((i) => {
        const d = cat && cat.descs && cat.descs[i.key];
        if (usable(d, i)) { out[i.key] = d; from[i.key] = 'catalog'; }
        else if (i.optional) { out[i.key] = null; from[i.key] = 'none'; }
        else { out[i.key] = builtin(i.key); from[i.key] = 'built-in'; }
    });
    this.from = from;
    const diag = IFACES.map((i) => 'someip: ' + i.key + ' from ' + from[i.key]);
    diag.push('someip: MainApp ' + mainappVersion(o.srcGen) + ', catalog ' + (!hasCatalog ? 'missing' : !cat ? 'present, not needed'
        : (cat.db ? 'db v' + cat.db : 'not read') + (cat.error ? ', ' + cat.error : '')));
    if (cat && cat.info) {
        IFACES.forEach((i) => {
            const x = cat.info[i.key];
            diag.push('someip: catalog ' + i.key + ' ' + (!x ? 'none with service id ' + hex(i.serviceId) : (x.name === i.id ? '' : 'named ' + x.name + ' ') + hex(x.serviceId) +
                ' ' + ver(x.version) + ' instances ' + instText(x.instances)));
        });
    }
    // what goes to buildProxy, whatever its source (a src-gen file is used unchecked, as before)
    IFACES.forEach((i) => {
        const d = out[i.key] || {}, miss = lacking(d, i);
        diag.push('someip: in use ' + i.key + ' ' + hex(d.serviceId) + ' ' + ver(d.version) + ' ' + i.inst + '=' +
            (d.instances && d.instances[i.inst] !== undefined ? d.instances[i.inst] : 'none') + (miss.length ? ', lacks ' + miss.join(' ') : ''));
    });
    this.diag = diag;
    diag.forEach((l) => o.log(l));
    return out;
};
// the catalog route (child: anid.js --someip-gen), into the root-only state folder, made again at each start (a firmware
// update changes the catalog) -> its out.json, or {error}
Audio.prototype.fromCatalog = function (keys) {
    const o = this.opts, f = path.join(o.stateDir, 'someip.json');
    return new Promise((resolve) => {
        try {
            if (!fs.existsSync(o.stateDir)) { mkdirp(path.dirname(o.stateDir)); fs.mkdirSync(o.stateDir, 0o700); }
            try { fs.unlinkSync(f); } catch (e) { /* none yet */ }
        } catch (e) { return resolve({ error: 'state dir: ' + e.message }); }
        return cp.execFile(o.someipGenCmd[0], o.someipGenCmd.slice(1).concat([o.catalog, f, o.oapgen, JSON.stringify(keys)]),
            { timeout: 60000, cwd: '/', env: { OAP_APPMGMT: o.appMgmt }, maxBuffer: 64 << 10 }, (e, stdout, stderr) => {
                const r = readJson(f);
                if (r) return resolve(r);
                const last = String(stderr || '').trim().split('\n').pop();
                return resolve({ error: e && e.killed ? 'generator: no answer in 60 s' : 'generator: ' + (last || (e && e.message) || 'no result').slice(0, 200) });
            });
    });
};
// a failed start -> the reason logged: with a built-in description, the car most likely lacks the service
Audio.prototype.why = function (e) {
    const f = this.from || {};
    const guess = IFACES.some((i) => f[i.key] === 'built-in');
    this.unsupported = guess ? 'This car\'s software (' + osVersion(this.opts.etcDir) + ') does not offer the audio connection RideAni uses' : null;
    return this.unsupported ? this.unsupported + ' (' + e.message + ')' : e.message;
};
// "CommandControl from catalog, MediaPlayer from MainApp; MainApp v8.3.2-pr-847.1" (the health check's audio row), '' before
Audio.prototype.sources = function () {
    if (!this.from) return '';
    return IFACES.filter((i) => !i.optional).map((i) => i.key + ' from ' + this.from[i.key]).join(', ') + '; MainApp ' + mainappVersion(this.opts.srcGen);
};
Audio.prototype.init = async function () {
    if (this.cc && this.mp) return;
    const someip = typeof this.opts.someip === 'string' ? require(this.opts.someip) : this.opts.someip;
    const d = await this.descriptions();
    const cc = await someip.buildProxy(d.CommandControl, IFACES[0].inst);
    await cc.init();
    const mp = await someip.buildProxy(d.MediaPlayer, IFACES[1].inst);
    await mp.init();
    const h = this.h;
    const safe = (fn) => (v) => { try { fn(v); } catch (e) { this.opts.log('someip handler: ' + (e && e.stack || e)); } };
    mp.subscribe({ name: 'playerState', onReceive: safe(h.state) });
    mp.subscribe({ name: 'currentItemTime', onReceive: safe(h.time) });
    mp.subscribe({ name: 'playbackErrorEvent', onReceive: safe(h.error) });
    try {
        const r = mp.subscribe({ name: 'currentItemMetadata', onReceive: safe((v) => this.opts.log('player metadata: ' + metadataLine(v))) });
        if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch (e) { /* not in this firmware's MediaPlayer */ }
    this.cc = cc;
    this.mp = mp;
};
Audio.prototype.waitAvailable = async function () {
    const end = Date.now() + this.opts.availWaitMs;
    while (!(await this.cc.isAvailable())) {
        if (Date.now() > end) throw new Error('CommandControl not available');
        await sleep(100);
    }
};
// At start: a connection from our source left by a killed daemon would hold the sink.
Audio.prototype.dropLeftovers = async function () {
    await this.waitAvailable();
    const list = await this.cc.getValue('listOfMainConnections');
    const ours = (Array.isArray(list) ? list : []).filter((c) => c && c.sourceID === SOURCE_ID);
    for (const c of ours) {
        const r = await this.cc.callMethod('disconnect', { mainConnectionID: c.mainConnectionID }, 5000).catch((e) => String(e));
        this.opts.log('leftover connection ' + c.mainConnectionID + (c.connectionState ? ' (' + c.connectionState + ')' : '') + ' disconnect ' + JSON.stringify(r));
    }
    return ours.length;
};
// release() waits for a play in flight, so a stop during connect/playFile still finds connId
Audio.prototype.play = function (file) {
    const p = this.playNow(file);
    this.pending = p.catch(() => {});
    return p;
};
Audio.prototype.playNow = async function (file) {
    await this.init();
    await this.waitAvailable();
    const connect = async () => {
        const x = await this.cc.callMethod('connect', { sourceID: SOURCE_ID, sinkID: SINK_ID }, 5000);
        this.opts.log('connect ' + JSON.stringify(x));
        return x;
    };
    let r = await connect();
    if (r && r.amError === 'E_ALREADY_EXISTS') {
        // 7CHD6S: after a pause the car kept our source on a connection of its own, and playFile on it played nothing
        // until the user played again (a fresh connect): so that connection goes and ours is made anew
        await this.dropLeftovers();
        r = await connect();
    }
    if (!r || (r.amError !== 'E_OK' && r.amError !== 'E_ALREADY_EXISTS')) throw new Error('audio connect: ' + (r && r.amError));
    this.connId = r.mainConnectionID;
    if (this.connId === undefined || this.connId === null) this.connId = -1; // id unknown: release sweeps by source
    await this.beforePlayFile();
    const p = await this.mp.callMethod('playFile', { path: file, languageCode: 7695972 }, 5000);
    this.opts.log('playFile ' + JSON.stringify(p));
    if (!p || p.EntError !== 'OK') throw new Error('playFile: ' + (p && p.EntError));
};
// the daemon's hook run just before each playFile (the cluster's list, Daemon.hudList); never fails a play
Audio.prototype.beforePlayFile = function () {
    if (typeof this.preList !== 'function') return Promise.resolve();
    return Promise.resolve().then(() => this.preList()).catch((e) => this.opts.log('before playFile: ' + (e && e.message || e)));
};
// playFile again on the live connection: after a STOP the player needs the file, not PLAY
Audio.prototype.replay = function (file) {
    const t0 = Date.now();   // 0.1.182: how long the player takes to open the file (the silence at a chunk switch)
    const p = this.beforePlayFile().then(() => this.mp.callMethod('playFile', { path: file, languageCode: 7695972 }, 5000)).then((r) => {
        this.opts.log('replay ' + JSON.stringify(r) + ' in ' + (Date.now() - t0) + ' ms');
        if (!r || r.EntError !== 'OK') throw new Error('playFile: ' + (r && r.EntError));
    });
    this.pending = p.catch(() => {}); // release() waits for it, as for play()
    return p;
};
Audio.prototype.button = function (b) {
    if (!this.mp) return Promise.resolve();
    return this.mp.callMethod('sendButtonEvent', { button: b, action: 'PRESS' }, 3000)
        .catch((e) => this.opts.log(b + ' failed: ' + e));
};
// setTime(0) is ignored by the car's player (seen on the car: back to the start, the sound plays on where it was and
// the picture follows it back a second later), so the start is asked as 1 ms
Audio.prototype.seek = function (ms) {
    if (!this.mp) return Promise.resolve();
    return this.mp.callMethod('setTime', { newTimeElapsed: Math.max(1, Math.round(ms)) }, 3000).catch((e) => this.opts.log('setTime failed: ' + e));
};
// Every exit path ends here. Safe to call twice.
Audio.prototype.release = async function () {
    if (this.pending) await this.pending;
    if (this.releasing) await this.releasing;   // one under way (a paused player that plays on): its disconnect first
    if (this.connId === null) return;
    const id = this.connId;
    this.connId = null;
    const p = this.releasing = this.disconnect(id);
    try { await p; } finally { if (this.releasing === p) this.releasing = null; }
};
Audio.prototype.disconnect = async function (id) {
    await this.button('STOP');
    try {
        if (id === -1) throw new Error('no connection id');
        this.opts.log('disconnect ' + JSON.stringify(await this.cc.callMethod('disconnect', { mainConnectionID: id }, 5000)));
    } catch (e) {
        this.opts.log('disconnect failed: ' + e + '; sweeping source ' + SOURCE_ID);
        await this.dropLeftovers().catch((e2) => this.opts.log('sweep failed: ' + e2));
    }
};

// ---------------------------------------------------------------- log reports: what leaves the car (send_logs)
// text -> the same text with nothing that names the account, the car, the user or what was watched. k: what the daemon
// knows {secrets, titles, ids: {id: 'v'|'p'|'c'}}; salt: one report's, so a video keeps one tag (v#1a2b) in it, and
// reports can't be matched to each other. Node 8: no lookbehind, no named groups, no replaceAll.
function redactLog(text, k, salt, cacheDir) {
    const tag = (kind, id) => kind + '#' + crypto.createHash('sha256').update(salt + id).digest('hex').slice(0, 4);
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const longest = (a, min) => a.filter((x, i) => typeof x === 'string' && x.length >= min && a.indexOf(x) === i).sort((x, y) => y.length - x.length);
    let s = String(text);
    // what the daemon knows, word for word (min lengths: a short value would shred ordinary words)
    longest(k.secrets || [], 6).forEach((x) => { s = s.split(x).join('[secret]'); });
    longest(k.titles || [], 6).forEach((x) => { s = s.split(x).join('[title]'); });
    const ids = k.ids || {};
    longest(Object.keys(ids), 10).forEach((x) => { s = s.split(x).join(tag(ids[x], x)); });
    // the Store's proxy by context, at any length and whichever it was: "through socks5 <host:port>", "proxy <host:port>:"
    s = s.replace(/AIza[0-9A-Za-z_-]{30,}/g, '[secret]');   // a Gemini key, whichever (the daemon's own is in secrets too)
    s = s.replace(/(\bnetwork: through \w+ |\bproxy )(\[[0-9a-f:.]+\]|[^\s:\[\]]+):\d{1,5}\b/gi, '$1[proxy]');
    // tokens, cookies, e-mails
    s = s.replace(/\b(Bearer|OAuth)\s+[\w.~+\/-]+=*/gi, '$1 [secret]')
        .replace(/\bya29\.[\w.-]+/g, '[secret]').replace(/\b1\/\/[\w.-]{20,}/g, '[secret]')
        .replace(/\b((?:access_token|refresh_token|device_code|user_code|client_secret|id_token)["']?\s*[:=]\s*["']?)[^"'&\s,;}]+/gi, '$1[secret]')
        .replace(/\b(Set-Cookie|Cookie)\b\s*[:=].*/gi, '$1: [secret]')
        .replace(/\b(SAPISID|APISID|HSID|SSID|SID|LOGIN_INFO|VISITOR_INFO1_LIVE|YSC|__Secure-[\w-]+)=[^;\s"']+/g, '$1=[secret]')
        .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]');
    // a URL: its scheme and host only (googlevideo URLs carry ip= and signatures; paths carry ids)
    s = s.replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\/\s"'<>@]*@)?([^\/\s"'<>?#]+)[^\s"'<>]*/gi, '$1$2')
        // a path with a query and no scheme (urllib3's "with url: /videoplayback?...&ip=..."), a lone ip= value
        .replace(/\/[^\s"'()<>?]*\?[^\s"'()<>]+/g, '/[path]').replace(/\bip=[^&\s"'()]+/gi, 'ip=[ip]');
    // ids by their context: a cache path, the log lines that name one, yt-dlp's "[youtube] <id>:", JSON keys
    if (cacheDir) {
        s = s.replace(new RegExp(esc(cacheDir) + '([^\\s"\']*)', 'g'),
            (x, rest) => cacheDir + rest.replace(/\/([\w-]{11})(?=[\/.]|$)/g, (y, id) => '/' + tag('v', id)));
    }
    s = s.replace(/((?:\bv=|\bwatch\/|\/vi\/|youtu\.be\/|\/shorts\/|\/embed\/|\[youtube\]\s+|\b(?:fetch|thumb|prefetch|play|lru:)\s+|"(?:id|videoId|video_id)"\s*:\s*"))([\w-]{11})(?![\w-])/g,
        (x, pre, id) => pre + tag('v', id))
        .replace(/(lru removed )([\w#,-]+)/g, (x, pre, l) => pre + l.split(',').map((id) => (ID_RE.test(id) ? tag('v', id) : id)).join(','))
        .replace(/((?:\blist=|"playlistId"\s*:\s*"))([\w-]{2,64})/g, (x, pre, id) => pre + tag('p', id))
        .replace(/\bUC[\w-]{22}(?![\w-])/g, (id) => tag('c', id));
    // the car's VIN (17 characters, a letter among them), public IP addresses (v4: not 127/8, 10/8, 172.16/12, 192.168/16)
    s = s.replace(/\b[A-HJ-NPR-Z0-9]{17}\b/g, (x) => (/[A-Z]/.test(x) ? '[vin]' : x))
        .replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (x, a, b) => {
            a = Number(a); b = Number(b);
            const own = a === 127 || a === 10 || a === 0 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
            return own || x.split('.').some((n) => Number(n) > 255) ? x : '[ip]';
        })
        .replace(/\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){3,7}\b/gi, (x) => (/^(fe80|fc|fd)/i.test(x) ? x : '[ip]'));
    return s;
}
// the newest lines that fit in max bytes (a line on its own past max: none)
function lastBytes(ls, max) {
    let size = 0, i = ls.length;
    while (i > 0 && size + Buffer.byteLength(ls[i - 1]) + 1 <= max) size += Buffer.byteLength(ls[--i]) + 1;
    return ls.slice(i);
}
// a file's last n lines (from its last 256 KiB); [] when it can't be read
function tailLines(f, n) {
    try {
        const fd = fs.openSync(f, 'r');
        try {
            const size = fs.fstatSync(fd).size, len = Math.min(size, 256 << 10), b = Buffer.alloc(len);
            fs.readSync(fd, b, 0, len, size - len);
            const ls = b.toString('utf8').split('\n');
            if (len < size) ls.shift();   // cut mid-line
            return ls.filter(Boolean).slice(-n);
        } finally { fs.closeSync(fd); }
    } catch (e) { return []; }
}

// ---------------------------------------------------------------- daemon
function Daemon(o) {
    this.opts = Object.assign(defaults(), o || {});
    // every log line (the daemon's, Account's, Audio's: they all log through opts.log) also goes to a ring for send_logs
    const out = this.opts.log;
    this.ring = [];
    this.opts.log = (m) => {
        this.ring.push(laStamp(new Date()) + ' ' + m);
        if (this.ring.length > RING_MAX) this.ring.shift();
        out(m);
    };
    // 0.1.35: the last log lines go to the app too (its player shows them: where a playback stops, read on the screen)
    this.logging = false;
    this.log = (m) => {
        const line = String(m).replace(/\s+/g, ' ').slice(0, 120);
        if (!this.logging) { this.logging = true; try { this.emit({ ev: 'log', line: laStamp(new Date()).slice(11, 19) + ' ' + line }); } catch (e) { /* no app yet */ } this.logging = false; }
        this.opts.log(m);
    };
    this.seen = {};        // video/playlist/channel ids the app sent: a log report tags them (see report)
    this.reporting = false;
    this.state = 'idle';
    this.cur = null;      // {id, title, dir, rect, fill, gen}
    this.gen = 0;         // bumps on every play/stop: stale async work checks it
    this.client = null;
    this.child = null;
    this.deaths = 0;
    // VP9 failed on this car (anidec exit 4, or a VP9 stream anifetch could not read): kept in state/codec.json (setAvc1),
    // so later starts go straight to H.264 (deleting the file tries VP9 again)
    const codec = readJson(path.join(this.opts.stateDir, 'codec.json'));
    this.avc1Only = !!this.opts.h264Only || !!(codec && codec.avc1 === true);
    this.codecRetry = null; // the video last fetched again as H.264 after anidec's exit 4 (once a video)
    this.videoOn = true;
    this.paused = false;
    this.elapsed = 0;
    this.total = 0;
    this.stoppedAt = null;
    this.lastTimeEv = 0;
    this.sawPlay = false;
    this.ticking = false;
    this.preparing = null; // id the fetcher is writing
    this.fetcher = null;   // anifetch.py, as the fetch uid
    this.ram = null;       // WP8: the RAM folder (start: pickRam), else null: the cache on flash
    this.fetchedMs = Infinity; // video fetched up to there (pts ms)
    this.anidecKnew = Infinity; // fetchedMs when the running anidec started (its index then)
    this.videoBehind = false; // its last seek went past the video fetched: a new anidec at the clock once it is there
    this.buffering = false;
    this.chunkBase = 0; this.chunkEnd = null; this.playingFile = null;   // 0.1.15: a library video's current sound chunk
    this.seekWait = false; // a seek to a chunk not fetched yet: the player is stopped, the state buffering until that chunk is done
    this.nextWait = false; // 0.1.47: a chunk boundary waits for the next chunk (the sound is stopped, the picture is not paused by it)
    this.switching = false; // a chunk switch under way: the player's events until it ends are the switch's, not ours
    this.replaying = null; // {gen} of the replayAt under way (onTime drops the restarting file's times)
    this.settle = null;    // {ms, until}: after the switch, ignore the player's stale times below ms
    this.lastTickAt = 0;
    this.thumbQ = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
    this.thumbN = 0;
    this.timers = [];
    this.ready = new Promise((r) => { this.readyResolve = r; }); // leftover check done
    const audioHandlers = {
        time: (v) => this.onTime(v),
        state: (v) => this.onPlayerState(v),
        error: (v) => this.onPlaybackError(v)
    };
    // 0.1.192: the MediaPlayer backend unless opts.audioMode is 'pcm' (0.1.194: built, untested on the car)
    // 0.1.198: the switch (the app's setting, hello / audio): the media player unless the switch is on (off = the default)
    this.audioHandlers = audioHandlers;
    this.mediaAudio = new Audio(this.opts, audioHandlers);
    this.audioKind = this.opts.audioMode === 'pcm' ? 'pcm' : 'mediaplayer';
    this.audioNext = null;   // a switch asked while a video plays: applied at the next play
    this.audio = this.audioKind === 'pcm' ? new PcmAudio(this.opts, this.mediaAudio, audioHandlers) : this.mediaAudio;   // 0.1.194: pcm = tidal-player over CarLife (source 287)
    this.audio.preList = () => this.hudList();
    this.hudOff = false;   // the player refused the list once (older firmware): not asked again until a restart
    this.childFetch = !this.opts.httpRequest;
    if (this.childFetch) this.opts.httpRequest = (m, u, h, b, t) => this.httpFetch({ method: m, url: u, headers: h, body: b, timeoutMs: t });
    this.fetchUid = null;
    this.webUid = null;    // the phone remote's server (remote.js), picked when it is first turned on
}
// the fetch uid (picked on first need; none: an error naming why, never a crash)
Daemon.prototype.uid = function () {
    if (this.fetchUid === null) {
        try { this.fetchUid = pickFetchUid(this.opts); } catch (e) { this.log('internet uid: ' + e.message); }
    }
    if (this.fetchUid === null) throw Object.assign(new Error('no internet uid on the car (see the log)'), { noUid: true });
    return this.fetchUid;
};
// youtube.com, as the fetch uid. The clock wrong: anifetch.py makes the request (`request`, the same answer), because
// Node 8 has no way to skip only the certificate dates, and rejectUnauthorized:false would skip the whole check
Daemon.prototype.httpFetch = function (req) {
    try {
        // sign-in (refresh token, client secret) and the Gemini key never cross date-unchecked TLS: they fail with the
        // clock error instead, which is not invalid_grant, so the account stays signed in for when the clock is set
        const env = { childEnv: this.proxyEnv() };
        // a binary answer (a thumb) only comes from the node helper; while the clock is wrong it fails with the TLS error
        if (req.binary) return fetchRequest(Object.assign({}, this.opts, env), this.uid(), req);
        if (/^https:\/\/([^/]+\/o\/oauth2\/|generativelanguage\.googleapis\.com\/)/.test(String(req.url || '')) || !this.certTime()) return fetchRequest(Object.assign({}, this.opts, env), this.uid(), req);
        const o = Object.assign({}, this.opts, env, { fetchCmd: this.opts.fetcher.concat(['request', '--no-cert-time', '--cache-dir', this.ytc(), '--lease', this.opts.leaseFile]) });
        return fetchRequest(o, this.uid(), Object.assign({}, req, { headers: Object.assign({ 'User-Agent': TV_UA }, req.headers || {}) }));
    } catch (e) { return Promise.reject(e); }
};
// the head unit's date while its clock is wrong (TLS then skips the certificate dates), else null; asked at each
// fetcher spawn, since the clock may be set while driving. A change after hello is told to the app (`clock`)
Daemon.prototype.certTime = function () {
    const c = clockBehind((this.opts.now || Date.now)());
    if (this.clockSaid === undefined) return null;   // no hello on this connection: no app could warn, so dates checked
    if (this.clockSaid !== undefined && c !== this.clockSaid) {
        this.clockSaid = c;
        this.log(c ? 'clock wrong (' + c + '): certificate dates not checked' : 'clock right again: certificate dates checked');
        this.emit({ ev: 'clock', clock: c });
    }
    return c;
};
// 0.1.32: the picture or sound needs the chunk that holds ms, and it is not cut yet: the fetch moves there (its own
// "seek <ms>" line; the fetch drops what it collected for the chunk before). The wait for it (waitChunk) ends when it comes.
// 0.1.66: the fetch's play position: the streaming fetcher holds at 120 s ahead of "pos" (it had none: 0, so it stopped at
// 121998 ms and the next chunk never came). Sent at events only (a new fetch, a seek, a chunk boundary), not on a timer.
Daemon.prototype.sendFetchPos = function (at) {
    const f = this.fetcher;
    if (!f || !f.stdin || !this.cur || !isLib(this.cur.id)) return;
    // 0.1.76: while a seek waits for its chunk, the play position is the seek's target: the player's clock still shows the
    // old place (26799 ms after a seek to 903828 ms), and sending that made the fetch wait forever
    if (at === undefined && this.videoSeekPending !== null && this.videoSeekPending !== undefined) at = this.videoSeekPending;
    const live = this.state === 'playing' && !this.paused && !this.seekWait && !this.nextWait;
    const ms = at !== undefined ? Math.max(0, Math.round(at)) : Math.max(0, Math.round(this.elapsed + (live ? Date.now() - this.lastTickAt : (this.nextWait ? this.chunkEnd - this.elapsed : 0))));
    this.posSent = ms;
    try { f.stdin.write('pos ' + ms + '\n'); } catch (e) { /* it ended */ }
};
Daemon.prototype.fetchSeek = function (ms) {
    const f = this.fetcher;
    if (!f || !f.stdin || !this.cur || !isLib(this.cur.id)) { this.log('fetch: seek ' + Math.max(0, Math.floor(ms)) + ' not sent (' + (!f ? 'no fetcher' : 'not a library video') + ')'); return; }
    // VERBOSE 0.1.149 (off): { const cl = (this.cur && this.cur.chunks) || [], kk = cl.length ? chunkAt(cl, Math.max(0, ms)) : null; this.log('fetch: seek ' + Math.max(0, Math.floor(ms)) + (kk ? ' -> chunk ' + kk.i + ' done ' + !!cl[kk.i].done : '')); }   // 0.1.54   // 0.1.40
    try { f.stdin.write('seek ' + Math.max(0, Math.floor(ms)) + '\n'); } catch (e) { /* it ended */ }
    // 0.1.73: the play position is the seek's target. Without this the fetch got the old position (elapsed is not moved
    // yet here): 10952 ms after a seek to 901374 ms, so it waited for room forever (fetched 862753 ms, 120 s ahead of play).
    this.sendFetchPos(Math.max(0, Math.floor(ms)));
};
Daemon.prototype.spawnFetchUid = function (cmd, args, stdin, extraEnv) {
    const ids = this.opts.noSetuid ? {} : { uid: this.uid(), gid: this.uid() };
    return cp.spawn(cmd[0], cmd.slice(1).concat(args), Object.assign(ids, { cwd: '/', env: Object.assign({}, this.proxyEnv(), extraEnv || {}), stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] }));
};
// The Store's proxy as every fetch-uid child's env (proxy.js toEnv), read again at each spawn: a change in the Store
// applies to the next request. A change drops the spare (its yt-dlp was set up with the old one) and is logged by
// host:port alone; a setting that is wrong fails every request (never direct, which would bypass what the user set),
// unless the app's switch is off: then direct, whatever the Store holds.
Daemon.prototype.proxySetting = function () {
    const raw = proxy.readSetting(this.opts.storeConf), s = this.proxyMode() === 'off' ? null : raw;
    const key = JSON.stringify(proxy.toEnv(s));   // a new password counts as a change too
    if (key !== this.proxyKey) {
        this.proxyKey = key;
        this.log('network: ' + (!s ? 'direct' : s.error ? s.error : 'through ' + s.proxy.kind + ' ' + s.proxy.label) + (s ? ' (the Store\'s proxy setting)'
            : this.proxyMode() === 'off' ? ' (the Store\'s proxy is off in RideAni)' : ''));
    }
    // the app's switch follows the Store until the user flips it: told when a proxy is set or cleared there
    const set = raw !== null;
    if (set !== this.proxyStore) { const told = this.proxyStore !== undefined; this.proxyStore = set; if (told) this.emit({ ev: 'proxy', mode: this.proxyMode(), store: set }); }
    return s;
};
Daemon.prototype.proxyEnv = function () { return proxy.toEnv(this.proxySetting()); };
// yt-dlp's cache dir (5 chars: listCache's 11-char id filter skips it), the fetch uid's. Root makes and chowns only
// this folder (in root's cache/, so it cannot be swapped); everything below it (info/, yt-dlp's files) is the fetcher's
Daemon.prototype.ytc = function () {
    const ytc = path.join(this.opts.cacheDir, 'anidlp');
    if (!fs.existsSync(ytc)) fs.mkdirSync(ytc, 0o700);
    this.chownFetch(ytc);
    return ytc;
};


// ---- speed: a warm anifetch.py (yt-dlp loaded: ~1.2 s on the car) takes the next job, and the stream lookup
// (~2.5 s) runs while the controller rests on a tile (prefetch), so a play skips both
Daemon.prototype.spawnJob = function (job, extraEnv) {
    if (this.certTime()) job = [job[0], '--no-cert-time'].concat(job.slice(1));
    this.proxySetting();   // a Store proxy change since the spare started drops it
    const s = this.spare;
    this.spare = null;
    if (s && s.child.exitCode === null && s.child.signalCode === null) { // still loading: serve reads the job once warm
        if (job.indexOf('--stream') >= 0) s.child.stdin.write(JSON.stringify(job) + '\n');   // (WP8: it reads "pos" lines after it)
        else s.child.stdin.end(JSON.stringify(job) + '\n');
        return s.child;
    }
    if (s) { try { s.child.kill('SIGKILL'); } catch (e) { /* gone */ } }
    return this.spawnFetchUid(this.opts.fetcher, job, job.indexOf('--stream') >= 0, extraEnv);
};

// hands a folder root just made to the fetch uid. chownSync follows symlinks, so only a direct child of root's
// cache/ (nobody else can swap it); never a path below a fetch-owned folder (a symlink there: any file to the fetch uid)
// (WP8: or a direct child of the RAM folder, which pickRam checked is root's own real folder, as checkCacheDir does cache/)
Daemon.prototype.chownFetch = function (p) {
    const up = path.dirname(path.resolve(p));
    if (up !== path.resolve(this.opts.cacheDir) && !(this.ram && up === path.resolve(this.ram))) throw new Error('chownFetch outside the cache: ' + p);
    if (!this.opts.noSetuid) fs.chownSync(p, this.uid(), this.uid());
};
// a folder under cache/: a fetch-uid tree is emptied by its owner (rm -rf runs as that uid, so a symlink in it
// reaches nothing that uid could not already touch), then root removes the empty folder (rmdir: never follows one).
// A root-owned tree (or a file) as before. Throws if it stays (logged by the callers), never falls back to root's walk.
// ---- WP8: the video window in RAM. ramMount: dir is itself a tmpfs mount point (/proc/mounts' text), so the unit's
// size cap holds (a folder on /run or /dev/shm would be an uncapped tmpfs); pickRam: ramDir so, made 0711 as the cache
// (the media engine passes through to a video's folder), else null (the window goes to flash)
function ramMount(dir, mounts) {
    return String(mounts || '').split('\n').some((l) => {
        const f = l.split(' ');
        return f.length >= 3 && f[1].replace(/\\040/g, ' ') === dir && f[2] === 'tmpfs';
    });
}
Daemon.prototype.pickRam = function () {
    const o = this.opts, d = o.ramDir;
    let mounts = '';
    try { mounts = fs.readFileSync('/proc/mounts', 'utf8'); } catch (e) { /* not Linux: none unless ramCheck is off */ }
    if (!d) return null;
    if (o.ramCheck && !ramMount(d, mounts)) { this.log('ram dir ' + d + ': not a tmpfs mount point: not used'); return null; }
    try {
        mkdirp(d);
        // root's own real folder, as cache/ (checkCacheDir): a folder or a symlink put there first would point
        // chownFetch's and every root step's video folders elsewhere
        const st = fs.lstatSync(d);
        if (!st.isDirectory()) throw new Error('not a folder (a symlink?)');
        if (st.uid !== process.getuid()) throw new Error('owned by uid ' + st.uid);
        fs.chmodSync(d, 0o711);
        return d;
    } catch (e) { this.log('ram dir ' + d + ': ' + e.message + ': not used'); }
    return null;
};
Daemon.prototype.rmTree = function (p) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (!st.isDirectory() || st.uid === 0) { rmrf(p); return; }   // root's own: rm never runs as root
    if (inRanges(this.appRanges(), st.uid)) throw new Error('rm ' + p + ': owned by app uid ' + st.uid + ', left alone');
    // the owner (the fetch uid, or one it had before); its gid as every fetch spawn's: the same number
    const ids = this.opts.noSetuid ? {} : { uid: st.uid, gid: st.uid };
    const r = cp.spawnSync('/bin/rm', ['-rf', '--', p], Object.assign(ids, { cwd: '/', env: {}, stdio: 'ignore', timeout: 30000 }));
    if (r.error) this.log('rm ' + p + ': ' + r.error.message);   // (exit 1 is normal: it cannot remove p itself, root's cache/ holds it)
    try { fs.rmdirSync(p); } catch (e) { if (e.code !== 'ENOENT') throw e; }
};

// cache/ must be root's own real folder, else a swapped one points every root step in it elsewhere: refuse to start.
// 0711: the fetch uid reaches its own folders in it, nobody else can list what was watched (a wider mode is fixed)
Daemon.prototype.checkCacheDir = function () {
    const dir = this.opts.cacheDir, me = process.getuid();   // root on the car (a test: its own uid)
    try { mkdirp(dir); } catch (e) { this.log('cache dir: ' + e.message); }
    const refuse = (why) => Object.assign(new Error('cache dir ' + dir + ' ' + why + ': not starting'), { refuse: true });
    let st;
    try { st = fs.lstatSync(dir); } catch (e) { throw refuse(e.message); }
    if (!st.isDirectory()) throw refuse('is not a folder (a symlink?)');
    if (st.uid !== me) throw refuse('is owned by uid ' + st.uid + ', not ' + me);
    if (st.mode & 0o022) this.log('SECURITY: cache dir ' + dir + ' was ' + (st.mode & 0o777).toString(8) + ' (group/other writable): set to 711');
    fs.chmodSync(dir, 0o711);
};
// MainApp's app uid ranges (mainappRanges), kept once read: they do not change while it runs. null: unknown
Daemon.prototype.appRanges = function () {
    if (!this.ranges) this.ranges = mainappRanges(this.opts);
    return this.ranges;
};
Daemon.prototype.start = async function () {
    this.checkCacheDir();
    try { mkdirp(this.opts.logDir); } catch (e) { this.log('log dir: ' + e.message); }
    this.ram = this.pickRam();
    this.log(this.ram ? 'video windows in RAM: ' + this.ram : 'video windows on flash: no tmpfs mounted at ' + this.opts.ramDir);
    this.listen();
    // the uplink learns our fetch uid at start (its 5 s rescan), before anyone signs in
    if (this.childFetch && this.fetchUid === null) { try { this.fetchUid = pickFetchUid(this.opts); } catch (e) { this.log('internet uid: ' + e.message); } }
    // 0.1.199: the watchdog runs only while a video plays (setState starts and stops it), not while idle
    this.timers.push(setInterval(() => this.guard(() => this.lockSocket()), this.opts.tickMs));   // a reinstall can change the app's uid
    
    this.prune();
    // The SOME/IP services may come up after us at boot: retry until the leftover check ran (logged when the reason changes)
    for (let last = null; ;) {
        try {
            await this.audio.init();
            await this.audio.dropLeftovers();
            this.audio.unsupported = null;
            if (last) this.log('someip ready');
            this.readyResolve();
            break;
        } catch (e) {
            const why = this.audio.why(e);
            if (why !== last) this.log('someip not ready: ' + why);
            last = why;
            await sleep(this.opts.someipRetryMs);
        }
    }
};
Daemon.prototype.guard = function (fn) {
    try {
        const r = fn();
        if (r && r.catch) r.catch((e) => this.fault(e));
    } catch (e) {
        this.fault(e);
    }
};
// uncaughtException / unhandledRejection / handler errors: log, release audio, idle.
Daemon.prototype.fault = function (e) {
    this.log('fault: ' + (e && e.stack || e));
    this.emit({ ev: 'error', msg: 'internal error: ' + (e && e.message || e) });
    this.stop('idle').catch((e2) => this.log('stop after fault: ' + e2));
};

// ---- control socket
Daemon.prototype.listen = function () {
    const sock = this.opts.sock;
    try { mkdirp(path.dirname(sock)); } catch (e) { this.log('socket dir: ' + e.message); }
    try { fs.unlinkSync(sock); } catch (e) { /* none */ }
    this.server = net.createServer((c) => this.guard(() => this.onClient(c)));
    this.server.on('error', (e) => this.log('ctl server: ' + e.message));
    this.server.listen(sock, () => {
        this.sockUid = undefined;   // nothing applied yet: lockSocket sets the mode and logs it
        this.lockSocket();
        this.log('listening on ' + sock);
    });
};
// the uid MainApp's registry gives RideAni's app (apps/rideani.json userId), null if it cannot be read or is
// not an app's: an integer (or all-digit string) inside MainApp's app uid ranges (unchecked while those are unknown),
// never the fetch uid
Daemon.prototype.appUid = function () {
    const f = path.join(this.opts.oapRoot, 'oap_12201', 'data', 'apps', 'rideani.json');
    const e = this.regOk(f) ? readJson(f) : null;
    const v = e && e.userId;
    const u = typeof v === 'number' || typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
    return this.okAppUid(u) ? u : null;
};
Daemon.prototype.okAppUid = function (u) {
    const cfg = this.appRanges();
    return isId(u) && u <= MAX_UID && u !== this.fetchUid && u !== this.webUid && (!cfg || inRanges(cfg, u));
};
// the last good app uid, kept in state/app-uid.json (root's): a failed registry read keeps it, a restart too
Daemon.prototype.knownAppUid = function () {
    const f = path.join(this.opts.stateDir, 'app-uid.json');
    if (this.lastAppUid === undefined) {
        const k = Number((readJson(f) || {}).uid);
        this.lastAppUid = this.okAppUid(k) ? k : null;
    }
    const u = this.appUid();
    if (u === null && this.lastAppUid !== null && this.appRemoved()) {
        // uninstalled (or mid-reinstall): its old uid may go to another app, so root only until an entry comes back
        if (!this.regGone) this.log('ctl.sock: RideAni is no longer in MainApp\'s registry: root only');
        this.regGone = true;
        return 0;
    }
    this.regGone = false;
    if (u === null) {
        if (this.lastAppUid !== null && !this.regBad) this.log('ctl.sock: no valid app uid in MainApp\'s registry: kept ' + this.lastAppUid);
        this.regBad = true;
        return this.lastAppUid;
    }
    this.regBad = false;
    if (u !== this.lastAppUid) {
        this.lastAppUid = u;
        try {
            if (!fs.existsSync(this.opts.stateDir)) { mkdirp(path.dirname(this.opts.stateDir)); fs.mkdirSync(this.opts.stateDir, 0o700); }
            writeIfChanged(f, JSON.stringify({ uid: u }) + '\n', 0o600);
        } catch (e) { this.log('app uid: ' + e.message); }
    }
    return u;
};
// true when MainApp's apps folder lists fine and has no rideani.json (a read error is not a removal)
Daemon.prototype.appRemoved = function () {
    const d = path.join(this.opts.oapRoot, 'oap_12201', 'data', 'apps');
    try { return this.regOk(d) && fs.readdirSync(d).indexOf('rideani.json') < 0; }
    catch (e) { return false; }
};
// every app can write /var/opt/public/oap (group mgu_persist), so one could rename oap_12201 and plant its own
// registry: trust a path only when each part from oap_12201 down is no symlink, owned by MainApp (or root) and not
// world-writable
Daemon.prototype.regOk = function (p) {
    const top = path.join(this.opts.oapRoot, 'oap_12201'), parts = path.relative(top, p).split(path.sep);
    let cur = top;
    for (let i = 0; i <= parts.length; i++) {
        if (i > 0) cur = path.join(cur, parts[i - 1]);
        let st;
        try { st = fs.lstatSync(cur); } catch (e) { return false; }
        if (st.isSymbolicLink() || (st.uid !== this.opts.mgrUid && st.uid !== 0) || (st.mode & 0o002)) {
            if (!this.regUntrusted) this.log('ctl.sock: MainApp\'s registry is not MainApp\'s (' + cur + '): ignored');
            this.regUntrusted = true;
            return false;
        }
    }
    this.regUntrusted = false;
    return true;
};
// ctl.sock belongs to the app's uid alone (<uid>:root 0600): no other app can play, read feeds or sign out. Shared
// (0660 root:tm_oap_app, every app can connect) only while no app uid was ever known (a fresh install whose registry
// cannot be read). Applied only when it changes, logged then; a connection made before a change is dropped (the app
// reconnects every 2 s under the new owner). A failed chown keeps the previous owner (root only if none), never shared.
// sockUid (read it through sockShared()): the uid it is locked to, 0 root only, null while shared, undefined before listen
Daemon.prototype.lockSocket = function () {
    if (!this.server || !this.server.listening) return;
    const u = this.knownAppUid(), sock = this.opts.sock, was = this.sockUid;
    if (u === was) return;
    try {
        if (u === null) { fs.chmodSync(sock, 0o660); fs.chownSync(sock, 0, this.opts.sockGid); }
        else { fs.chmodSync(sock, 0o600); fs.chownSync(sock, u, 0); }   // closed first, then handed over
        this.log(u === null ? 'ctl.sock: shared with every app (0660 root:tm_oap_app): no app uid known' : u === 0 ? 'ctl.sock: root only (0600)' : 'ctl.sock: app uid ' + u + ' only (0600)');
        this.sockUid = u;
        this.sockErr = null;
    } catch (e) {
        if (u === null) {
            this.sockUid = null;   // shared anyway (0660); the group is best effort (not root: tests)
        } else {
            let back = 0;
            try { if (typeof was === 'number' && was > 0) { fs.chownSync(sock, was, 0); back = was; } } catch (e2) { /* root only */ }
            this.sockUid = back;
        }
        if (e.message !== this.sockErr) this.log('ctl.sock: ' + e.message + (u === null ? ': shared with every app (0660 root:tm_oap_app)' : this.sockUid ? ': kept app uid ' + this.sockUid : ': root only (0600)'));
        this.sockErr = e.message;   // once, not every tick
    }
    if (this.sockUid !== was && was !== undefined && this.client) {
        this.log('ctl.sock: owner changed: the connected client is dropped');
        this.client.destroy();
    }
};
Daemon.prototype.onClient = function (c) {
    if (this.client) {
        this.log('new client replaces the old one');
        const old = this.client;
        this.client = null; // its close must not stop playback for the new one
        old.destroy();
    }
    this.client = c;
    this.hl = this.gl = null;   // hello's lang and region hold for this connection only
    this.clockSaid = undefined; // what hello (then `clock`) told this connection about the clock; undefined: no hello yet
    c.setEncoding('utf8');
    let buf = '';
    c.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (line) this.guard(() => this.onLine(line));
        }
        // the limit is for one unfinished line: several whole commands in one chunk are not one long line
        if (buf.length > 65536) { this.log('client line too long'); c.destroy(); }
    });
    c.on('error', (e) => this.log('client: ' + e.message));
    c.on('close', () => {
        if (this.client !== c) return;
        this.client = null;
        this.log('client gone: stop');
        this.stop('idle').catch((e) => this.log('stop: ' + e));
    });
};
// ---- RideAni library: the server's address and token (kept by library.js in stateDir); requests go out as httpFetch does
Daemon.prototype.lib = function () {
    if (!this._lib) {
        const self = this;
        this._lib = new Library({
            stateDir: this.opts.stateDir,
            // (0.1.4) as the fetch uid's child, like every outside request: the daemon itself (root) is not let out
            request: function (method, url, headers, body, opts) {
                return self.httpFetch({ method: method, url: url, headers: headers || null, body: body || null,
                    timeoutMs: 10000, binary: !!(opts && opts.binary) });
            }
        });
    }
    return this._lib;
};
// `library_thumb` {key, kind, id} -> libthumb{key, w, h, rgba} (base64) or libthumb{key, error}: a library episode's
// still (kind 'ep', 320x180) or a series' poster (kind 'sr', 160x240). key is the app's own name, echoed back.
// One at a time: the server is asked for one picture at once.
// At most LIB_THUMB_PARALLEL are worked on at once; the rest wait in order. A key asked and not yet answered is not
// queued twice. library.js keeps the pictures it fetched (a cached one is not asked of the server again).
const LIB_THUMB_PARALLEL = 3;
Daemon.prototype.libraryThumb = function (m) {
    const key = typeof m.key === 'string' && m.key.length > 0 && m.key.length <= 64 ? m.key : null;
    if (!key) return this.emit({ ev: 'libthumb', key: null, error: { code: 'bad_request', msg: 'key: 1 to 64 characters' } });
    this.libThumbWait = this.libThumbWait || [];
    this.libThumbKeys = this.libThumbKeys || new Set();
    this.libThumbBusy = this.libThumbBusy || 0;
    if (this.libThumbKeys.has(key)) return undefined;
    this.libThumbKeys.add(key);
    this.libThumbWait.push({ key: key, kind: m.kind, id: m.id });
    return this.pumpLibThumbs();
};
Daemon.prototype.pumpLibThumbs = function () {
    const self = this;
    while (this.libThumbBusy < LIB_THUMB_PARALLEL && this.libThumbWait.length) {
        const job = this.libThumbWait.shift();
        this.libThumbBusy++;
        Promise.resolve().then(function () { return self.lib().thumb(job.kind, job.id); }).then(
            function (t) { self.emit({ ev: 'libthumb', key: job.key, w: t.w, h: t.h, rgba: t.rgba.toString('base64') }); },
            function (e) {
                self.emit({ ev: 'libthumb', key: job.key,
                    error: { code: e.code || 'failed', msg: String(e.message || e), status: e.status || null } });
            }
        ).then(function () {
            self.libThumbBusy--;
            self.libThumbKeys.delete(job.key);
            self.pumpLibThumbs();
        });
    }
    return undefined;
};

// the answer goes back as library{what, data} or library{what, error:{code, msg, status}}; extra echoes the request
Daemon.prototype.libraryCall = function (what, call, extra) {
    const self = this;
    return call().then(
        function (data) { self.emit(Object.assign({ ev: 'library', what: what, data: data }, extra || {})); },
        function (e) {
            self.emit(Object.assign({ ev: 'library', what: what,
                error: { code: e.code || 'failed', msg: String(e.message || e), status: e.status || null } }, extra || {}));
        });
};
Daemon.prototype.librarySettings = function (m) {
    try {
        this.lib().configure(m.server, m.token);
    } catch (e) {
        return this.emit({ ev: 'library', what: 'settings', error: { code: e.code || 'bad_settings', msg: e.message } });
    }
    return this.emit(Object.assign({ ev: 'library', what: 'settings' }, this.lib().status()));
};

Daemon.prototype.emit = function (o) {
    if (!this.client) return;
    try { this.client.write(JSON.stringify(o) + '\n'); } catch (e) { this.log('emit: ' + e.message); }
};
Daemon.prototype.onLine = function (line) {
    let m;
    try { m = JSON.parse(line); } catch (e) { return this.emit({ ev: 'error', msg: 'bad json' }); }
    if (!m || typeof m.cmd !== 'string') return this.emit({ ev: 'error', msg: 'no cmd' });
    this.usedAt = Date.now();
    // 0.1.40: every command from the app goes in the log (not the polls: status, thumb, positions, auth_status)
    if (['status', 'thumb', 'positions', 'auth_status'].indexOf(m.cmd) < 0) {
        this.log('app: ' + m.cmd + (m.ms !== undefined ? ' ms=' + m.ms : '') + (typeof m.id === 'string' ? ' id=' + m.id : '') +
            (m.quality !== undefined ? ' quality=' + m.quality : '') + (m.on !== undefined ? ' on=' + m.on : ''));
    }
    if (typeof m.id === 'string') this.see(m.cmd === 'playlist' ? 'p' : m.cmd === 'channel' ? 'c' : 'v', m.id);
    switch (m.cmd) {
    
    
    case 'status': this.sendState(); if (this.total) this.emit({ ev: 'time', elapsed: this.elapsed, total: this.total });  return undefined;   // (a restarted app: the playing video's chapters too)
    
    
    
    case 'play': return this.play(m.id, m.rect, !!m.fill, m.at, m.quality, m.skip, undefined, m.noUpscale === true, m.next);
    case 'pause': return this.pause();
    case 'resume': return this.resume();
    case 'seek': return this.seek(m.ms);
    case 'stop': return this.stop('idle');
    case 'video': return this.setVideo(!!m.on);
    case 'fill': return this.setFill(!!m.on);
    
    
    
    
    
    
    
    
    case 'send_logs': return this.sendLogs(m.app);
    case 'hello': return this.hello(m);
    case 'audio': return this.setAudioMode(!!m.pcm);   // 0.1.198: the app's sound switch (on = PCM, off = media player)
    case 'health': return this.health();
    
    
    
    
    
    
    
    
    
       // 0.4.1
    case 'proxy': return this.proxy(m.mode);
    
    
    
    case 'clear_cache': return this.clearCache();
    // RideAni library (library.js): the AniDownloader server's API
    case 'library_settings': return this.librarySettings(m);
    case 'library_status': return this.emit(Object.assign({ ev: 'library', what: 'status' }, this.lib().status()));
    case 'library_series': return this.libraryCall('series', () => this.lib().series(m.offset, m.limit), { offset: m.offset });
    case 'library_series_detail': return this.libraryCall('series_detail', () => this.lib().seriesDetail(m.id), { id: m.id });
    case 'library_series_episodes': return this.libraryCall('series_episodes', () => this.lib().seriesEpisodes(m.id), { id: m.id });
    case 'library_movies': return this.libraryCall('movies', () => this.lib().movies(m.offset, m.limit), { offset: m.offset });
    case 'library_item': return this.libraryCall('item', () => this.lib().item(m.id), { id: m.id });
    case 'library_search': return this.libraryCall('search', () => this.lib().search(m.q, m.limit), { q: m.q });
    case 'library_thumb': return this.libraryThumb(m);
    case 'subtitle': return this.subtitleCmd(m.id);
    case 'library_prepare': return this.libraryCall('prepare', () => this.lib().prepare(m.id), { id: m.id });
    default: return this.emit({ ev: 'error', msg: 'unknown cmd ' + m.cmd });
    }
};
// `hello` {app, lang?, region?} -> hello{service, caps}. A lang or region that does not match is dropped (logged), never
// refused: the app still learns the caps. Kept for this connection (onClient clears them) as the hl / gl of its requests
// 0.1.198: the sound backend by the switch. Off = the MediaPlayer (the default). While a video plays, the switch waits for
// the next play (audioNext); otherwise the backend changes now, the old one released first.
Daemon.prototype.setAudioMode = function (pcm) {
    const want = pcm ? 'pcm' : 'mediaplayer';
    if (want === this.audioKind && !this.audioNext) return Promise.resolve();
    if (this.state === 'playing' || this.state === 'paused' || this.state === 'preparing') {
        this.audioNext = want;
        this.log('audio: ' + want + ' at the next play (' + this.state + ')');
        return Promise.resolve();
    }
    this.audioNext = null;
    return this.swapAudio(want);
};
Daemon.prototype.swapAudio = async function (want) {
    if (want === this.audioKind) return;
    await this.audio.release().catch((e) => this.log('audio release: ' + (e && e.message || e)));
    this.audioKind = want;
    this.audio = want === 'pcm' ? new PcmAudio(this.opts, this.mediaAudio, this.audioHandlers) : this.mediaAudio;
    this.audio.preList = () => this.hudList();
    this.log('audio: ' + (want === 'pcm' ? 'PCM (tidal-player over CarLife)' : 'media player'));
};

Daemon.prototype.hello = function (m) {
    if (typeof m.pcm === 'boolean') this.setAudioMode(m.pcm);   // 0.1.198: the app's switch, sent with hello at each connect
    this.hl = typeof m.lang === 'string' && LANG_RE.test(m.lang) ? m.lang : null;
    this.gl = typeof m.region === 'string' && REGION_RE.test(m.region) ? m.region : null;
    const bad = (m.lang !== undefined && !this.hl ? ' (bad lang dropped)' : '') + (m.region !== undefined && !this.gl ? ' (bad region dropped)' : '');
    this.log('hello: app ' + (/^\d+(\.\d+){0,3}$/.test(String(m.app)) ? m.app : 'unknown') + ', lang ' + (this.hl || '-') + ', region ' + (this.gl || '-') + bad);
    const clk = clockBehind((this.opts.now || Date.now)());
    this.clockSaid = clk;
    if (clk) this.log('clock wrong (' + clk + '): certificate dates not checked');
    // WP8: `stream` only where the videos go to RAM (a car without a tmpfs keeps them on flash, as before)
    const caps = CAPS.slice().concat(this.ram ? ['stream'] : []);
    this.emit(Object.assign({ ev: 'hello', service: VERSION, caps: caps }, clk ? { clock: clk } : {}));
    return undefined;
};
Daemon.prototype.health = function () { return require('./health.js').run(this, VERSION, (o) => this.emit(o)); };   // WP4: health.js, never rejects
const COMMENTS_MAX = 40, COMMENT_CHARS = 600, KEEP_MAX = 30, REPLIES_MAX = 20;
// a kept answer cache (comments, summary): at most KEEP_MAX, each for ms
function kept(c, key, ms) { const k = c[key]; return k && Date.now() - k.t < ms ? k : null; }
function keep(c, key, v, ms) {
    Object.keys(c).forEach((x) => { if (Date.now() - c[x].t >= ms) delete c[x]; });
    const ks = Object.keys(c);
    if (ks.length >= KEEP_MAX) delete c[ks[0]];
    c[key] = Object.assign({ t: Date.now() }, v);
}
// `avatar` {u} -> avatar{u, w: 64, h: 64, rgba} (a comment's `p`: thumb.js --avatar, as the fetch uid, kept in
// avatars/, the newest AVATARS_MAX) or nothing (the app keeps the initial). Only YouTube's image hosts (AVATAR_RE):
// another URL is logged and dropped (no error event: the app would show it as a playback error)
const AVATAR_PX = 64, AVATAR_BYTES = AVATAR_PX * AVATAR_PX * 4, AVATARS_MAX = 300;
const SUMMARY_KEEP = 3600000, SUMMARY_FAIL_KEEP = 300000, SUMMARY_MS = 120000, SUMMARY_CHARS = 4000;
// ---- Ask (YouTube's own Gemini: the Ask button of its TV apps), on the signed-in account. `ask` {id} ->
// ask{id, title, note, foot: [text, 'Gemini'], chips: [text]} (YouTube's own words, in hello's language) or ask{id,
// error: signin|noask|offline}; `ask_chip` {id, i} -> ask_answer{id, q, blocks, chips} or ask_answer{id, q, error}.
// blocks: {text} | {text, ts, ms} (a moment of the video) | {videos: [tiles]}. The chips' continuations stay here
// (askNow {id, conts}); each answer's follow-up chips replace them. Logs counts only: no question, no answer
const ASK_CHIPS = 8, ASK_BLOCKS = 40, ASK_CHARS = 1200;
// The app's "Use the MGU Store's proxy" setting: store (the default) or off (direct, the Store's proxy left to the
// Store). Only on or off: the address is the Store's alone. Kept in state/proxy.json, told back as {ev:'proxy', mode}
Daemon.prototype.proxy = function (mode) {
    if (mode !== 'store' && mode !== 'off') return this.emit({ ev: 'error', cmd: 'proxy', msg: 'bad proxy mode' });
    if (mode !== this.proxyMode()) {
        this.proxyModeOn = mode;
        try { if (!fs.existsSync(this.opts.stateDir)) { mkdirp(path.dirname(this.opts.stateDir)); fs.mkdirSync(this.opts.stateDir, 0o700); } writeIfChanged(path.join(this.opts.stateDir, 'proxy.json'), JSON.stringify({ mode: mode }) + '\n', 0o644); } catch (e) {
            this.log('proxy: ' + e.message);
            if (mode === 'store') try { fs.unlinkSync(path.join(this.opts.stateDir, 'proxy.json')); } catch (e2) { /* none: store */ }   // never an old off after a restart
        }
    }
    this.proxySetting();   // logs a change, drops the spare, knows whether the Store has a proxy
    return this.emit({ ev: 'proxy', mode: this.proxyMode(), store: this.proxyStore });
};
Daemon.prototype.proxyMode = function () {
    if (this.proxyModeOn === undefined) { const s = readJson(path.join(this.opts.stateDir, 'proxy.json')); this.proxyModeOn = s && s.mode === 'off' ? 'off' : 'store'; }
    return this.proxyModeOn;
};
Daemon.prototype.setState = function (s) {
    if (s !== 'paused' && this.micHeld) { clearTimeout(this.micHeld.timer); this.micHeld = null; }   // played, stopped, failed: no longer the hold's pause
    this.state = s;
    if (s === 'playing') this.startWatchdog(); else this.stopWatchdog();   // 0.1.199
    this.sendState();
};
// 0.1.34: anidec's own version (its --version: the build's git commit hash), asked once; null when the binary is older
// (no --version) or missing. Shown in the car's settings with this service's VERSION.
Daemon.prototype.anidecVersion = function () {
    if (this._anidecVer === undefined) {
        try { this._anidecVer = cp.execFileSync(this.opts.anidec, ['--version'], { timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null; }
        catch (e) { this._anidecVer = null; }
    }
    return this._anidecVer;
};
Daemon.prototype.sendState = function (pct) {
    this.buffering = this.isBuffering();
    // 0.1.63: the picture waits for the next chunk: the app shows the same loading ring as the first preparing, with the
    // next chunk's progress (the daemon's own state stays playing)
    // 0.1.67: any wait for the picture or sound while playing (a skip, a chunk, the head) shows the same ring with the percent
    if (!this.buffering) { this.bufFrom = null; this.bufPct = 0; } else if (this.bufFrom === null || this.bufFrom === undefined) this.bufFrom = this.elapsed;
    const waitNext = this.state === 'playing' && this.buffering;
    const st = waitNext ? 'preparing' : this.state;
    const o = { ev: 'state', state: st, pct: pct === undefined ? (waitNext ? this.bufPct || 0 : (this.state === 'preparing' ? this.pct || 0 : null)) : pct,
        id: this.cur ? this.cur.id : null, title: this.cur ? this.cur.title : null, buffering: this.buffering,
        daemon: VERSION, anidec: this.anidecVersion() };
    if (this.ram && this.cur) o.stored = this.cur.stored || 'flash';   // WP8 (cap `stream`): where the playing video is held
    this.emit(o);
};
// playing ahead of the video fetched so far, while the fetcher still writes it
Daemon.prototype.isBuffering = function () {
    const short = !!this.fetcher || !!(this.cur && this.cur.stream);   // (WP8: fetched again soon: not playing on)
    // 0.1.33: the video's seek waits for its chunk (videoSeekPending): loading too, as the sound's wait is
    const seekWait = this.videoSeekPending !== null && this.videoSeekPending !== undefined;
    // 0.1.36: a position inside a chunk already cut (done) is played, not loading: fetchedMs is where the fetch is now, which a
    // seek back (inside what was fetched before a forward seek) does not match
    const cut = !!this.chunkMode() && this.chunkCovers(this.elapsed + 1000);
    // 0.1.79: in chunk mode wait only while the chunk that holds the position is not done (transcode and index not
    // finished). A done chunk whose recorded end is behind the position (a gap) must not wait forever (0.1.78 did)
    const ms = Math.max(0, this.elapsed + 1000);
    const list = (this.cur && this.cur.chunks) || [];
    const kk = chunkMode => (chunkMode && list.length ? chunkAt(list, ms) : null);
    const cm = this.chunkMode();
    const kc = kk(cm);
    const late = cm ? !!kc && !list[kc.i].done : this.elapsed + 1000 > this.fetchedMs;
    return this.state === 'playing' && (this.seekWait || this.nextWait || seekWait || (short && !cut && late));
};
Daemon.prototype.checkBuffering = function () {
    if (this.isBuffering() !== this.buffering) this.sendState();
    if (this.videoBehind && this.child && this.state === 'playing' && !this.paused && !this.seekWait && !this.replayingNow()) { // anidecSeek
        const at = Math.round(this.elapsed + (Date.now() - this.lastTickAt));
        if (at + 1000 < this.fetchedMs) {
            this.log('video: ' + this.fetchedMs + ' fetched, past the seek: anidec again at ' + at);
            this.killYtdec();
            this.spawnAnidec(at);
        }
    }
};

Daemon.prototype.prune = function () {
    const protect = [];
    if (this.cur) protect.push(this.cur.id);
    if (this.preparing) protect.push(this.preparing);
    const saved = savedIds(this.opts.cacheDir);
    if (!saved) { this.log('lru: the downloads cannot be read, nothing removed'); return []; }
    this.pruneRam(protect);
    return pruneCache(this.opts.cacheDir, this.opts.keep, protect, this.log, (p) => this.rmTree(p), saved);
};
// ---- downloads (0.5.0): `download` {id, meta: {title, channel, duration_s}, quality} queues id (a saved/<id> marker),
// `remove` {id} forgets it and deletes its files, `library` -> library{items: [{id, title, channel, duration_s, ready, pct?,
// error?: 'download failed' | 'not enough space', auto?}]}, newest first, also sent on every change. One at a time, as the
// fetch uid into the video's folder as a play fetches it, only with minFreeMb free, never while a play starts, plays or is
// paused: playing always wins (play() stops it; it starts again from scratch later). A cut one (a reboot, a failure) is
// never counted: ready needs every file and no .part (anifetch.py renames each file once complete). A downloaded video
// plays from its files (play() fetches nothing for a playable folder), so with no network too.
// nothing kept in RAM past its play
Daemon.prototype.pruneRam = function (protect) { if (this.ram) pruneCache(this.ram, 0, protect, this.log, (p) => this.rmTree(p)); };
// ---- clear the cache (the app's button "Delete all downloaded videos"): every video's folder that is not saved as a
// download, and not playing, preparing or downloading now, goes (the LRU cleanup with nothing kept). Answers cache_cleared.
Daemon.prototype.clearCache = function () {
    const protect = [];
    if (this.cur) protect.push(this.cur.id);
    if (this.preparing) protect.push(this.preparing);
    const saved = savedIds(this.opts.cacheDir);
    if (!saved) { this.log('clear cache: the downloads cannot be read, nothing removed'); return this.emit({ ev: 'cache_cleared', ok: false, n: 0 }); }
    this.pruneRam(protect);
    const removed = pruneCache(this.opts.cacheDir, 0, protect, this.log, (p) => this.rmTree(p), saved);
    this.log('clear cache: ' + removed.length + ' video(s) removed');
    return this.emit({ ev: 'cache_cleared', ok: true, n: removed.length });
};
// ---- send_logs {app}: the ring and anidec.log's tail, redacted (redactLog), to the log relay as the fetch uid
// -> logs_sent{id} (the code the user quotes) or logs_error{msg: closed|busy|offline|failed}. One at a time.
Daemon.prototype.see = function (kind, id) {
    if (!/^[\w-]{2,64}$/.test(id) || this.seen[id]) return;
    this.seen[id] = kind;
    const all = Object.keys(this.seen);
    if (all.length > 2000) delete this.seen[all[0]];
};
// what a report must not carry: the account (the file, and a sign-in under way), titles and ids the daemon knows
Daemon.prototype.known = function () {
    const secrets = [], titles = [], ids = Object.assign({}, this.seen);
    const walk = (o) => {
        if (typeof o === 'string' || typeof o === 'number') secrets.push(String(o));
        else if (o && typeof o === 'object') Object.keys(o).forEach((key) => { if (key !== 'timer') walk(o[key]); });
    };
    walk(readJson(this.opts.accountFile));
    // the Store's proxy: its host, user name and password (raw and as written in a URL) stay out of reports
    const px = proxy.readSetting(this.opts.storeConf);
    const quoted = (x) => encodeURIComponent(x).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());   // Python's quote(safe='')
    if (px && px.proxy) [px.proxy.user, px.proxy.pass].forEach((x) => { if (x) secrets.push(x, encodeURIComponent(x), quoted(x)); });
    const vid = (id) => { if (ID_RE.test(String(id))) ids[id] = 'v'; };
    const meta = (m) => { [m.title, m.channel].forEach((x) => { if (typeof x === 'string' && x !== m.id) titles.push(x); }); };
    if (this.cur) { vid(this.cur.id); meta(this.cur); }
    [this.preparing].forEach(vid);
    listCache(this.opts.cacheDir).forEach((it) => { vid(it.id); meta(it); });
    list(path.join(this.opts.cacheDir, 'thumbs')).forEach((n) => vid(n.split('.')[0]));
    return { secrets: secrets, titles: titles, ids: ids };
};
// health: health.js's lines, last in the log (lastBytes keeps the newest), through the same redaction as the rest
Daemon.prototype.report = function (app, health) {
    const k = this.known(), salt = crypto.randomBytes(16).toString('hex');
    const red = (ls) => redactLog(ls.join('\n'), k, salt, this.opts.cacheDir).split('\n');
    // 0.1.23: anidec.log.1 (the rolled copy, anidec's --log moves the file there past 1 MiB) comes first: right after a roll
    // the current file alone may hold too little of the lead-up to a failure
    const alog = path.join(this.opts.logDir, 'anidec.log');
    const anidec = tailLines(alog + '.1', 300).concat(tailLines(alog, 300)).slice(-300);
    const hl = (health || []).map((h) => 'health ' + h.key + ' ' + (h.ok ? 'ok' : 'FAIL') + ' ' + h.text);
    const log = ['--- anidec.log, last ' + anidec.length + ' lines'].concat(anidec, ['--- rideani-d ' + VERSION + ', last ' + this.ring.length + ' lines'], this.ring,
        this.audio.diag.length ? ['--- someip'].concat(this.audio.diag) : [], hl.length ? ['--- health'].concat(hl) : []);
    return { app: /^[\d.]{1,12}$/.test(String(app)) ? String(app) : 'unknown', service: VERSION,
        os: lastBytes(red(lines(path.join(this.opts.etcDir, 'os-release')).slice(0, 5)), OS_MAX).join('\n'),
        log: lastBytes(red(log), REPORT_MAX).join('\n') };
};
Daemon.prototype.sendLogs = async function (app) {
    // 0.1.39: the same server and token as the library (AniDownloader's POST /v1/report); the env vars override them
    const cfg = (this._lib && this._lib.cfg) || {};
    const reportBase = process.env.MGU_ANI_REPORT_URL || this.opts.reportUrl || cfg.server || '';
    const reportToken = process.env.MGU_ANI_REPORT_TOKEN || cfg.token || '';
    if (!reportBase) { this.log('logs: off (no server set)'); return this.emit({ ev: 'logs_error', msg: 'failed' }); }
    if (this.reporting) return undefined;
    this.reporting = true;
    try {
        // the health page's lines ride in the report (no clipboard in the car): up to healthMs (8 s) before the POST
        const body = this.report(app, await require('./health.js').run(this, VERSION));
        this.log('logs: sending ' + body.log.length + ' characters');
        const r = await this.opts.httpRequest('POST', String(reportBase).replace(/\/+$/, '') + '/v1/report',
            Object.assign({ 'User-Agent': 'rideani-d/' + VERSION }, reportToken ? { 'X-Api-Token': reportToken } : {}), body, this.opts.reportTimeoutMs);
        let id = null;
        try { id = JSON.parse(r.body).id; } catch (e) { /* not JSON */ }
        if (r.status === 200 && /^[A-Za-z0-9]{4,16}$/.test(String(id))) {
            this.log('logs: sent');
            return this.emit({ ev: 'logs_sent', id: String(id) });
        }
        this.log('logs: relay ' + r.status);
        return this.emit({ ev: 'logs_error', msg: r.status === 410 ? 'closed' : r.status === 429 ? 'busy' : 'failed' });
    } catch (e) {
        this.log('logs: ' + e.message);
        // no answer at all (no network, no internet uid, the relay down): offline; else something on our side
        return this.emit({ ev: 'logs_error', msg: e.noUid || /timeout|\bE[A-Z]{3,}\b|socket hang up/.test(e.message) ? 'offline' : 'failed' });
    } finally {
        this.reporting = false;
    }
};

// ---- playback
// restore: {ms, paused, fill, height}, a quality restart of the same video: back to ms (even under 10 s), paused if it was.
// noUpscale: the app (0.6.6+) draws the picture into the rect itself, so anidec may send it at the video's own size
// (--no-upscale); an older app gets the rect-sized frame with its bars as before.
// next: [{id, title, channel}] the app's upcoming videos (the rest of its row, shelf or playlist), for the cluster's and
// head-up display's list (hudList); at most HUD_NEXT, kept over quality restarts.
// Every play keeps its start in this.restart until its first tick puts it there; a pause, resume, seek (or fill) sent
// meanwhile changes it (the last word counts), a stop or another play replaces it.
// 0.1.197: every per-video value the last video left behind, back to its start. play() calls it for a new video, so a
// value of the previous one (a seek still pending, an anidec position, a chunk number, a transcode) is never read here.
// Kept: this.ram, the codec and the daemon's own settings; codecRetry is per video id (its own guard), so it stays.
Daemon.prototype.resetVideoState = function () {
    // 0.1.215: the clock and the stop place are the video's too: a new video must not start at the last one's end
    // (the subtitle and the first chunk read them). They were missing here before.
    this.elapsed = 0;
    this.stoppedAt = null;
    this.heldAt = null;
    this.videoSeekPending = null;   // a seek waiting for its chunk: the fetch's play position (sendFetchPos)
    this.videoBehind = false;       // a seek past the fetched video (anidecSeek)
    this.anidecKnew = Infinity;     // fetchedMs when the running anidec started
    this.videoChunk = null;         // the picture's chunk
    this.audioIdx = null;           // the sound chunk now playing
    this.chunkBase = 0;             // its start on the video's clock
    this.chunkEnd = null;           // its end
    this.playingFile = null;        // its sound file
    this.doneDue = null;            // a chunk_done kept while a switch ran
    this.vidSeek = null;            // a seek the next picture open takes
    this.vidAnchor = null;          // the picture's clock (videoPos)
    this.posSent = 0;               // the last play position sent to the fetcher
    this.bufPct = 0;                // buffering progress shown
    this.bufFrom = null;            // where the buffering began
    this.buffering = false;
    this.nextWait = false;
    this.seekWait = false;
    this.switching = false;
    this.replaying = null;
    this.settle = null;
    this.lastTimeEv = 0;
    if (this.scaling) {   // a 480p transcode of the last video: its answer would be for another video's chunk
        this.scaling.cancelled = true;
        try { this.scaling.proc.kill(); } catch (e) { /* done */ }
        this.scaling = null;
    }
};

Daemon.prototype.play = async function (id, rect, fill, at, quality, skip, restore, noUpscale, next) {
    if (!isLib(id)) return this.emit({ ev: 'error', msg: 'bad id' });   // (YouTube videos are not played: only the library's)
    if (!/^\d{2,4}x\d{2,4}$/.test(String(rect))) rect = '1280x720';
    const own = restore || { ms: 0, paused: false, height: qualityHeight(quality, readJson(this.opts.leaseFile)) };
    this.restart = own;
    await this.stop(null);   // playing always wins
    if (this.audioNext) { const w = this.audioNext; await this.swapAudio(w).then(() => { if (this.audioNext === w) this.audioNext = null; }, (e) => this.log('audio switch: ' + (e && e.message || e))); }   // 0.1.198
    if (this.restart !== own) return undefined;   // stopped, or replaced, while the one before stopped
    if (this.restart !== own) return undefined;
    if (own.fill !== undefined) fill = own.fill;
    const gen = ++this.gen;
    // 0.1.183: a library video lives in its RAM folder only (chunks, meta.json): nothing of it goes to flash
    const libRam = isLib(id) && this.opts.chunkFiles && this.ram ? path.join(this.ram, id) : null;
    const dir = libRam || path.join(this.opts.cacheDir, id);
    try { fs.chmodSync(dir, VIDEO_DIR_MODE); } catch (e) { /* not fetched yet: fetchVideo makes it */ }   // (0700 before 0.3.9)
    const meta0 = readMeta(dir, id);
    // the chapters too: meta.json is the fetch uid's (a symlink or a FIFO there is no meta, never followed or waited on)
    const mb = readFetchFile(path.join(dir, 'meta.json'), (n) => n <= META_MAX);
    let chapters;
    try { chapters = mb ? JSON.parse(mb.toString('utf8')).chapters : undefined; } catch (e) { /* none */ }
    this.cur = { id: id, title: meta0.title, durationMs: meta0.duration_s > 0 ? meta0.duration_s * 1000 : undefined, dir: dir, rect: rect, fill: fill, noUpscale: !!noUpscale, gen: gen, height: qualityHeight(quality, readJson(this.opts.leaseFile)),
        skip: Array.isArray(skip) ? skip.filter((x) => typeof x === 'string') : null, chapters: chapters, next: hudNext(next) };
    // 0.1.216: the new video's clock starts at 0 now, while it waits (libraryReady, fetch): a subtitle asked then read the last video's clock
    this.elapsed = 0; this.stoppedAt = null; this.heldAt = null;
    // a library video starts at 0 (its own resume point is not kept)
    if (!restore && !own.sought) own.ms = 0;
    this.posAt = Date.now();
    this.pct = 0;
    this.fetchedMs = Infinity;
    this.underruns = [];   // the recoveries of the last minute (onPlaybackError)
    this.timeSent = false; // a `time` of this play went out (onTime)
    this.lastTimeEv = 0;   // its first `time` goes out even right after the last play's
    this.recovering = false;
    this.seekWait = false;
    this.nextWait = false;
    this.switching = false;
    this.settle = null;
    if (isLib(id)) {   // the item's m3u8 kept (library.js prepare, from the server) before its video is made
        try { await this.libraryReady(id); } catch (e) {
            if (gen !== this.gen) return undefined;
            return this.failPlayback('library: ' + e.message);
        }
        if (gen !== this.gen) return undefined;
    }
    if (isLib(id) && this.opts.chunkFiles) {   // 0.1.50: the chunks are in RAM only: no RAM folder, no playback
        if (!this.ram) return this.failPlayback('library: no RAM folder (' + this.opts.ramDir + ') for the video chunks');
        this.clearChunkRoots();
    }
    if (!isPlayable(dir)) {
        this.setState('preparing');
        this.pruneRam([]);   // the last video's window first: its RAM is this one's
        const waits = this.opts.fetchRetryMs || [];
        let vp9Again = false;
        for (let k = 0; ; k++) {
            try {
                const x = this.extracting;   // its lookup is nearly there: wait for it rather than redo it
                if (x && x.id === id) await withTimeout(x.done, 8000, 'prefetch').catch(() => undefined);
                if (gen !== this.gen) return undefined;
                await this.fetchVideo(id, dir, k ? 'retry' : undefined);
                break;
            } catch (e) {
                if (gen !== this.gen) return undefined;
                if (/^vp9:/.test(e.message) && !vp9Again) { vp9Again = true; k--; continue; } // again at once, as H.264
                // the video itself refused (gone, private, members, age): no retry; else the network, maybe back soon
                if (k >= waits.length || PERMANENT_RE.test(e.message)) {
                    return this.failPlayback('fetch: ' + e.message);
                }
                // the retry extracts again (its stream URLs may be what failed: another uplink), without --info. Root never
                // unlinks info/<id>.json: info/ is the fetch uid's, a symlink there would point the unlink anywhere
                this.log('fetch ' + id + ': ' + e.message + ' - again in ' + waits[k] + ' ms');
                this.emit({ ev: 'retry', id: id, n: k + 1, msg: e.message });
                await sleep(waits[k]);
                if (gen !== this.gen) return undefined;
            }
        }
        if (gen !== this.gen) return undefined;
    }
    try { const now = new Date(); fs.utimesSync(dir, now, now); } catch (e) { /* LRU recency only */ }
    this.prune();
    this.deaths = 0;
    this.paused = false;
    this.elapsed = 0;
    this.resetVideoState();   // 0.1.196/0.1.197: everything the last video left behind (see resetVideoState)
    this.total = 0;
    this.stoppedAt = null;
    this.heldAt = null;
    this.sawPlay = false;
    this.ticking = false;
    this.lastTickAt = Date.now();
    try {
        // never connect before the leftover sweep; a car without the services: the line that says so
        await withTimeout(this.ready, 10000, 'audio service').catch((e) => { throw this.audio.unsupported ? new Error(this.audio.unsupported) : e; });
        if (gen !== this.gen) return undefined;
        if (own.paused) { // paused while it started (a paused quality restart): no sound until resume starts it at ms
            if (this.restart === own) this.restart = null;
            this.paused = true;
            this.stoppedAt = this.elapsed = own.ms;
            this.ticking = true;
            this.spawnAnidec(own.ms);
            this.setState('paused');
            return undefined;
        }
        await this.startAudio(this.audioPathFor(this.resumeMs()), gen);
    } catch (e) {
        if (gen !== this.gen) return this.audio.release();
        return this.failPlayback(e.message);
    }
    if (gen !== this.gen) return this.audio.release(); // stopped while connecting
    this.ticking = true;
    this.spawnAnidec(null);
    if (this.state === 'preparing') { this.pct = 100; this.sendState(); }   // 0.1.175: the start shows 100 % before the picture plays
    this.setState('playing');
    return undefined;
};
// connect + playFile, once more after a wait. A refused route (E_NOT_POSSIBLE: just after a disconnect, seen on
// marilykinson-glitch's car; between two videos, CBF7LX 29/11 and our X5 26/11, the car busy for longer than 1 s) is
// asked again after each of audioBusyWaitsMs (10 s in all). gen: the play or resume it belongs to, gone stale -> the
// error as it is, nothing asked again
Daemon.prototype.startAudio = async function (file, gen) {
    let size = '?';
    try { size = fs.statSync(file).size; } catch (e) { /* missing: playFile says so */ }
    this.log('audio: ' + path.basename(file) + ' (' + size + ' B) to the player');
    // 0.1.210: the PCM backend gets the library's chunk table (lengths), as the MediaPlayer one gets them from the daemon
    if (this.audio) this.audio.chunkTable = this.cur && isLib(this.cur.id) && Array.isArray(this.cur.chunks) ? this.cur.chunks : null;
    for (let n = 0; ; n++) {
        try {
            return await this.audio.play(file);
        } catch (e) {
            if (gen !== this.gen) throw e;
            const wait = /E_NOT_POSSIBLE/.test(e.message) ? this.opts.audioBusyWaitsMs[n] : n === 0 ? this.opts.audioRetryMs : undefined;
            if (wait === undefined) throw e;
            this.log('audio start: ' + e.message + ' - again in ' + wait + ' ms');
            await this.audio.release();   // (connect may have worked before playFile failed)
            await sleep(wait);
            if (gen !== this.gen) throw e;
        }
    }
};
// 0.1.15: a library video plays from its sound chunks (audio/NNNNNN.m4a, each on its own clock from 0, listed by the
// hls job's 'chunk' events as they come). audioPathFor(ms): the chunk that plays at video time ms; it sets chunkBase (the
// chunk's start on the video's clock: the player's own times plus it are the video's), chunkEnd (its end) and playingFile.
// Past the last chunk while the video is still fetching: that chunk's end (nothing else exists yet; see seekAudio).
Daemon.prototype.audioPathFor = function (ms) {
    const c = this.cur;
    if (!c || !isLib(c.id)) return path.join(c.dir, 'audio.m4a');
    const list = c.chunks || [];
    if (!list.length) return path.join(this.chunkDirFor(c), 'audio', 'none.m4a');   // (play waits for the first chunk: never here)
    const k = chunkAt(list, Math.max(0, ms));
    const at = list[k.i];
    this.chunkBase = at.start_ms;
    this.chunkEnd = at.start_ms + at.dur_ms;
    this.chunkRec = at.rec_end || 0;   // 0.1.24: the same chunk's end as anidec counts it (its picture records)
    this.audioIdx = k.i;   // 0.1.26: the sound chunk now playing (its video is the same chunk, or the next one)
    this.playingFile = path.join(this.chunkDirFor(c), 'audio', at.file);
    return this.playingFile;
};
// the video time the file to play next starts from (the stop's, else the clock's)
Daemon.prototype.resumeMs = function () { return this.stoppedAt !== null && this.stoppedAt !== undefined ? this.stoppedAt : this.elapsed; };
// a video time as the player's own (the current chunk's start taken away); the video's as is for the others
// 0.1.184: each sound chunk as it is played: its planned length (the playlist's dur_ms) and its real one (the m4a), and how
// far before its end the switch was asked (the silence at a boundary is at most this plus the player's open time)
Daemon.prototype.soundLog = function (est) {
    try {
        const c = this.cur, f = this.playingFile;
        if (!c || !f || !isLib(c.id)) return;
        const name = path.basename(f), k = (c.chunks || []).find((x) => x.file === name);
        this.log('sound ' + name + ': planned ' + (k ? k.dur_ms : '?') + ' ms, real ' + m4aMs(f) + ' ms, switch wanted at ' +
            Math.round(est) + ' ms, the chunk ends at ' + this.chunkEnd + ' ms');
    } catch (e) { this.log('sound log: ' + (e && e.message || e)); }
};
Daemon.prototype.localMs = function (ms) { return this.cur && isLib(this.cur.id) ? Math.max(0, Math.round(ms - (this.chunkBase || 0))) : ms; };
// whether the sound of the video at ms is there yet (its chunks so far)
// 0.1.32: the chunk that holds ms is finished (its files are there): a planned chunk not cut yet does not count
Daemon.prototype.chunkCovers = function (ms) {
    const list = (this.cur && this.cur.chunks) || [];
    const k = chunkAt(list, Math.max(0, ms));
    return !!k && !!list[k.i].done && ms < list[k.i].start_ms + list[k.i].dur_ms;
};
// 0.1.177: the video's end is the end of its last planned chunk. The plan has every chunk, done or not: a chunk skipped by a
// seek or removed from RAM is not fetched again while playing forward, so "every chunk done" (allSplit) never came true.
Daemon.prototype.libAtEnd = function (ms) {
    const c = this.cur;
    if (!c || !isLib(c.id) || !c.planN) return false;
    const list = c.chunks || [];
    if (!list.length || list.length !== c.planN) return false;
    const last = Math.max.apply(null, list.map(function (x) { return x.start_ms + x.dur_ms; }));
    return ms >= last - 1000;
};
// 0.1.178: the switch to the next sound chunk, libSwitchMs before the chunk's end (see onTime). The timer checks again when it
// fires: the same chunk still plays, not switching, not paused, the next chunk is there; else it is dropped (or re-armed).
Daemon.prototype.armLibSwitch = function () {
    if (this.libSwitchTimer) return;
    const at = this.chunkEnd;
    const now = () => this.elapsed + (this.paused || this.seekWait ? 0 : Date.now() - this.lastTickAt);
    const due = Math.max(0, at - now() - this.opts.libSwitchMs);
    this.libSwitchTimer = setTimeout(() => {
        this.libSwitchTimer = null;
        if (!this.cur || !isLib(this.cur.id) || this.chunkEnd !== at || this.switching || this.paused || this.seekWait || this.nextWait) return;
        if (!this.chunkCovers(at)) return;
        const left = at - now();
        if (left > this.opts.libSwitchMs + 50) { this.armLibSwitch(); return; }
        this.libBoundary().catch((e) => this.log('chunk: ' + e));
    }, due);
};
// the library video ended: the same stop as any other video's end (ended: the app's Finished and Play again)
Daemon.prototype.libEnded = function () {
    if (!this.cur || this.cur.stopped) return undefined;
    this.log('video: the end at ' + this.elapsed + ' ms (the last chunk played)');
    this.stop('ended').catch((e) => this.log('stop: ' + e));
    return undefined;
};
// 0.1.24: the picture (anidec, on its frames) reached the end of the playing sound chunk: the next chunk starts now, the
// sound file changes here. No clock: the chunk's end is anidec's report. Not while paused or waiting (onChunk does that)
// 0.1.25: a report that comes while a switch is under way is kept (boundaryDue) and taken when the switch ends (dueBoundary);
// it used to be dropped there, and then nothing else moved the sound on: the picture went on and the sound stopped
Daemon.prototype.onChunkEnd = function (rec) {
    this.sendFetchPos();   // 0.1.66: a chunk boundary: the fetch's play position moves on
    if (!this.cur || !isLib(this.cur.id)) return undefined;
    if (!this.chunkRec || rec !== this.chunkRec) { this.log('chunk_end ' + rec + ': not the playing chunk (' + this.chunkRec + ')'); return undefined; }
    if (this.switching || this.paused) { this.boundaryDue = rec; this.log('chunk_end ' + rec + ': kept until ' + (this.switching ? 'the switch ends' : 'the resume')); return undefined; }
    if (this.seekWait) { this.log('chunk_end ' + rec + ': waiting for the sound (onChunk moves on)'); return undefined; }
    this.boundaryDue = null;
    this.log('chunk_end ' + rec + ': the next sound chunk');
    return this.libBoundary().catch((e) => this.log('chunk: ' + e));
};
Daemon.prototype.dueBoundary = function () {
    if (this.doneDue !== null && this.doneDue !== undefined) {   // 0.1.26: a chunk_done kept while the switch ran
        const id = this.doneDue;
        this.doneDue = null;
        return this.onChunkDone(id);
    }
    const r = this.boundaryDue;
    if (!r) return undefined;
    this.boundaryDue = null;
    return this.onChunkEnd(r);
};

// 0.1.26: chunk files. The video of a library is one chunk at a time: anidec's `open <id> <video> <index>` switches it
// (chunks.json's entries: video, index, the chunk's n). chunkMode: the option is on and this video's chunks have files.
// 0.1.49: a library video's chunk files (video/, audio/, chunks.json) live in the RAM folder ramDir/<id> (the fetcher writes
// them there, anidec and the player read them there), never on flash. No RAM folder mounted: the cache folder, logged once.
Daemon.prototype.chunkRootFor = function (id, dir) {
    if (!this.ram) {
        if (!this.warnedNoRam) { this.warnedNoRam = true; this.log('chunks on flash: no RAM folder at ' + this.opts.ramDir); }
        return dir;
    }
    return path.join(this.ram, id);
};
// 0.1.50: every library chunk folder in RAM goes when a library video starts (the earlier video's chunks, all of them)
Daemon.prototype.clearChunkRoots = function () {
    if (!this.ram) return;
    let names;
    try { names = fs.readdirSync(this.ram); } catch (e) { return; }
    const gone = [];
    names.forEach((n) => {
        if (!isLib(n)) return;
        try { this.rmTree(path.join(this.ram, n)); gone.push(n); } catch (e) { this.log('chunks: ' + n + ': ' + e.message); }
    });
    if (gone.length) this.log('chunks: cleared ' + gone.join(',') + ' from RAM');
};
Daemon.prototype.chunkDirFor = function (c) { return (c && c.cdir) || (c && c.dir); };
Daemon.prototype.chunkMode = function () {
    const c = this.cur;
    if (!this.opts.chunkFiles || !c || !isLib(c.id)) return false;
    // a finished video (saved, or fetched before): its table is the one on disk (chunks.json, complete)
    if (!(c.chunks || []).length && !c.tableRead) {
        c.tableRead = true;
        const t = readJson(path.join(this.chunkDirFor(c), 'chunks.json'));
        if (t && t.complete === true && Array.isArray(t.chunks)) c.chunks = t.chunks.map((k) => ({ file: k.file, start_ms: k.start_ms, dur_ms: k.dur_ms, rec_end: k.rec_end || 0, video: k.video, index: k.index, n: k.n, done: true }));
    }
    return !!((c.chunks || []).length && c.chunks[0].video);
};
Daemon.prototype.chunkIndexAt = function (ms) {
    const list = (this.cur && this.cur.chunks) || [];
    const k = chunkAt(list, Math.max(0, ms));
    return k && list[k.i].done && ms < list[k.i].start_ms + list[k.i].dur_ms ? k.i : null;
};
// opens chunk i in anidec (once per chunk unless force); false when there is no such chunk yet
Daemon.prototype.openVideo = function (i, force) {
    const list = (this.cur && this.cur.chunks) || [];
    if (i === null || i === undefined || !(i >= 0 && i < list.length) || !list[i].video || !list[i].done) return false;
    if (!force && this.videoChunk === i) return true;
    const k = list[i];
    this.toYtdec('open ' + i + ' ' + path.join(this.chunkDirFor(this.cur), k.video) + ' ' + path.join(this.chunkDirFor(this.cur), k.index));
    this.videoChunk = i;
    // 0.1.180: the picture's own clock: the chunk's start, at the moment it is opened (the picture runs on from there)
    const st = Number(k.start_ms) || 0, sk = this.vidSeek;
    this.vidSeek = null;
    this.vidAnchor = { ms: sk !== null && sk !== undefined && sk >= st && sk < st + (Number(k.dur_ms) || 0) ? sk : st, wall: Date.now(), run: !this.paused };
    this.log('video: chunk ' + i + ' open');
    return true;
};
// 0.1.180: where the picture is now, on the video's clock (from its own open, not from the sound's ticks); null before any open
// 0.1.181: the clock runs or holds (a pause holds it at its place; a resume starts it again from there)
Daemon.prototype.videoPos = function () {
    const a = this.vidAnchor;
    if (!a) return null;
    return a.run ? a.ms + (Date.now() - a.wall) : a.ms;
};
Daemon.prototype.vidPause = function () {
    const a = this.vidAnchor;
    if (!a || !a.run) return;
    a.ms = a.ms + (Date.now() - a.wall); a.wall = Date.now(); a.run = false;
};
Daemon.prototype.vidRun = function () {
    const a = this.vidAnchor;
    if (!a || a.run) return;
    a.wall = Date.now(); a.run = true;
};
// anidec showed the last frame of chunk id: the next sound chunk and the next video chunk start now (libBoundary).
// Kept while a switch runs or the player waits or is paused (dueBoundary, onChunk).
Daemon.prototype.onChunkDone = function (id) {
    if (!this.cur || !this.chunkMode()) return undefined;
    if (id !== this.videoChunk) { this.log('chunk_done ' + id + ': not the playing chunk (' + this.videoChunk + ')'); return undefined; }
    if (this.switching || this.paused || this.seekWait) { this.doneDue = id; this.log('chunk_done ' + id + ': kept (switching ' + !!this.switching + ', paused ' + !!this.paused + ', seekWait ' + !!this.seekWait + ', state ' + this.state + ')'); return undefined; }
    this.doneDue = null;
    // the sound still on this chunk: the sound moves on with the picture. The sound already past it (a seek near its end
    // moved it): the picture catches up to the sound's chunk, the sound stays
    if (id !== this.audioIdx) { this.log('chunk_done ' + id + ': the sound is at chunk ' + this.audioIdx); this.openVideo(this.audioIdx, false); return undefined; }
    this.log('chunk_done ' + id + ': the next chunk');
    return this.libBoundary().catch((e) => this.log('chunk: ' + e));
};
// a sound chunk came: the picture waits for it if it was waiting for the sound at this point
// 0.1.32: the plan (ev plan): every chunk of the video, done false, in order. A chunk is then cut and reported (ev chunk)
// with its real times; a finished chunk keeps its place in the plan. A fetch again keeps the finished ones.
Daemon.prototype.onPlan = function (c, m) {
    const have = {};
    (c.chunks || []).forEach((k) => { if (k.done) have[k.n] = k; });
    // 0.1.89: the index (the plan's chunks) is the one timeline: every chunk's start and length come from it, done or not;
    // only what this side knows about a done chunk (its files, its record count) is kept
    c.chunks = (Array.isArray(m.chunks) ? m.chunks : []).map((k) => {
        const old = have[Number(k.n)];
        return Object.assign({}, old || { rec_end: 0, done: false }, {
            n: Number(k.n), file: String(k.file), video: String(k.video), index: String(k.index),
            start_ms: Number(k.start_ms) || 0, dur_ms: Number(k.dur_ms) || 0 });
    });
    c.planN = c.chunks.length;   // 0.1.45: the whole plan's count (the split check waits for all of it)
    if (m.total_ms > 0) c.durationMs = Number(m.total_ms);   // 0.1.88: the index's total (the sum of its times)
    this.log('plan: ' + c.chunks.length + ' chunks (' + c.chunks.filter((k) => k.done).length + ' done)');
};
Daemon.prototype.onChunk = function (c, m) {
    const k = { file: String(m.file), start_ms: Number(m.start_ms) || 0, dur_ms: Number(m.dur_ms) || 0, rec_end: Number(m.rec_end) || 0, done: true };
    if (m.n !== undefined) k.n = Number(m.n);
    if (m.video) k.video = String(m.video), k.index = String(m.index);   // 0.1.26: its own video and index files
    const list = c.chunks || (c.chunks = []);
    const at = k.n !== undefined ? list.findIndex((x) => x.n === k.n) : -1;
    if (at >= 0) list[at] = Object.assign({}, list[at], k);
    else list.push(k);
    // 0.1.42: every chunk of the video is cut (its sound is split): the sound is the chunks from here on
    if (isLib(c.id) && c.planN && list.length === c.planN && list.every((x) => x.done) && !c.allSplit) {
        c.allSplit = true;
        this.log('chunks: all ' + list.length + ' split, the sound is the chunks');
    }
    // 0.1.143: read the pending seek before the open below clears it (the wait-end check needs it)
    const waitAt = this.videoSeekPending;
    let opened = false;
    if (this.cur === c && waitAt !== null && waitAt !== undefined && this.chunkIndexAt(waitAt) !== null) {
        this.videoSeekPending = null;
        this.openVideo(this.chunkIndexAt(waitAt), false);
        this.toYtdec('seek ' + waitAt);
        this.seekAudio(waitAt).catch((e) => this.log('chunk: ' + e));   // 0.1.80: the chunk's own sound at the seek
        opened = true;
    }
    // 0.1.80: a wait for a chunk ends when that chunk is done (its picture and its sound file): the sound plays from there
    if (this.cur === c && isLib(c.id) && this.seekWait && waitAt !== null && waitAt !== undefined && this.chunkCovers(waitAt)) {
        this.log('chunk ' + (k.n !== undefined ? k.n : '?') + ' done: the wait at ' + waitAt + ' ends, sound plays from there');
        this.seekWait = false; this.stoppedAt = null; this.lastTickAt = Date.now();   // 0.1.145: playing now: no stop left for later seeks to move
        if (!this.paused) this.toYtdec('resume');   // 0.1.148: the wait paused anidec (waitChunk): the picture plays on from here
        this.checkBuffering();
        if (!opened) this.seekAudio(waitAt).catch((e) => this.log('chunk: ' + e));
    }
    if (this.cur === c && isLib(c.id) && k.rec_end) this.toYtdec('chunk ' + k.rec_end);   // anidec reports this boundary
    // 0.1.18: the wait is for the next chunk (at the current chunk's end), not for the current one's time
    if (this.cur === c && (this.seekWait || this.nextWait) && this.chunkCovers(this.chunkEnd)) { this.nextWait = false; this.sendState(); this.libBoundary().catch((e) => this.log('chunk: ' + e)); }
};
// the end of the current chunk: the next one plays from here when it is there, else the picture waits for it
// 0.1.18: no next chunk and all of them are there = the video's end: nothing to switch to (the player runs out).
// 0.1.21: the switch starts at the chunk's end, never before it: a switch that starts inside the old chunk played the
// old chunk again from there (the restart storm the simulation test showed). The picture moves on with it, by at most
// opts.libSwitchMs.
Daemon.prototype.libBoundary = async function () {
    if (!this.cur) return undefined;
    if (!this.chunkCovers(this.chunkEnd)) {
        if (this.libAtEnd(this.chunkEnd) || (this.cur && this.cur.allSplit)) return this.libEnded();   // 0.1.177: the last chunk's end is the video's end
        // 0.1.47: the next chunk (its picture and sound together) is awaited without pausing the sound path's own pause;
        // onChunk resumes the boundary when it is cut. The fetch is not asked to seek here.
        this.nextWait = true; this.bufPct = 0; this.log('chunk: waiting for the next chunk at ' + this.chunkEnd); this.sendFetchPos(); this.checkBuffering();
        return undefined;
    }
    // 0.1.21: the next chunk starts at this chunk's end, on the video's clock; the switch is started libSwitchMs
    // early, which is about the player's own start delay (playFile), so the new file's 0 is the end when it plays
    this.libNext = this.chunkEnd;
    this.doneDue = null;
    if (this.chunkMode()) this.openVideo(this.audioIdx + 1, false);   // 0.1.26: the next picture chunk, as its sound starts
    return this.switchToChunk();
};
// a seek in a library video: the chunk for ms plays when it is another one, then the player is set inside it
Daemon.prototype.seekAudio = async function (ms) {
    if (!this.cur || !isLib(this.cur.id)) return this.audio.seek(ms);
    if (!this.chunkCovers(ms)) {   // 0.1.80: not fetched that far yet: fetch from there and wait for that chunk (done = picture and sound)
        this.log('seek ' + ms + ': chunk not done yet, waiting for it (state ' + this.state + ', paused ' + !!this.paused + ', switching ' + !!this.switching + ', seekWait ' + !!this.seekWait + ')');
        this.fetchSeek(ms);
        return this.waitChunk(ms);
    }
    const prev = this.playingFile;
    this.audioPathFor(ms, false);
    // 0.1.21: a seek within libSwitchMs of this chunk's end (the start delay included) goes straight to the next chunk:
    // the player would run out before a tick starts the switch (the simulation: dry stops at 1 ms before a boundary)
    // 0.1.144: only a seek inside the chunk that is playing (its end is this chunk's); a seek into another chunk goes there
    if (this.chunkEnd !== null && this.chunkEnd !== undefined && ms >= this.chunkBase && ms < this.chunkEnd && ms + this.opts.libSwitchMs >= this.chunkEnd && this.chunkCovers(this.chunkEnd)) {
        this.libNext = this.chunkEnd;
        return this.switchToChunk();
    }
    if (this.playingFile === prev) return this.audio.seek(this.localMs(ms));
    // 0.1.21: the new file's first ticks (its 0, before our seek lands) must not move the clock: switching holds them
    this.switching = true;
    try {
        // the picture is at ms from now on; the new file starts a little later (playFile), so the player is set at
        // where the picture is by then, not at ms (the car: sound a start-delay behind a seek's picture)
        const t0 = Date.now();
        // 0.1.222: a user's seek into another chunk: replay() must not join the running stream (it plays the old chunk on)
        await this.audio.replay(this.playingFile, { userSeek: true });
        const at = Math.min(ms + (Date.now() - t0), this.chunkEnd - 1);
        await this.audio.seek(this.localMs(at));
        this.elapsed = at; this.lastTickAt = Date.now();   // the ticks held while switching would have said this
        return undefined;
    } finally { this.switching = false; }
};
// playFile(audio.m4a) on the live connection, then setTime at the extrapolated clock (anidec keeps its own meanwhile).
// Waiting (waitChunk stopped the player): audio.m4a on a new connection instead, as resume() does - the stopped player
// ignores playFile on its own (car, 2026-11-20: replay OK, then no tick, the clock frozen at a quality restart's place).
Daemon.prototype.switchToChunk = async function () {
    const gen = this.gen;
    this.switching = true;
    this.sawPlay = false;
    this.log('audio: chunk switch at ' + this.elapsed);
    // no times for a while = the car's player holds our sound (a call, a nav prompt): the file waits there and our
    // setTime is kept for when the sound comes back, so the place is where the times stopped (sampled before the
    // playFile, whose own reply can be slow while the times are dropped as the restart's)
    const held = Date.now() - this.lastTickAt > this.opts.tickGapMaxMs;
    const next = this.libNext;   // 0.1.21: a library boundary's switch: the next chunk's start, not the early clock
    this.libNext = null;
    let target = null;
    // 0.1.179: a sound switch that fails is tried again (3 times, 300 ms apart). A failure that stays is not the picture's:
    // the picture goes on (its clock extrapolates on), and the next boundary tries the sound again.
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const est = held ? this.elapsed : this.elapsed + (Date.now() - this.lastTickAt);
            await this.audio.replay(this.audioPathFor(next !== null && next !== undefined ? Math.max(est, next) : est, false));
            this.soundLog(est);
            if (gen !== this.gen) return undefined;
            // 0.1.180: the video is the reference: the sound goes to where the picture is now (its own clock), not to the sound's ticks
            const vp = this.videoPos();
            target = vp !== null ? vp : (held ? this.elapsed : this.elapsed + (Date.now() - this.lastTickAt));
            if (next !== null && next !== undefined && target < next) target = next;
            if (this.total) target = Math.min(target, Math.max(0, this.total - 1000));
            await this.audio.seek(this.localMs(target));
            break;
        } catch (e) {
            if (gen !== this.gen) return undefined;
            target = null;
            this.log('audio switch ' + attempt + ' failed: ' + e.message + (attempt < 3 ? ', again' : ''));
            if (attempt < 3) await new Promise((r) => setTimeout(r, 300));
        }
    }
    if (gen !== this.gen) return undefined;
    if (target === null) {
        this.switching = false;
        this.log('audio switch: given up at ' + (next !== null && next !== undefined ? next : this.elapsed) + ' ms, the picture goes on; the next boundary tries again');
        return undefined;
    }
    this.switching = false;
    this.elapsed = target;
    this.lastTickAt = Date.now();
    this.settle = { ms: target, until: Date.now() + 3000 };
    if (this.paused) await this.hold(target); // paused during the switch: the playFile started it
    this.checkBuffering();
    return this.dueBoundary();
};
// a seek to a chunk not fetched yet: the player and anidec stop at ms, buffering until that chunk is done (onChunk)
Daemon.prototype.waitChunk = function (ms) {
    this.log('seek ' + ms + ': waiting for its chunk');
    this.seekWait = true;
    this.elapsed = ms;
    this.firstTime(ms);
    this.toYtdec('pause');
    this.checkBuffering();
    this.sawPlay = false;             // (STOP: PAUSE leaves the player playing; switchToChunk plays the chunk anyway)
    // 0.1.24: the wait is for the next chunk's event (onChunk) or the fetch's end (end()): no clock. The buffering state
    // (loading, not a pause) shows meanwhile
    return this.audio.button('STOP');
};
// 0.1.24: the video ended while a seek waited for its chunk, which never came: the play fails
Daemon.prototype.seekNoChunk = function () {
    this.log('seek: the video ended before its chunk came: the play fails');
    return this.failPlayback('audio: no sound (the video ended)').catch((e) => this.log(e));
};
// anifetch.py into a fresh dir; resolves once playable (startVideoMs of video, or all of it), rejects if it ends before.
// It keeps writing the video (and the rest of the audio) after that, while we play.
// how: 'retry' (play's next try: a new extraction, no --info) or 'again' (resumeFetch: playing, into the folder as it is)
// WP8: --stream from where the play starts (its resume point): only the video's window, in ram/<id> or on flash in
// <dir>/win (its 'stream' event says which), the audio in dir as before; a video that cannot stream so goes whole into
// dir (its 'spill' event), and so does a download's video (saved/<id>: the play's fetch makes the download). at:
// {ms, videoOnly} for a restream (the video again from ms). 'again' keeps the play's way (streaming or whole).
// library items: the folder of a library item's saved files (library.js prepare)
Daemon.prototype.libFile = function (n, name) { return path.join(this.opts.stateDir, 'library', String(n), name); };
// 0.1.164: the playlist and meta of a library item live in the RAM folder (root level, like subtitle-<n>.srt), never on flash
Daemon.prototype.libRam = function (n, base, ext) { return path.join(this.ram, base + '-' + String(n) + ext); };
// the playlist is kept from the server on first play; later plays use the kept copy
// 0.1.12: the sound chunks of a library video (audio/index.json: [{file, start_ms, dur_ms}] on the video's clock): the
// chunk that plays at ms, and the position inside it. Past the last chunk's end it is still the last one (offsetMs past
// its dur_ms: the caller sees the end). null when there are no chunks.
function chunkAt(chunks, ms) {
    if (!Array.isArray(chunks) || !chunks.length) return null;
    let i = 0;
    for (let k = 0; k < chunks.length; k++) if (ms >= chunks[k].start_ms) i = k;
    const c = chunks[i];
    return { i: i, file: c.file, offsetMs: Math.max(0, ms - c.start_ms), endMs: c.start_ms + c.dur_ms };
}
// 0.1.151: SRT text -> cues [startMs, endMs, text] for the app's overlay (the text one line of 200 at most, \n kept)
function parseSrt(text) {
    const cues = [];
    const blocks = String(text).replace(/\r/g, '').split(/\n\s*\n/);
    const toMs = (h, mi, s, f) => ((Number(h) * 60 + Number(mi)) * 60 + Number(s)) * 1000 + Number(f);
    for (const b of blocks) {
        const lines = b.split('\n').filter((l) => l.trim().length > 0);
        const ti = lines.findIndex((l) => l.indexOf('-->') >= 0);
        if (ti < 0) continue;
        const m = lines[ti].match(/(\d+):(\d+):(\d+),(\d+)\s*-->\s*(\d+):(\d+):(\d+),(\d+)/);
        if (!m) continue;
        const body = lines.slice(ti + 1).join('\n').trim().slice(0, 200);
        if (!body) continue;
        cues.push([toMs(m[1], m[2], m[3], m[4]), toMs(m[5], m[6], m[7], m[8]), body]);
    }
    return cues.slice(0, 5000);
}
// 0.1.151: the app asks for a library item's subtitles when it plays. Fetched from the server when not kept; with
// none, cues is []. Never fails: the app just shows no subtitles.
Daemon.prototype.subtitleCmd = async function (id) {
    let n;
    try { n = libNo(id); } catch (e) { return this.emit({ ev: 'subtitle', id: id, cues: [], error: 'bad id' }); }
    // 0.1.163: the subtitle goes to the RAM folder of the video's chunks, as chunks.json does (flash when no RAM folder)
    const sdir = this.ram || null;
    // 0.1.215: a subtitle for another video than the one playing starts its clock at 0 (it read the last video's clock before)
    if (!this.cur || this.cur.id !== id) { this.elapsed = 0; this.stoppedAt = null; }
    // 0.1.165: every step logged, so a report shows where the subtitle stopped
    this.log('subtitle ' + n + ': start, ram ' + (sdir || 'NONE'));
    let got = null, failed = false;
    try { got = await this.lib().subtitle(n, sdir); } catch (e) { failed = true; this.log('subtitle ' + n + ': server error: ' + e.message); }
    if (!failed) this.log('subtitle ' + n + ': server ' + (got === null ? 'has none (404)' : 'sent ' + String(got).length + ' chars'));
    const file = sdir ? path.join(sdir, 'subtitle-' + n + '.srt') : null;
    let text = '';
    if (file) { try { text = fs.readFileSync(file, 'utf8'); } catch (e) { this.log('subtitle ' + n + ': read ' + file + ': ' + e.message); } }
    const cues = text ? parseSrt(text) : [];
    this.log('subtitle ' + n + ': file ' + (file || 'none') + ', ' + text.length + ' chars, cues ' + cues.length +
        (cues.length ? ', first ' + JSON.stringify(cues[0]).slice(0, 120) : ', head ' + JSON.stringify(text.slice(0, 80))));
    // 0.1.165: the RAM folder's entries that matter here, the cues' span and the playback clock, all in one line
    let ramNames = [];
    if (sdir) { try { ramNames = fs.readdirSync(sdir).filter((x) => /^(subtitle|playlist|meta)-/.test(x)); } catch (e) { ramNames = ['read error: ' + e.message]; } }
    const span = cues.length ? 'span ' + cues[0][0] + '..' + cues[cues.length - 1][1] + ' ms' : 'no span';
    this.log('subtitle ' + n + ': ram files ' + (ramNames.join(',') || 'none') + ', ' + span + ', clock ' + (this.elapsed || 0) + ' ms');
    return this.emit({ ev: 'subtitle', id: id, cues: cues });
};
Daemon.prototype.libraryReady = async function (id) {
    const n = libNo(id);
    if (!this.ram) throw new Error('no RAM folder (' + this.opts.ramDir + ') for the playlist');
    const kept = readJson(this.libRam(n, 'meta', '.json'));
    if (kept && kept.mediaType === 'mp4') return undefined;   // 0.2.0: an mp4 item keeps only its meta (the video is read on play)
    if (fs.existsSync(this.libRam(n, 'playlist', '.m3u8')) && kept) {
        // 0.1.7: a playlist kept by 0.1.5 is 0600 (root only): the player's uid could not read it. Made readable here.
        try { fs.chmodSync(this.libRam(n, 'playlist', '.m3u8'), 0o644); fs.chmodSync(this.libRam(n, 'meta', '.json'), 0o644); } catch (e) { /* gone: prepared again below */ }
        if (fs.existsSync(this.libRam(n, 'playlist', '.m3u8'))) return undefined;
    }
    await this.lib().prepare(n, this.ram);
    return undefined;
};
// the job for a library item: hls (anifetch.py) reads the kept playlist into the cache folder
// 0.1.8: the library's API token, for the segment requests (the fetch uid cannot read library.json); env, never argv
Daemon.prototype.libToken = function () { const c = this.lib().cfg; return c && c.token ? String(c.token) : ''; };
// 0.1.9: the library server origin; the token is sent only there
Daemon.prototype.libOrigin = function () { const c = this.lib().cfg; return c && c.server ? String(c.server) : ''; };
// 0.1.57: the fetcher asks for a chunk's 480p transcode; rideani-aniscaler runs here as root (the GPU, like anidec) on the
// chunk's own files in RAM and answers on the fetcher's stdin: "scaled <n> <frames>" or "scale_fail <n> <msg>".
// The paths come from the fetcher: only video/NNNNNN.h264 and .idx in this video's chunk folder are taken.
Daemon.prototype.onScale = function (c, child, m) {
    const n = Number(m.n), root = path.resolve(String(this.chunkDirFor(c) || ''));
    const answer = (line) => { this.log('scale ' + n + ': answer to the fetcher: ' + line); try { child.stdin.write(line + '\n'); } catch (e) { /* the fetcher ended */ } };
    this.log('scale ' + n + ': request from the fetcher');
    // 0.1.64: one transcode per chunk at a time: a repeated request while it runs is only logged (two on the same files failed)
    if (this.scaling && this.scaling.n === n) {
        this.log('scale ' + n + ': still transcoding for ' + Math.round((Date.now() - this.scaling.t0) / 1000) + ' s, not starting another');
        return;
    }
    const good = (p, ext) => typeof p === 'string' && path.dirname(path.dirname(path.resolve(p))) === root &&
        path.basename(path.dirname(path.resolve(p))) === 'video' && /^\d{6}\.(h264|idx)$/.test(path.basename(p)) && path.extname(p) === ext;
    if (!this.scalerBin || !Number.isInteger(n) || !good(m.vpath, '.h264') || !good(m.ipath, '.idx')) { answer('scale_fail ' + n + ' bad request'); return; }
    const vpath = path.resolve(m.vpath), ipath = path.resolve(m.ipath), vo = vpath + '.s', io = ipath + '.s';
    if (path.basename(vpath, '.h264') !== path.basename(ipath, '.idx')) { answer('scale_fail ' + n + ' bad request'); return; }
    let err = '';
    const proc = cp.spawn(this.scalerBin, [vpath, ipath, vo, io, '--h', '480', '--kbps', '800'], { cwd: '/', env: {}, stdio: ['ignore', 'ignore', 'pipe'] });
    const sc = this.scaling = { n: n, proc: proc, cancelled: false, t0: Date.now() };
    // 0.1.64: a transcode that does not end in 150 s is killed: the answer is scale_fail, with the reason in the log
    const killT = setTimeout(() => { if (this.scaling === sc) { this.log('scale ' + n + ': no end in 150 s, killed'); try { proc.kill('SIGKILL'); } catch (e) { /* gone */ } } }, 150000);
    proc.stderr.on('data', (d) => {
        err = (err + d).slice(-300);
        // 0.1.65: every line of the transcode's stderr goes to the log (warnings, errors); its progress lines
        // move the preparing ring (the first chunk: 60..99 %; the next chunk while it is awaited)
        String(d).split('\n').forEach((raw) => {
            const line = raw.trim();
            if (!line) return;
            const g = /^rideani-aniscaler: progress (\d+) (\d+)/.exec(line);
            if (!g) {
                // VERBOSE 0.1.149 (off): this.log('scale ' + n + ': ' + line.slice(0, 200));
                return;
            }
            const frac = Math.min(1, Number(g[1]) / Math.max(1, Number(g[2])));
            const p = Math.round(60 + 39 * frac);
            if (this.isBuffering() && this.cur === c) this.bufPct = p;
            else if (this.state === 'preparing') this.pct = p;
            else return;
            if (p - (sc.lastLog || 0) >= 10) { sc.lastLog = p; this.log('scale ' + n + ': ' + Math.round(frac * 100) + ' %'); }
            this.sendState();
        });
    });
    const drop = () => { for (const f of [vo, io]) { try { fs.unlinkSync(f); } catch (e) { /* none */ } } };
    const fail = (why) => { drop(); answer('scale_fail ' + n + ' ' + String(why).replace(/\s+/g, ' ').slice(0, 300)); };
    proc.on('error', (e) => { if (this.scaling === sc) this.scaling = null; fail(e.message); });
    proc.on('close', (code, signal) => {
        clearTimeout(killT);
        // 0.1.98: a signal (a crash: exit null) is logged by its name; the answer names it with the last stderr lines
        this.log('scale ' + n + ': the transcode ended (exit ' + code + (signal ? ', signal ' + signal : '') + ', ' + Math.round((Date.now() - sc.t0) / 1000) + ' s)');
        if (this.scaling === sc) this.scaling = null;
        if (sc.cancelled) { drop(); return; }
        if (code !== 0) {
            const tail = err.trim().split('\n').slice(-3).join(' | ');
            fail(signal ? 'killed by ' + signal + (tail ? ': ' + tail : '') : (err.trim() || 'exit ' + code));
            return;
        }
        let frames = 0;
        try {
            const fd = fs.openSync(io, 'r'), b = Buffer.alloc(32);
            fs.readSync(fd, b, 0, 32, 0); fs.closeSync(fd);
            if (b.slice(0, 4).toString() !== 'MGYI') throw new Error('no index');
            frames = b.readUInt32LE(16);
            fs.renameSync(vo, vpath); fs.renameSync(io, ipath);
        } catch (e) { fail(e.message); return; }
        // 0.1.77: 100 % is the moment the transcode and its index are done (the chunk can play), not before
        if (this.isBuffering() && this.cur === c) this.bufPct = 100; else if (this.state === 'preparing') this.pct = 100;
        this.sendState();
        answer('scaled ' + n + ' ' + frames);
    });
};
// 0.2.0: the job for a library item by its mediaType: an mp4 item is cut by anifetch's mp4 job (chunk files, the same
// as hls --chunks); anything else is the m3u8 path as before
Daemon.prototype.fetchJob = function (id, dir) {
    const meta = readJson(this.libRam(libNo(id), 'meta', '.json')) || {};
    return meta.mediaType === 'mp4' ? this.mp4Job(id, dir) : this.hlsJob(id, dir);
};
Daemon.prototype.mp4Job = function (id, dir) {
    const meta = readJson(this.libRam(libNo(id), 'meta', '.json')) || {};
    const origin = this.libOrigin().replace(/\/+$/, '');
    return ['mp4', id, dir, '--cache-dir', dir, '--url', origin + '/api/library/items/' + libNo(id) + '/video',
        '--title=' + String(meta.title || ''), '--chunks', '--chunk-dir', this.chunkRootFor(id, dir),
        '--stream', this.opts.streamAheadMs + ',' + this.opts.streamBehindMs];   // as hls: the chunks near the play position
};
Daemon.prototype.hlsJob = function (id, dir) {
    const meta = readJson(this.libRam(libNo(id), 'meta', '.json')) || {};
    // 0.1.15: --stream: fetched as the playback position asks (pos on stdin), in chunks of sound (audio/)
    return ['hls', id, dir, '--cache-dir', dir, '--m3u8', this.libRam(libNo(id), 'playlist', '.m3u8'), '--title=' + String(meta.title || ''),
        '--stream', this.opts.streamAheadMs + ',' + this.opts.streamBehindMs].concat(this.opts.chunkFiles ? ['--chunks', '--chunk-dir', this.chunkRootFor(id, dir)].concat(this.scalerArgs()) : []);
};
// 0.1.49: the 480p helper (rideani-aniscaler, packed beside anidec: component.json files) transcodes each chunk; without it the chunks stay at source size
Daemon.prototype.scalerArgs = function () {
    const sc = path.join(__dirname, 'rideani-aniscaler');
    this.scalerBin = fs.existsSync(sc) ? sc : null;   // 0.1.57: run by the daemon (root), never by the fetcher
    if (this.scalerBin) return ['--scaler', 'daemon'];
    if (!this.warnedNoScaler) { this.warnedNoScaler = true; this.log('chunks: rideani-aniscaler missing (' + sc + '): source size'); }
    return [];
};
Daemon.prototype.fetchVideo = function (id, dir, how, at) {
    return new Promise((resolve, reject) => {
        if (!isLib(id)) return reject(new Error('not a library video'));
        const again = how === 'again', c = this.cur;
        const stream = true;
        const ramVideo = isLib(id) && this.opts.chunkFiles;   // 0.1.183: the library video's folder is RAM (dir), no win/ on flash
        const vram = !isLib(id) && stream && this.ram ? path.join(this.ram, id) : null, win = ramVideo ? dir : path.join(dir, 'win');
        const startMs = at ? at.ms : (!again && this.restart ? Math.floor(this.restart.ms) || 0 : (again ? this.elapsed : 0));
        if (!again) {
            this.rmTree(dir); // a killed fetch's leftovers
            mkdirp(dir);
            fs.chmodSync(dir, VIDEO_DIR_MODE);
            this.chownFetch(dir);
            c.vdir = dir;
        }
        if (isLib(id) && this.opts.chunkFiles) {   // 0.1.49: the chunks' folder (RAM), made like vram below
            const root = this.chunkRootFor(id, dir);
            c.cdir = root;
            if (root !== dir && (!again || !fs.existsSync(root))) {
                this.rmTree(root);
                mkdirp(root);
                fs.chmodSync(root, VIDEO_DIR_MODE);
                this.chownFetch(root);
            }
        }
        if (vram && (!again || !fs.existsSync(vram))) {   // (a restream after a window on flash: RAM may fit now)
            this.rmTree(vram);
            mkdirp(vram);
            fs.chmodSync(vram, VIDEO_DIR_MODE);
            this.chownFetch(vram);
        }
        const child = this.spawnJob(this.fetchJob(id, dir), { MGU_LIB_TOKEN: this.libToken(), MGU_LIB_ORIGIN: this.libOrigin(), MGU_ANI_FETCH_CMD: JSON.stringify(this.opts.fetchCmd) });
        if (child.stdin) child.stdin.on('error', () => { /* it ended: close says */ });
        this.fetcher = child;
        this.sendFetchPos(startMs);   // 0.1.66: where the play is now (the fetch starts at it). 0.1.218: startMs, not this.elapsed (the last video's clock until play resets it)
        this.preparing = id;
        this.fetchedMs = stream ? startMs : 0;
        if (stream) { c.stream = true; c.lowMs = startMs; c.fedMax = startMs; }
        let done = false, started = again, err = null, anidecAgain = again, soundReady = again;   // 0.1.146: the start waits for the first sound chunk
        const pct = (p) => {
            p = Math.min(99, Math.max(this.pct, Math.round(p)));
            if (p !== this.pct && this.state === 'preparing') { this.pct = p; this.sendState(); }
        };
        pct(1);   // 0.1.170: the loading ring shows progress from the start (the index comes first)
        let gateMsg = '';
        const check = () => {
            // 0.1.166: why the start waits, logged each time the answer changes (stream: the position it starts from)
            const gm = 'start gate: sound ' + soundReady + ', fetched ' + this.fetchedMs + ' ms, low ' + (c.lowMs || 0) + ' ms, need ' + ((c.lowMs || 0) + this.opts.startVideoMs) + ' ms, done ' + done + ', stream ' + !!stream + ', at ' + startMs + ' ms';
            if (gm !== gateMsg && !started) { gateMsg = gm; this.log(gm); }
            if (!started && soundReady && (done || this.fetchedMs >= (c.lowMs || 0) + this.opts.startVideoMs)) { started = true; resolve(null); }
        };
        const end = (why) => {
            if (child === this.fetcher) {
                this.fetcher = null;
                this.preparing = null;
                if (done && why === 'exit 0' && this.seekWait) return this.seekNoChunk();   // 0.1.24: the video ended, no sound came
                if (done && why === 'exit 0') this.fetchedMs = Infinity;
                else if (started && c.stream && this.restreamLater(err || why)) { /* the video again from where it plays */ }
                else if (started && this.resumeFetch(id, dir, err || why)) { /* fetched again after a wait */ }
                else if (started && this.seekWait) { // 0.1.24: the fetch ended while the sound is awaited: no retry left
                    this.failPlayback('fetch: ' + (err || why)).catch((e) => this.log(e));
                    return;
                } else if (started) {
                    this.log('fetch ' + id + ': ' + (err || why));
                    this.emit({ ev: 'error', msg: 'video incomplete: ' + (err || why) });
                }
                this.checkBuffering();
            }
            if (!started) { started = true; reject(new Error(err || why)); }
        };
        readline.createInterface({ input: child.stdout }).on('line', (l) => this.guard(() => {
            if (child !== this.fetcher) return;
            let m;
            try { m = JSON.parse(l); } catch (e) { return; }
            if (m.ev === 'stream') {
                // only the two folders it may say (anidec reads it as root)
                c.vdir = vram && m.dir === vram ? vram : win;
                c.stored = c.vdir === vram || ramVideo ? 'ram' : 'flash';
                if (vram && c.vdir !== vram) this.rmTree(vram);
                c.lowMs = Number(m.from_ms) || 0;
                c.behindMs = Number(m.behind_ms) || this.opts.streamBehindMs;
                this.log('fetch ' + id + ': ' + m.codec + ' window in ' + c.stored + ' (' + m.ahead_ms + ' ms ahead, ' + c.behindMs + ' behind' +
                    (m.why ? '; ' + m.why : '') + ') from ' + c.lowMs + ' ms (fragment ' + m.fragment + ' of ' + m.fragments + ')');
            } else if (m.ev === 'spill') {   // the whole video into dir, from 0 whatever the resume point
                c.stream = false;
                c.stored = ramVideo ? 'ram' : 'flash';
                c.vdir = dir;
                c.lowMs = 0;
                this.fetchedMs = 0;
                if (vram) this.rmTree(vram);
                this.log('fetch ' + id + ': the whole video on flash: ' + m.why);
            } else if (m.ev === 'note') {   // 0.1.54: the fetcher's timing (seek, segments, chunk scaling), for the log
                this.log('fetch: ' + String(m.msg).slice(0, 200));
            } else if (m.ev === 'scale') {   // 0.1.57: a chunk's 480p transcode, done here (root, the GPU)
                this.onScale(c, child, m);
            } else if (m.ev === 'scale_cancel') {   // a seek to a chunk not fetched yet: the transcode goes
                if (this.scaling && this.scaling.n === Number(m.n)) { this.scaling.cancelled = true; try { this.scaling.proc.kill(); } catch (e) { /* done */ } }
            } else if (m.ev === 'plan') {   // 0.1.32: every chunk of the library video, planned from the playlist
                this.onPlan(c, m);
            } else if (m.ev === 'evict') {   // 0.1.173: the fetcher removed an old chunk (RAM limit): it is not done any more
                const k = (c.chunks || []).find((x) => x.n === Number(m.n));
                if (k) k.done = false;
                c.allSplit = false;   // a chunk not done is not every chunk split
                this.log('fetch: chunk ' + m.n + ' removed from RAM (limit), to fetch again when needed');
            } else if (m.ev === 'chunk') {   // 0.1.15: a sound chunk of a library video is ready
                this.onChunk(c, m);
                this.log('chunk ' + m.n + ': start ' + m.start_ms + ' ms, dur ' + m.dur_ms + ' ms, sound chunks done ' + ((c.chunks || []).filter((x) => x.done).length) + '/' + ((c.chunks || []).length));   // 0.1.166
                // 0.1.167: the first sound chunk that comes is the start. The stream fetches at the play position (pos), so a
                // resume's first chunk is not chunk 0 (0.1.166 waited for chunk 0 there and stuck at 99 %). Playing from 0 is the same.
                soundReady = true; check();
            } else if (m.ev === 'trim') {
                c.trimMs = Number(m.ms) || 0;
            } else if (m.ev === 'net') {
                this.log('fetch ' + id + ': ' + (m.ok ? 'the link is back after ' + m.tries + ' tries' : 'no link (' + m.msg + '), trying again'));
            } else if (m.ev === 'meta') {
                if (m.title) this.cur.title = String(m.title);
                if (m.duration_s > 0) this.cur.durationMs = m.duration_s * 1000;
                if (Array.isArray(m.chapters)) this.cur.chapters = m.chapters;
            } else if (m.ev === 'seg') {   // 0.1.62: segments received (0..60 %, the transcode is the rest); 0.1.63: while the next chunk is awaited, its progress
                if (this.isBuffering() && this.cur === c) {
                    const span = Number(m.to) - Number(m.frm);   // 0.1.70: from the chunk's own start (a seek past the fetched part gave 0 %)
                    const frac = span > 0 ? (Number(m.at) - Number(m.frm)) / span : 0;   // 0.1.72: the fetcher's position; fetchedMs was the old fetch's (stale after a seek: 59 % at once)
                    this.bufPct = Math.max(0, Math.min(59, Math.round(60 * Math.max(0, Math.min(1, frac)))));
                    this.sendState();
                } else pct(60 * Number(m.got) / Math.max(1, Number(m.need)));
            }
            else if (m.ev === 'progress') {   // 0.1.170: the index (1..8 %) and the first chunk's fetch (10..60 %); 0.1.172: while the next chunk is awaited, the buffering ring
                const p = Math.max(0, Math.min(99, Math.round(Number(m.pct) || 0)));   // 0.1.175: the chunk's fetch runs to 99 %
                if (this.isBuffering() && this.cur === c) { if (p > this.bufPct) { this.bufPct = p; this.sendState(); } }
                else pct(p);
            }
            else if (m.ev === 'audio') pct(0.7 * (Number(m.pct) || 0));
            else if (m.ev === 'video') {
                this.fetchedMs = Number(m.ms) || 0;
                // 0.1.40: the fetch's progress every 5 s of video in the log (where it is, for a stall report)
                if (Math.floor(this.fetchedMs / 5000) !== this.fetchLogMark) { this.fetchLogMark = Math.floor(this.fetchedMs / 5000); this.log('fetch: video fetched to ' + this.fetchedMs + ' ms'); }
                if (anidecAgain && this.child && this.ticking) { // the index begun again: a anidec reading it from the start, at the clock
                    anidecAgain = false;
                    this.killYtdec();
                    this.spawnAnidec(this.paused || this.seekWait ? this.elapsed : this.elapsed + (Date.now() - this.lastTickAt));
                }
                pct(70 + 29 * Math.min(1, this.fetchedMs / this.opts.startVideoMs));
            } else if (m.ev === 'done') { done = true; this.log('fetch: done'); }
            else if (m.ev === 'error') {
                err = String(m.msg);
                // "vp9: ..." = a VP9 stream it could not read: H.264 from now on (play fetches again at once)
                if (/^vp9:/.test(err) && !this.avc1Only) { this.setAvc1(); this.log('fetch: ' + err + ' - H.264 only from now on'); }
            }
            check();
            this.checkBuffering();
        }));
        readline.createInterface({ input: child.stderr }).on('line', (l) => {
            // VERBOSE 0.1.149 (off): this.log('anifetch: ' + l);
        });
        child.on('error', (e) => end(e.message));
        child.on('close', (code, sig) => end(sig ? 'killed ' + sig : 'exit ' + code)); // close: after its last line
    });
};
// The fetcher ended early while playing (the network, mostly): fetched again into the same folder after a wait, twice a
// video at most, then as before. The sound plays on meanwhile (the player holds audio.m4a; the new one replaces it whole,
// anidec again once the new index starts. False: not this time.
// shortcut: it fetches from 0 again (anifetch.py has no start position), audio included; WP8's streaming fetcher brings `pos`
Daemon.prototype.resumeFetch = function (id, dir, why) {
    if (isLib(id)) return false;   // 0.1.15: a library video is not fetched again (no start position in the hls job)
    const c = this.cur, n = (c && c.fetchAgain) || 0;
    if (!c || n >= 2 || PERMANENT_RE.test(why) || /storage nearly out/.test(why)) return false;
    c.fetchAgain = n + 1;
    const gen = this.gen, wait = (this.opts.fetchRetryMs || [])[n] || 0;
    this.log('fetch ' + id + ': ' + why + ' - fetched again in ' + wait + ' ms (' + c.fetchAgain + ' of 2)');
    sleep(wait).then(() => (gen === this.gen ? this.fetchVideo(id, dir, 'again') : undefined)).catch((e) => { // (could not spawn): as before
        if (gen !== this.gen) return undefined;
        return this.failPlayback('fetch: ' + e.message);
    }).catch((e) => this.log(e));
    return true;
};
// ---- WP8: the video again from a point (a seek, a dropped link, a fetcher that ended early), into the same folder. The sound
// plays on from audio.m4a (whole, in the folder); the new fetch writes a fresh video.h264 and index.bin from the fragment
// holding ms (its 'video' events restart anidec at the clock, as resumeFetch's do). Only once the audio is whole: before
// that the fetch that writes it must go on.
// outsideRam: ms is before what the window surely still holds, or past what is fetched by more than streamJumpMs.
// anifetch.py punches only below fedMax - behind (what it was told, its window's behind), so that bound (plus 2 s)
// holds whether or not its 'trim' came yet; the stream's own start needs no margin.
Daemon.prototype.outsideRam = function (ms) {
    const c = this.cur;
    if (!c || !c.stream) return false;
    if (this.chunkMode()) return false;   // 0.1.47: a chunk video is fetched by the seek line (fetchSeek), never restreamed
    const low = Math.max(c.lowMs || 0, (c.fedMax || 0) - (c.behindMs || this.opts.streamBehindMs) + 2000);
    return ms < low || (this.fetchedMs !== Infinity && ms > this.fetchedMs + this.opts.streamJumpMs);
};
Daemon.prototype.restream = function (ms, why) {
    const c = this.cur;
    if (!c || !c.stream) return false;
    c.restreamAt = Date.now();
    const n = c.restreams = (c.restreams || 0) + 1;   // a newer restream before the old fetcher is gone: only it goes on
    this.log('restream ' + c.id + ' at ' + ms + ' (' + why + '; window from ' + (c.lowMs || 0) + ', fetched to ' + this.fetchedMs + ')');
    const gen = this.gen;
    this.stopFetch().then(() => {
        if (gen !== this.gen || this.cur !== c || c.restreams !== n) return undefined;
        ['video.h264', 'video.h264.part', 'index.bin'].forEach((f) => { try { fs.unlinkSync(path.join(c.vdir, f)); } catch (e) { /* none */ } });
        this.fetchedMs = ms;
        this.checkBuffering();
        return this.fetchVideo(c.id, c.dir, 'again', { ms: ms, videoOnly: true });
    }).catch((e) => {
        if (gen !== this.gen) return;
        this.log('restream ' + c.id + ': ' + e.message);
        this.emit({ ev: 'error', msg: 'video incomplete: ' + e.message });
    });
    return true;
};
// the link was gone a while (a tunnel): playback is past what is fetched by more than streamJumpMs: the video from there,
// not the gap; at most every restreamMs
// Also back: a seek before where the stream starts (a resume, then a seek to 0) made while the head played, or while
// waiting for its chunk, cannot restream then (the fetcher still writes the chunks): the first tick on the chunk does.
Daemon.prototype.catchUp = function (elapsed) {
    if (this.cur && isLib(this.cur.id)) return undefined;   // 0.1.15: see resumeFetch
    const c = this.cur;
    if (!c || !c.stream || Date.now() - (c.restreamAt || 0) < this.opts.restreamMs) return;
    if (elapsed + 2000 < (c.lowMs || 0)) return void this.restream(elapsed, 'before the stream');
    if (this.fetchedMs === Infinity || elapsed <= this.fetchedMs + this.opts.streamJumpMs) return;
    this.restream(elapsed, 'behind the clock');
};
// the streaming fetcher ended early while playing: the video again from where it plays, after a wait, 5 times a video at
// most (each fetch already tries the link again for as long as it runs: this is for what it could not get past)
Daemon.prototype.restreamLater = function (why) {
    if (this.cur && isLib(this.cur.id)) return false;   // 0.1.15: see resumeFetch
    const c = this.cur;
    if (!c || PERMANENT_RE.test(why) || (c.restreamDied || 0) >= 5) return false;
    c.restreamDied = (c.restreamDied || 0) + 1;
    const gen = this.gen, wait = (this.opts.fetchRetryMs || [])[Math.min(c.restreamDied - 1, 1)] || 0;
    this.log('fetch ' + c.id + ': ' + why + ' - the video again in ' + wait + ' ms (' + c.restreamDied + ' of 5)');
    sleep(wait).then(() => {
        if (gen !== this.gen || this.cur !== c || this.fetcher) return;
        this.restream(this.paused || this.seekWait ? this.elapsed : this.elapsed + (Date.now() - this.lastTickAt), 'the fetch ended: ' + why);
    }).catch((e) => this.log(e));
    return true;
};
// SIGTERM (it leaves .part files), SIGKILL after 3 s; resolves when it is gone. Called again meanwhile: the same wait
// (a fetcher still exiting may still write the folder)
Daemon.prototype.stopFetch = function () {
    const c = this.fetcher;
    if (!c) return this.fetchGone || Promise.resolve();
    this.fetcher = null;
    this.preparing = null;
    const p = this.fetchGone = new Promise((resolve) => {
        const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch (e) { /* gone */ } }, 3000);
        c.on('exit', () => { clearTimeout(t); resolve(); });
        if (c.exitCode !== null || c.signalCode !== null) { clearTimeout(t); resolve(); }
        try { c.kill('SIGTERM'); } catch (e) { /* gone */ }
    });
    p.then(() => { if (this.fetchGone === p) this.fetchGone = null; });
    return p;
};
Daemon.prototype.failPlayback = async function (msg) {
    this.log('error: ' + msg);
    const g = ++this.gen;   // what a resume, recovery or start under way checks: none may open the audio again
    this.restart = null;
    this.ticking = false;
    this.killYtdec();
    await Promise.all([this.audio.release(), this.stopFetch()]);
    if (g !== this.gen) return;   // a new video (or a stop) came in meanwhile: the error was the old one's
    this.setState('error');
    // offline: no uplink lease, or the network's own words (the app then points to the downloads)
    const offline = !fs.existsSync(this.opts.leaseFile) || NET_RE.test(msg);
    this.emit(Object.assign({ ev: 'error', msg: msg }, offline ? { offline: true } : {}));
    
};
// reason: 'idle' | 'ended' | null (internal, before a new play: no state event)
Daemon.prototype.stop = async function (reason) {
    const was = this.cur;   // 0.1.11: the item that was playing, for its library files below
    if (reason) {   // a stop cancels a start under way (a quality restart's too), and none starts while it tears down
        this.restart = null;
        if (this.cur) this.cur.stopped = true;
    }
    if (this.ticking) {
        
    }
    const g = ++this.gen;
    // a replay still waiting for its file's first tick (a resume, a loop) ends here: left waiting, the next play's first
    // tick (the one that takes it to its resume point) would only wake it
    if (this.tickWaiter) { const w = this.tickWaiter; this.tickWaiter = null; w(); }
    this.ticking = false;
    this.killYtdec();
    await Promise.all([this.audio.release(), this.stopFetch()]);
    // 0.1.11: a library video's downloaded files are deleted when its playback stops (nothing piles up on the disk);
    // kept only when it is saved as a download, or when the same video is about to play again (a restart)
    // 0.1.26: a real stop (a reason: the end, idle) always goes; only a stop before the same video plays again (no reason:
    // a restart) keeps them. The old test (cur still the same video here) kept them on every stop.
    const again = !reason && !!this.cur && !!was && this.cur.id === was.id;
    if (was && isLib(was.id) && this.preparing !== was.id && !again) {
        try { this.rmTree(was.dir); } catch (e) { this.log('library files: ' + e.message); }
    }
    if (g !== this.gen) return;   // another stop or a play came in while this one waited: the late tail would wipe it
    if (reason) {
        this.setState(reason);
        this.cur = null;
        this.prune();          // a played video goes (not a download)
        
    }
};
// a start under way that pause, resume and seek leave to this.restart (its first tick applies it): a play not at the
// player yet, or a quality restart until that tick (a setTime before it is dropped)
Daemon.prototype.waiting = function () { return !!(this.restart && (this.restart.restore || !this.ticking)); };
Daemon.prototype.pause = async function () {
    if (this.restart) this.restart.paused = true;
    if (this.waiting()) return;
    if (this.state !== 'playing') return;
    this.paused = true;
    this.vidPause();   // 0.1.181: the picture's clock holds
    this.toYtdec('pause');
    this.setState('paused'); // at once: the button's reply can take seconds, and a second tap must not send it twice
    // the MediaPlayer answers OK to PAUSE (and PLAY) and plays on (car, 2026-11-03); STOP does stop it, and resume()
    // starts the file again where it stopped
    
    if (this.seekWait) { this.firstTime(this.elapsed); return; } // already stopped, waiting for audio.m4a
    let at = this.elapsed; // (the last tick: at most a fraction of a second back)
    if (this.restart && !this.restart.restore) { // before the play's first tick: resume() starts at its place
        if (this.restart.ms > 0) at = Math.floor(this.restart.ms);
        this.restart = null;
    }
    this.firstTime(at);
    await this.hold(at);
};
// the app's bar and clock need one `time` per play, tick or not (car, 0.6.0: a pause, or a wait for audio.m4a, at the
// start left none). The head's own ~60 s total is no length
Daemon.prototype.firstTime = function (at) {
    const total = this.cur && (this.cur.durationMs || this.total);
    if (this.timeSent || !(total > 0)) return;
    this.timeSent = true;
    if (!this.total) this.total = total;
    this.emit({ ev: 'time', elapsed: at, total: total });
};
// the player stopped at ms (STOP: our own, not the end of the file), for resume() to start it there again
Daemon.prototype.hold = function (ms) {
    this.stoppedAt = ms;
    this.elapsed = ms;
    this.sawPlay = false;
    this.heldAt = ms;   // the player's place at our STOP: a tick well past it, it plays on (heldOn)
    this.heldStops = 1;
    this.heldStopAt = Date.now();
    return this.audio.button('STOP');
};
// a tick at ms while paused past heldAt: the player ignored our STOP (car, 0.4.9: the head file played to its end, the
// clock moving on under "paused"). STOP again (at most every heldStopMs); still playing after that one: the connection
// goes (no sound), resume() connects again at stoppedAt as after any STOP mid-file
Daemon.prototype.heldOn = function (ms) {
    if (this.heldStops > 2 || Date.now() - this.heldStopAt < this.opts.heldStopMs) return undefined;
    this.heldStopAt = Date.now();
    if (this.heldStops++ < 2) {
        this.log('audio: the player plays on at ' + ms + ' while paused at ' + this.stoppedAt + ': STOP again');
        return this.audio.button('STOP');
    }
    this.log('audio: the player still plays at ' + ms + ' after a second STOP: audio released, resume connects again at ' + this.stoppedAt);
    return this.audio.release().catch((e) => this.log('release: ' + e));
};
Daemon.prototype.resume = async function () {
    if (this.restart) this.restart.paused = false;
    if (this.waiting()) return;
    if (this.state !== 'paused') return;
    this.paused = false;
    this.vidRun();   // 0.1.181: the picture's clock runs again from where it held
    this.heldAt = null;
    this.lastProgress = Date.now(); this.played = 0;
    this.setState('playing');
    if (this.seekWait) return; // still past the head: anidec and the player stay paused until the switch
    // paused past the head before its first tick (a deep resume, HKYYWJ 2026-11-28): the head replayed there got a setTime
    // past its end, then ITEM_UNPLAYABLE. Wait for audio.m4a as a seek there would
    if (this.stoppedAt !== null && this.stoppedAt !== undefined) return this.replayAt('resume'); // the player stopped mid-file
    this.toYtdec('resume');
    await this.audio.button('PLAY');
};
// Majordome's mic hold (0.5.2; its mic has no echo cancelling: it heard the video, not the driver). Root only and out of
// band (SIGWINCH, SIGUSR2 to the pid in ytd.pid), never through the app's single ctl client. hold: the app's own pause,
// if it plays; again while held: the timer re-armed. release: the app's own resume, only while that pause is still the
// hold's (any other state meanwhile drops it: setState). Not released within micHoldMs: released by itself
Daemon.prototype.micArm = function () {
    clearTimeout(this.micHeld.timer);
    this.micHeld.timer = setTimeout(() => this.guard(() => this.micRelease('none in ' + this.opts.micHoldMs + ' ms')), this.opts.micHoldMs);
};
Daemon.prototype.micHold = function () {
    if (this.micHeld) return this.micArm();
    if (this.state !== 'playing' || this.waiting()) return undefined;   // (waiting: pause() would only defer it, no 'paused')
    const p = this.pause();   // 'paused' set before its first await
    if (this.state !== 'paused') return p;
    this.micHeld = {};
    this.micArm();
    this.log('mic hold: paused');
    return p;
};
Daemon.prototype.micRelease = function (why) {
    if (!this.micHeld) return undefined;
    clearTimeout(this.micHeld.timer);
    this.micHeld = null;
    this.log('mic hold: released (' + why + '): resume');
    return this.resume();
};
// The player stopped (our STOP, or it ran dry): start the file again at stoppedAt. Stopped, it ignores playFile and PLAY
// (car, 2026-11-03): a new connection, as a new video starts. why: the error's prefix if that fails.
// Until our setTime the new file's times (from 0) are not the place (QJZ9TX). A newer replayAt (a second resume, an
// underrun) takes over: the older one stops at its next await, without failing the play or taking stoppedAt.
Daemon.prototype.replayAt = async function (why) {
    const me = { gen: this.gen };
    this.replaying = me;
    try { await this.replayFile(why, me); } finally { if (this.replaying === me) this.replaying = null; }
};
Daemon.prototype.replayingNow = function () { return !!this.replaying && this.replaying.gen === this.gen; };
Daemon.prototype.replayFile = async function (why, me) {
    const gen = me.gen, gone = () => gen !== this.gen || this.replaying !== me;
    this.sawPlay = false; // the new file's own STOP/PLAY is not a stop mid-file
    this.anidecSeek(this.stoppedAt);
    this.toYtdec('resume');
    try {
        await this.audio.release();
        if (gone()) return;
        await this.startAudio(this.audioPathFor(this.resumeMs()), gen);
    } catch (e) {
        if (!gone()) await this.failPlayback(why + ': ' + e.message);
        return;
    }
    // (connected after a teardown had released: let it go too)
    if (gen !== this.gen && (this.state === 'error' || this.state === 'idle')) await this.audio.release().catch(() => undefined);
    if (gone() || this.state !== 'playing') return; // stopped, paused again or taken over meanwhile
    // a setTime before the new file's first tick is dropped (it started at 0 on the car): wait for one (3 s at most)
    let w;
    await new Promise((r) => { w = r; this.tickWaiter = r; setTimeout(r, 3000); });
    if (this.tickWaiter === w) this.tickWaiter = null;
    if (gone() || this.state !== 'playing') return;
    const at = this.stoppedAt;  // (a seek meanwhile moved it: seek() keeps it while the file restarts)
    this.stoppedAt = null;
    this.settle = { ms: at, until: Date.now() + 3000 };
    this.lastTickAt = Date.now(); // the clock extrapolates from here, not from before the stop
    await this.audio.seek(this.localMs(at));
};
Daemon.prototype.seek = async function (ms) {
    ms = Math.max(0, Math.floor(Number(ms) || 0));
    // 0.1.68: every skip says what it does (a skip that is dropped here left no trace before)
    this.log('seek ' + ms + ': state ' + this.state + ', waiting ' + this.waiting() + ', next ' + !!this.nextWait + ', seekWait ' + !!this.seekWait + ', fetcher ' + !!this.fetcher + ', anidec ' + !!this.child);
    if (this.restart) { this.restart.ms = ms; this.restart.sought = true; } // the start under way ends there, not where it was left
    // 0.1.68: a seek is taken in any state: while a start or a restart is under way it is the new place (restart.ms above);
    // the start, the wait or the resume goes there. Nothing is dropped.
    if (this.waiting()) { this.elapsed = ms; this.log('seek ' + ms + ': taken as the place of the restart under way'); return; }
    if (this.state !== 'playing' && this.state !== 'paused') { this.elapsed = ms; this.log('seek ' + ms + ': taken in state ' + this.state + ' as the new place'); return; }
    if (this.total) ms = Math.min(ms, Math.max(0, this.total - 1000));
    this.elapsed = ms;
    // 0.1.181: the picture's clock jumps to the seek's place (a library chunk: the chunk opened next takes it from here)
    this.vidSeek = ms;
    if (this.vidAnchor) this.vidAnchor = { ms: ms, wall: Date.now(), run: !this.paused };
    this.lastProgress = Date.now(); this.played = 0;
    this.lastTickAt = Date.now();
    this.settle = null; // a seek back right after the switch: its times are ours
    this.anidecSeek(ms);
    if (this.cur && this.cur.stream) {
        if (this.outsideRam(ms)) this.restream(ms, 'seek');
        // a far seek before audio.m4a: not fed, the fetcher would fetch toward ms (punching it all) beside the audio it
        // still writes; its window stays where it was, and the first tick on the chunk restreams (catchUp)
    }
    // shortcut: once waiting, a seek back into the head still waits for audio.m4a (a few s), simpler than replaying the head
    if (this.seekWait) return this.checkBuffering();
    this.checkBuffering();
    if (this.stoppedAt !== null && this.stoppedAt !== undefined) { this.stoppedAt = ms; return undefined; } // resume() replays there
    await this.seekAudio(ms);
};
Daemon.prototype.setVideo = function (on) {
    this.videoOn = on;
    this.lastProgress = Date.now(); this.played = 0;
    this.toYtdec('video ' + (on ? 1 : 0));
};

// zoom while playing: anidec again at the clock with the other mode (the sound plays on)
Daemon.prototype.setFill = function (on) {
    const c = this.cur;
    if (!c || c.fill === on) return;
    c.fill = on;
    if (!this.child) return; // the next anidec takes it
    this.killYtdec();
    this.spawnAnidec(this.paused || this.seekWait ? this.elapsed : this.elapsed + (Date.now() - this.lastTickAt));
};
// the same video fetched again at quality (height h) from where it is, paused if it was (a restart under way: its place)
Daemon.prototype.refetch = async function (quality, h) {
    const c = this.cur, was = this.restart;
    const restore = { ms: was ? was.ms : this.elapsed, paused: was ? was.paused : this.state === 'paused', fill: was ? was.fill : undefined, height: h, restore: true };
    this.restart = restore;
    await this.stop(null);
    if (this.restart !== restore) return undefined;   // stopped, replaced or asked again meanwhile: this one is cancelled
    this.rmTree(c.dir);
    return this.play(c.id, c.rect, c.fill, null, quality, c.skip, restore, c.noUpscale, c.next);
};

// ---- MediaPlayer events
// 0.1.209 (diagnostic): a tick that onTime drops is logged once per reason (the first time since the daemon started)
Daemon.prototype.dropped = function (why) {
    this.dropLog = this.dropLog || {};
    if (!this.dropLog[why]) { this.dropLog[why] = 1; this.log('tick dropped: ' + why + ' (first time)'); }
    return undefined;
};
Daemon.prototype.onTime = function (v) {
    this.tickIn = (this.tickIn || 0) + 1;
    if (this.tickIn === 1 || this.tickIn % 20 === 0) this.log('tick in #' + this.tickIn + ': ticking ' + this.ticking + ', elapsed ' + (v && v.elapsed) + ', total ' + (v && v.total) + ', state ' + this.state);
    if (!this.ticking || !v || typeof v.elapsed !== 'number') return this.dropped('ticking off or no elapsed');
    if (!(v.total > 1)) return this.dropped('total <= 1'); // {elapsed:0,total:1} right after playFile
    if (this.cur && isLib(this.cur.id)) v = Object.assign({}, v, { elapsed: v.elapsed + (this.chunkBase || 0) });   // 0.1.15: the chunk's own clock, on the video's
    // 0.1.181: the video is the reference: in a library chunk the clock (and what is sent to anidec) is the picture's own; the
    // sound's ticks only show that it plays. The sound is set to the picture at each chunk switch (switchToChunk).
    if (this.cur && isLib(this.cur.id) && this.chunkMode() && this.vidAnchor) v = Object.assign({}, v, { elapsed: this.videoPos() });
    // 0.1.217: a seek into a chunk not fetched yet, before any chunk is open (no picture clock yet): the sound's tick still
    // shows the old place, and it would move the clock back and restart the picture there. The seek's place holds until its chunk opens.
    if (this.cur && isLib(this.cur.id) && this.chunkMode() && !this.vidAnchor && this.videoSeekPending !== null && this.videoSeekPending !== undefined) return this.dropped('seek waits for its chunk');
    // 0.1.66: the fetch's play position follows the player's clock every 5 s, video on or off (no timer: the clock's own ticks)
    if (this.cur && isLib(this.cur.id) && (this.videoSeekPending === null || this.videoSeekPending === undefined) && Math.abs(v.elapsed - (this.posSent || 0)) >= 5000) this.sendFetchPos(v.elapsed);
    if (this.tickWaiter) { this.tickWaiter(); return this.dropped('tickWaiter'); } // resume(): the restarted file plays, its setTime can follow
    if (this.replayingNow()) return this.dropped('replaying'); // replayAt: the file restarts at 0, our setTime is still to come
    if (this.switching) return this.dropped('switching'); // the restart's times
    if (this.paused && this.stoppedAt !== null && this.stoppedAt !== undefined) { // paused: the place is stoppedAt, not the player's
        if (this.heldAt !== null && v.elapsed > this.heldAt + 1500) this.heldOn(v.elapsed);   // (also waiting past the head)
        if (!this.total) this.total = v.total; // no length known at the pause: this tick's
        this.firstTime(this.stoppedAt);
        return this.dropped('paused');
    }
    if (this.seekWait) return this.dropped('seekWait'); // a paused player
    // 0.1.26: a chunk_done kept while paused or switching (doneDue) is taken on the first tick that is not held
    if (this.doneDue !== null && this.doneDue !== undefined) this.dueBoundary();
    if (this.settle && Date.now() < this.settle.until && v.elapsed < this.settle.ms - 2000) return this.dropped('settle (elapsed ' + v.elapsed + ' < ' + this.settle.ms + ')'); // before our setTime landed
    const step = v.elapsed - this.elapsed;
    if (step > 0 && step < 2000) this.played = (this.played || 0) + step;   // the watchdog's audio time (seeks excluded)
    this.elapsed = v.elapsed;
    this.lastTickAt = Date.now();
    this.total = this.cur && this.cur.chunks ? (this.cur.durationMs || v.total) : v.total; // 0.1.88: a chunk video's is its index's
    // 0.1.178: the next sound chunk's switch starts libSwitchMs before this chunk's end (0.1.21's design). It used to start only
    // on the picture's chunk_done, which can come after the player ran out: the sound stopped at its file's end, then silence
    // until playFile was done. Only when the next chunk is there (else libBoundary would wait for it on every tick).
    // The ticks come about once a second, so a check on them alone would miss the 300 ms window: within 3 s of the end a timer
    // fires at the switch's time (it re-checks the clock and the chunk when it fires; a seek or a pause cancels it).
    if (this.cur && isLib(this.cur.id) && this.chunkMode() && this.chunkEnd !== null && this.chunkEnd !== undefined &&
        this.chunkEnd - this.elapsed <= 3000 && this.chunkEnd - this.elapsed > 0) this.armLibSwitch();
    if (this.restart) { // the play's start: where it was left (or the quality restart's place), paused if asked meanwhile
        const r = this.restart, at = Math.floor(r.ms) || 0;
        this.restart = null;
        (at > 0 ? this.seek(at) : Promise.resolve()).then(() => (r.paused && this.state === 'playing' ? this.pause() : undefined))
            .catch((e) => this.log('resume at: ' + e));
        if (at > 0) {
            // the player's next times can still be the old place: none of them goes out as `time` (the app's first one
            // after a play says where it resumed: "Resumed at 12:34")
            this.settle = { ms: at, until: Date.now() + 3000 };
            this.log('tick: restart at ' + at + ' ms, the first 3 s of times are settled');
            return;
        }
    }
    
    this.clockOut = (this.clockOut || 0) + 1;
    if (this.clockOut === 1 || this.clockOut % 20 === 0) this.log('clock out #' + this.clockOut + ': elapsed ' + v.elapsed + ', child ' + !!this.child);
    this.toYtdec('clock ' + v.elapsed + ' ' + monoMs());
    
    this.catchUp(v.elapsed);
    this.checkBuffering();
    const now = Date.now();
    if (now - this.lastTimeEv >= 240) { // <= 4/s
        this.lastTimeEv = now;
        this.timeSent = true;
        this.emit({ ev: 'time', elapsed: v.elapsed, total: this.total });
    }
};
Daemon.prototype.onPlayerState = function (v) {
    if (!this.ticking) return;
    if (v === 'PLAYER_STATE_PLAY') this.sawPlay = true; // also mid-switch: the chunk's own PLAY arms its end
    if (this.switching) return;
    // paused with the place kept (a STOP heeded late, or the file ran out while it played on): resume() starts it there
    if (v === 'PLAYER_STATE_STOP' && this.paused && this.stoppedAt !== null && this.stoppedAt !== undefined) { this.sawPlay = false; return; }
    // STOP we did not ask for, after it played: the end of the file when near it, else the player
    // stopped mid-file (seen after a PLAY sent while playing): hold as paused, resume restarts it there.
    if (v === 'PLAYER_STATE_STOP' && this.sawPlay) {
        this.sawPlay = false;
        // 0.1.29: a library's sound stop never touches the video. The car stops the sound at the end of its file, and the
        // picture's chunk_end (anidec, the video side) starts the next sound chunk; until then the sound is silent and the
        // picture plays on. A stop here used to pause the video (0.1.24-0.1.28), and the switch then never came.
        if (this.cur && isLib(this.cur.id) && this.libAtEnd(this.chunkEnd)) return this.libEnded();   // 0.1.177: the last sound chunk ended
        if (this.cur && isLib(this.cur.id)) {
            this.log('audio: the sound stopped at ' + this.elapsed + ' (chunk end ' + this.chunkEnd + '): the video is not touched; the chunk_end moves the sound on');
            return undefined;
        }
        if (!this.total || this.total - this.elapsed < 4000) {
            this.log('audio ended');
            this.stop('ended').catch((e) => this.log('stop: ' + e));
            return;
        }
        this.log('audio stopped at ' + this.elapsed + ' of ' + this.total + ': held as paused');
        this.stoppedAt = this.elapsed;
        this.heldAt = null;   // stopped by itself: no STOP of ours to repeat
        this.paused = true;
        this.toYtdec('pause');
        this.setState('paused');
    }
};
// ITEM_BUFFER_UNDERRUN (marilykinson-glitch's car, 2026-11-18, {event: ...} on a long video): the player ran dry, not the
// end. While a seek waits for its chunk: wait for it. During a chunk switch (or the wait for it),
// a recovery under way, or paused: the same stall, ignored. Else the player again at the clock after a short wait, 3 times
// in a rolling minute, then an error. Any other error event: an error, as before.
// shortcut: matched as UNDERRUN anywhere in the event (one capture), check the exact shape on the car
const UNDERRUN_MAX = 3;
Daemon.prototype.onPlaybackError = function (v) {
    if (!this.ticking) return undefined;
    const msg = 'playback error ' + JSON.stringify(v);
    // 0.1.31: a library's sound error (any of them: underrun, unplayable, no data, ...) is a sound event. The sound starts
    // again alone (libSoundRestart); the video is never paused, seeked, resumed or failed by it.
    if (this.cur && isLib(this.cur.id)) {
        if (this.switching || this.seekWait || this.recovering || this.paused || this.replayingNow()) {
            this.log('audio: error at ' + this.elapsed + ' (' + msg.slice(0, 80) + ') while ' + (this.paused ? 'paused' : 'busy') + ', ignored');
            return undefined;
        }
        return this.libSoundRestart(msg).catch((e) => this.log('sound restart: ' + e));
    }
    const fail = (m) => this.failPlayback(m).catch((e) => this.log(e));
    if (/ITEM_UNPLAYABLE/.test(msg) && this.cur && !this.cur.unplayableRetried && !this.total && !this.paused &&
        !this.seekWait && !this.switching && !this.recovering && !this.replayingNow()) {
        return this.retryUnplayable(msg).catch((e) => this.log(e));
    }
    if (!/UNDERRUN/.test(msg)) return fail(msg);
    if (this.switching || this.seekWait || this.recovering || this.paused || this.replayingNow()) {
        this.log('audio: underrun at ' + this.elapsed + (this.recovering ? ' while recovering' : this.paused ? ' while paused' : this.switching || this.seekWait ? ' during the chunk switch' : ' while the file restarts') + ', ignored');
        return undefined;
    }
    const now = Date.now();
    this.underruns = this.underruns.filter((t) => now - t < 60000);
    if (this.underruns.length >= UNDERRUN_MAX) return fail('audio underrun: ' + UNDERRUN_MAX + ' recoveries in a minute, stopped');
    this.underruns.push(now);
    return this.recover().catch((e) => this.log('underrun recovery: ' + e));
};
// 0.1.30: a library underrun restarts the sound alone, at the video's current time (the chunk there, its place from the
// first tick on), so the picture never pauses, seeks or fails on a sound event. A dry sound that runs out again just
// restarts again. The video's chunk_end still moves the sound on at a chunk's end, as before.
const LIB_SOUND_RESTART_MAX = 10;   // a library's sound restarts in a rolling minute; past it the video goes on, the sound waits for chunk_end
Daemon.prototype.libSoundRestart = async function (msg) {
    const gen = this.gen;
    const now = Date.now();
    this.soundRestarts = (this.soundRestarts || []).filter((t) => now - t < 60000);
    if (this.soundRestarts.length >= LIB_SOUND_RESTART_MAX) {
        this.log('audio: error at ' + this.elapsed + ' again (' + msg.slice(0, 80) + '): ' + LIB_SOUND_RESTART_MAX + ' sound restarts in a minute, the sound waits for the chunk end; the video goes on');
        return undefined;
    }
    this.soundRestarts.push(now);
    this.recovering = true;
    this.sawPlay = false;   // the dry player's own STOP is neither the end nor a stop mid-file
    this.log('audio: underrun at ' + this.elapsed + ' (' + msg.slice(0, 80) + '): the sound starts again there; the video is not touched');
    try {
        const at = this.elapsed;
        await this.audio.release();
        await sleep(this.opts.underrunWaitMs);
        if (gen !== this.gen || this.state !== 'playing' || this.paused || this.replayingNow()) return undefined;
        await this.startAudio(this.audioPathFor(at, false), gen);
        if (gen !== this.gen) return undefined;
        let w;   // a setTime before the new file's first tick is dropped: wait for one (3 s at most), as replayFile does
        await new Promise((r) => { w = r; this.tickWaiter = r; setTimeout(r, 3000); });
        if (this.tickWaiter === w) this.tickWaiter = null;
        if (gen !== this.gen || this.paused) return undefined;
        const est = this.elapsed + (Date.now() - this.lastTickAt);
        await this.audio.seek(this.localMs(est));
    } catch (e) {
        if (gen === this.gen) this.log('audio: underrun sound restart failed: ' + e.message + ' (the video goes on)');
    } finally {
        if (gen === this.gen) this.recovering = false;
    }
    return undefined;
};
// ITEM_UNPLAYABLE right after playFile, no tick yet (AX4NVT, NW2JEL 2026-11-24/25, our car 2026-11-09): the player had
// read the file's metadata, so the file was opened. Once per video: a new connection and the same file (or audio.m4a,
// complete meanwhile); the deep-resume seek still follows the first tick. A second one: the error, as before.
// shortcut: root cause unproven (player/route state or codec), one blind retry; drop it once the cause is known
Daemon.prototype.retryUnplayable = async function (msg) {
    const gen = this.gen;
    this.cur.unplayableRetried = true;
    this.switching = true;   // the dead file's STOP and times are not ours
    this.sawPlay = false;
    this.toYtdec('pause');   // no sound meanwhile: the picture waits too (as recover() does)
    this.log('audio: ' + msg + ' before the first tick, the player again in ' + this.opts.unplayableWaitMs + ' ms');
    try {
        await this.audio.release();
        await sleep(this.opts.unplayableWaitMs);
        // stopped, paused, a resume's replay or reconnected meanwhile
        if (gen !== this.gen || this.state !== 'playing' || this.paused || this.replayingNow() || this.audio.connId !== null) return;
        await this.startAudio(this.audioPathFor(this.resumeMs()), gen);
    } catch (e) {
        if (gen === this.gen) { this.switching = false; await this.failPlayback(msg); }
        return;
    } finally {
        if (gen === this.gen) this.switching = false;
        if (gen === this.gen && this.state === 'playing' && !this.paused) this.toYtdec('resume');
    }
    // (connected after a teardown had released: let it go too)
    if (gen !== this.gen && (this.state === 'error' || this.state === 'idle')) await this.audio.release().catch(() => undefined);
};
Daemon.prototype.recover = async function () {
    const gen = this.gen;
    this.recovering = true;
    this.sawPlay = false;   // the dry player's own STOP is neither the end nor a stop mid-file
    this.toYtdec('pause');
    this.log('audio: underrun at ' + this.elapsed + ', the player again there in ' + this.opts.underrunWaitMs + ' ms');
    try {
        await sleep(this.opts.underrunWaitMs);
        if (gen !== this.gen || this.state !== 'playing' || this.paused) return; // stopped, failed or paused meanwhile
        this.stoppedAt = this.elapsed;
        await this.replayAt('underrun recovery');
    } finally {
        if (gen === this.gen) this.recovering = false;
    }
};

// ---- the cluster's and head-up display's list
// What the instrument cluster and the head-up display list for the media source (else "No entries"): the video playing,
// then the app's upcoming ones (play's `next`). Given to the player just BEFORE each playFile (Audio.beforePlayFile):
// createPlaylist while it plays stops the sound (seen on the car). The combined-list mode is set once per player proxy.
// A player without createPlaylist (the built-in description, older firmware) or that refuses it: logged once, the list
// is not asked again until the service restarts, and playback goes on as before.
// The head-up display's top line, "Online source", is the car's own label for this player slot: setDeviceInfoName was
// answered OK but left deviceInfo's name empty (type INT_MASS_STORAGE, set by the player), so RideAni does not set it.
Daemon.prototype.hudList = async function () {
    const mp = this.audio.mp, c = this.cur;
    if (!mp || !c || this.hudOff) return;
    const meta = readMeta(c.dir, c.id);
    const item = (pos, id, title, channel) => ({ pos: pos, id: Buffer.from(id, 'ascii'),
        metadata: [{ key: 'TITLE', value: { stringValue: title } }, { key: 'ARTIST', value: { stringValue: channel } }] });
    const list = [item(0, c.id, hudText(meta.title !== c.id ? meta.title : c.title || c.id) || c.id, hudText(meta.channel))]
        .concat((c.next || []).map((x, i) => item(i + 1, x.id, x.title, x.channel)));
    const ok = (what, r) => { if (r && r.EntError && r.EntError !== 'OK') throw new Error(what + ' ' + r.EntError); };
    try {
        ok('createPlaylist', await mp.callMethod('createPlaylist', { newPlaylist: list }, 3000));
        if (this.audio.hudMode !== mp) {
            ok('setCombiListMode', await mp.callMethod('setCombiListMode', { combiListMode: 'COMPLETE_PLAYLIST' }, 3000));
            this.audio.hudMode = mp;
        }
    } catch (e) {
        this.hudOff = true;
        this.log('cluster list: off (' + (e && e.message || e) + ')');
    }
};

// ---- anidec
Daemon.prototype.spawnAnidec = function (seekMs) {
    const c = this.cur;
    const args = ['--dir', c.vdir || c.dir, '--rect', c.rect];
    if (c.fill) args.push('--fill');
    if (c.noUpscale) args.push('--no-upscale');
    args.push('--log', path.join(this.opts.logDir, 'anidec.log'));
    let child;
    try {
        child = cp.spawn(this.opts.anidec, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (e) {
        return this.anidecDied(null, 'spawn: ' + e.message);
    }
    this.child = child;
    (c.chunks || []).forEach((k) => { if (k.rec_end) this.toYtdec('chunk ' + k.rec_end); });   // 0.1.24: the chunk ends so far
    this.videoChunk = null;
    let waitVideo = false;
    if (this.chunkMode()) {
        // 0.1.26: the video is the chunk that holds the seek (or the first one): anidec opens it before anything else
        // 0.1.32: not cut yet: no seek either; onChunk opens that chunk and seeks when it is there
        const want = seekMs !== null ? seekMs : 0;
        // 0.1.203: the picture's clock starts at the seek point (openVideo takes vidSeek), not at the chunk's start: a Zoom
        // restart (setFill -> here) used to show the picture from the chunk's start while the sound was at the seek point
        this.vidSeek = want;
        const at = this.chunkIndexAt(want);
        if (at !== null) this.openVideo(at, true);
        else { this.videoSeekPending = want; this.videoBehind = true; waitVideo = true; this.fetchSeek(want); }
    }
    this.lastProgress = Date.now(); this.played = 0;
    this.lastDecoded = -1;
    this.eof = false;
    child.stdin.on('error', () => { /* EPIPE when it dies: handled by exit */ });
    child.on('error', (e) => this.anidecDied(child, e.message));
    child.on('exit', (code, sig) => (code === 4 ? this.anidecCodec(child) : this.anidecDied(child, 'exit ' + (sig || code))));
    readline.createInterface({ input: child.stdout }).on('line', (l) => this.guard(() => this.onYtdecLine(child, l)));
    this.anidecKnew = this.fetchedMs;   // its index at the start: the video fetched so far
    this.videoBehind = seekMs !== null && seekMs + 1000 >= this.fetchedMs;
    if (seekMs !== null && !waitVideo) this.toYtdec('seek ' + seekMs);
    if (this.paused || this.seekWait) this.toYtdec('pause');
    if (!this.videoOn) this.toYtdec('video 0');
    this.log('anidec ' + args.join(' ') + (seekMs !== null ? ' (restart at ' + seekMs + ')' : ''));
};
// anidec reads its index again only when it runs out of frames, and a seek past the frames it has starts at its last
// keyframe and decodes up to the target unseen (car, 2026-11-20: ~100 s of a frozen picture, the sound playing, after a
// quality restart at 23 min; the whole index was there after 12 s). So past what this anidec knew at its start: a new one
// there, which reads all of it; past the video fetched: the seek now, a new anidec at the clock once it is (checkBuffering)
Daemon.prototype.anidecSeek = function (ms) {
    if (!this.child) return;
    if (this.chunkMode()) {   // 0.1.26: the chunk that holds ms is opened, then the seek; not fetched yet: the seek waits for it
        const at = this.chunkIndexAt(ms);
        if (at === null) { this.videoSeekPending = ms; this.videoBehind = true; this.fetchSeek(ms); return; }
        this.openVideo(at, false);
        this.toYtdec('seek ' + ms);
        return;
    }
    if (ms + 1000 < this.anidecKnew) { this.toYtdec('seek ' + ms); return; }
    if (ms + 1000 < this.fetchedMs) { this.killYtdec(); this.spawnAnidec(ms); return; }
    this.videoBehind = true;
    this.toYtdec('seek ' + ms);
};
Daemon.prototype.toYtdec = function (line) {
    if (!this.child) return;
    try { this.child.stdin.write(line + '\n'); } catch (e) { /* dying */ }
};
Daemon.prototype.onYtdecLine = function (child, l) {
    if (child !== this.child) return;
    let m;
    try { m = JSON.parse(l); } catch (e) { return; }
    if (m.ev === 'stats') {
        if (typeof m.decoded === 'number' && m.decoded !== this.lastDecoded) {
            this.lastDecoded = m.decoded;
            this.lastProgress = Date.now(); this.played = 0;
        }
    } else if (m.ev === 'ready') {
        this.lastProgress = Date.now(); this.played = 0;
    } else if (m.ev === 'eof') {
        this.eof = true;
    } else if (m.ev === 'chunk_done') {   // 0.1.26: anidec showed the last frame of its video chunk (id)
        this.onChunkDone(Number(m.id));
    } else if (m.ev === 'chunk_end') {   // 0.1.24: the picture reached a sound chunk's end (anidec's own frame clock)
        if (!this.chunkMode()) this.onChunkEnd(Number(m.rec_end));   // 0.1.26: chunk files end with chunk_done
    } else if (m.ev === 'error') {
        this.log('anidec error: ' + m.msg);
    }
};
Daemon.prototype.killYtdec = function () {
    const c = this.child;
    if (!c) return;
    this.child = null;
    try { c.stdin.write('quit\n'); } catch (e) { /* gone */ }
    try { c.stdin.end(); } catch (e) { /* gone */ }
    const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch (e) { /* gone */ } }, 1000);
    c.on('exit', () => clearTimeout(t));
};
// Child died on its own (or the watchdog killed it): restart once at the clock, then audio only.
Daemon.prototype.anidecDied = function (child, why) {
    if (child && child !== this.child) return; // a child we already let go
    this.child = null;
    if (!this.ticking) return;
    this.deaths++;
    this.log('anidec died (' + why + '), death ' + this.deaths);
    if (this.deaths === 1) return this.spawnAnidec(this.elapsed);
    this.emit({ ev: 'error', msg: 'video failed, audio only' });
    return undefined;
};
// anidec exit 4: it cannot decode this video's VP9 here (the plugin, or no frame out of it). H.264 from now on, and this
// video fetched again as H.264 from where it is, once (a quality restart at the same height); again: audio only
Daemon.prototype.setAvc1 = function () {
    this.avc1Only = true;
    try {
        if (!fs.existsSync(this.opts.stateDir)) { mkdirp(path.dirname(this.opts.stateDir)); fs.mkdirSync(this.opts.stateDir, 0o700); }
        writeIfChanged(path.join(this.opts.stateDir, 'codec.json'), JSON.stringify({ avc1: true }) + '\n', 0o644);
    } catch (e) { this.log('codec: ' + e.message); }
};
Daemon.prototype.anidecCodec = function (child) {
    if (child !== this.child) return undefined;
    this.child = null;
    const c = this.cur;
    if (!this.ticking || !c) return undefined;
    this.setAvc1();
    this.log('anidec: cannot decode ' + c.id + ' here (VP9), H.264 from now on');
    // a download offline is not fetched again: its files are all there is, so audio only, as a retry. Online it is, as
    // H.264 (its marker stays: an H.264 download once that fetch completes)
    if (this.codecRetry === c.id) { this.emit({ ev: 'error', msg: 'video failed, audio only' }); return undefined; }
    this.codecRetry = c.id;
    return this.refetch(c.height, c.height).catch((e) => this.log('h264 again: ' + e));
};
// 0.1.199: the 1 s watchdog timer exists only while playing; idle keeps no timer for it
Daemon.prototype.startWatchdog = function () {
    if (this.watchTimer) return;
    this.lastProgress = Date.now(); this.played = 0;
    this.watchTimer = setInterval(() => this.guard(() => this.watchdog()), 1000);
};
Daemon.prototype.stopWatchdog = function () {
    if (this.watchTimer) { clearInterval(this.watchTimer); this.watchTimer = null; }
};
Daemon.prototype.watchdog = function () {
    if (!this.child || this.state !== 'playing' || !this.videoOn || this.eof) return;
    // waiting for video not fetched yet (buffering, the fetcher ended early, or the clock before where the stream
    // starts: anidec holds its first frame there): not a stall
    const c = this.cur, before = !!(c && c.stream && this.elapsed + 1000 < (c.lowMs || 0));
    if (this.seekWait || this.elapsed + 1000 > this.fetchedMs || before) { this.lastProgress = Date.now(); this.played = 0; return; }
    // anidec holds while the audio clock holds (a slow player, an announcement): a stall is watchdogMs of AUDIO played
    // with no frame decoded, not of wall time (20/11: 3 plays went audio only on audio that ran ~3x slower than the clock)
    if (Date.now() - this.lastProgress < this.opts.watchdogMs || (this.played || 0) < this.opts.watchdogMs) return;
    this.log('watchdog: no decoded frames for ' + this.opts.watchdogMs + ' ms of audio');
    try { this.child.kill('SIGKILL'); } catch (e) { /* gone */ }
    this.lastProgress = Date.now(); this.played = 0;
};

Daemon.prototype.close = async function () {
    this.closed = true;   // no download starts from here (a stop, a late client-gone)
    if (this.micHeld) { clearTimeout(this.micHeld.timer); this.micHeld = null; }
    this.stopWatchdog();
    this.timers.forEach(clearInterval);
    [this.spare, this.extracting, this.anidlpRun].forEach((x) => { if (x) { try { x.child.kill('SIGKILL'); } catch (e) { /* gone */ } } });
    this.spare = this.extracting = this.anidlpRun = null;
    await this.stop(null);   // playing always wins
    if (this.client) this.client.destroy();
    if (this.server) this.server.close();
};

module.exports = { chunkAt: chunkAt, isLib: isLib, BUILT: BUILT, ramMount: ramMount, nextPageToken: nextPageToken, clockBehind: clockBehind, qualityHeight: qualityHeight, channelTiles: channelTiles, playlistTiles: playlistTiles, playlistTitle: playlistTitle, addToPlaylistItems: addToPlaylistItems, Daemon: Daemon, Audio: Audio, feedItems: feedItems, isPlayable: isPlayable, redactLog: redactLog, VERSION: VERSION, CAPS: CAPS, REPORT_URL: REPORT_URL, feedShelves: feedShelves, httpRequest: httpRequest, uplinkLookup: uplinkLookup, pickFetchUid: pickFetchUid, pickUid: pickUid, fetchRequest: fetchRequest, listCache: listCache, pruneCache: pruneCache, isReady: isReady };
// the head unit's date (YYYY-MM-DD) when its clock is provably wrong (before BUILT), else null. A clock ahead of real
// time cannot be proven wrong: it gets nothing
// 0.1.97: log times are Los Angeles time (US Pacific: PST/PDT by the US rule), "YYYY-MM-DD HH:MM:SS", like anidec's log.
// Node 8 on the car has no time zones in Intl: the offset is worked out here.
function laOffsetHours(utcMs) {
    const y = new Date(utcMs).getUTCFullYear();
    const nthSunday = (month, n) => {
        const first = new Date(Date.UTC(y, month, 1)).getUTCDay();
        return Date.UTC(y, month, 1 + ((7 - first) % 7) + 7 * (n - 1));
    };
    const start = nthSunday(2, 2) + 10 * 3600e3;   // 2:00 PST = 10:00 UTC, second Sunday of March
    const end = nthSunday(10, 1) + 9 * 3600e3;     // 2:00 PDT = 09:00 UTC, first Sunday of November
    return utcMs >= start && utcMs < end ? -7 : -8;
}
function laStamp(d) {
    return new Date(d.getTime() + laOffsetHours(d.getTime()) * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
}
function clockBehind(now) { return now < Date.parse(BUILT) ? new Date(now).toISOString().slice(0, 10) : null; }

// the uplink's DNS servers (its lease): the system resolver (127.0.0.1) answers no internet names. No
// lease (uplink down or not installed): the system resolver, as before
function uplinkLookup(leaseFile) {
    const servers = ((readJson(leaseFile || '/run/mgu-uplink/lease.json') || {}).dns || []).filter((x) => typeof x === 'string');
    if (!servers.length) return undefined;
    const r = new (require('dns').Resolver)();
    r.setServers(servers);
    return function (host, opts, cb) {
        if (typeof opts === 'function') cb = opts;
        r.resolve4(host, (e, a) => (e ? cb(e) : cb(null, a[0], 4)));
    };
}

if (require.main === module && process.argv[2] === '--someip-gen') {
    someipGen(process.argv[3], process.argv[4], process.argv[5], JSON.parse(process.argv[6] || '[]'));
} else if (require.main === module && process.argv[2] === '--fetch') {
    // the fetch helper (as the fetch uid): one request from stdin, its answer on stdout
    let input = '';
    const out = (o) => process.stdout.write(JSON.stringify(o), () => process.exit(0));
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { input += d; });
    process.stdin.on('end', () => {
        let q;
        try { q = JSON.parse(input); } catch (e) { return out({ error: 'bad request' }); }
        const bin = !!q.binary;   // a thumb: the body goes back base64 (JSON cannot carry bytes)
        return httpRequest(q.method, q.url, q.headers, q.body, q.timeoutMs, uplinkLookup(), proxy.fromEnv(), bin).then(function (r) {
            return out(bin ? { status: r.status, body: Buffer.from(r.body).toString('base64'), range: r.range || '' } : r);
        }, (e) => out({ error: e.message }));
    });
} else if (require.main === module && process.argv[2] === '--fetch-serve') {
    // 0.1.171: the fetch helper kept alive for one fetch job. One JSON request per line on stdin; one JSON answer per line
    // on stdout, with the request's id. 0.1.176: up to FETCH_INFLIGHT requests run at once; the keep-alive connections stay open between them
    // (no new helper process and no new TLS handshake for each range). Ends when stdin ends and the last answer is out.
    const agents = { http: new (require('http').Agent)({ keepAlive: true }), https: new https.Agent({ keepAlive: true }) };
    const lookup = uplinkLookup(), via = proxy.fromEnv();
    const queue = [];
    let buf = '', inflight = 0, ended = false;
    const FETCH_INFLIGHT = 4;   // 0.1.176: requests in flight at once (their answers come back by id, in any order)
    const reply = (o, after) => process.stdout.write(JSON.stringify(o) + '\n', after);
    const next = () => {
        while (inflight < FETCH_INFLIGHT && queue.length) serve(queue.shift());
        if (ended && !queue.length && !inflight) process.exit(0);   // the last answer is out (its write callback ran)
    };
    const serve = (line) => {
        inflight++;
        const done = () => { inflight--; next(); };
        let q = null;
        try { q = JSON.parse(line); } catch (e) { q = null; }
        if (!q) return reply({ id: null, error: 'bad request' }, done);
        const bin = !!q.binary;
        httpRequest(q.method, q.url, q.headers, q.body, q.timeoutMs, lookup, via, bin, via ? null : agents).then(function (r) {
            const o = { id: q.id, status: r.status, range: r.range || '', body: bin ? Buffer.from(r.body).toString('base64') : r.body };
            return reply(o, done);
        }, (e) => reply({ id: q.id, error: e.message }, done));
    };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (line) queue.push(line);
        }
        next();
    });
    process.stdin.on('end', () => { ended = true; next(); });
} else if (require.main === module) {
    const d = new Daemon();
    process.on('uncaughtException', (e) => d.fault(e));
    process.on('unhandledRejection', (e) => d.fault(e));
    let exiting = false;
    ['SIGTERM', 'SIGINT', 'SIGHUP'].forEach((s) => process.on(s, () => {
        if (exiting) return;
        exiting = true;
        d.log(s + ': releasing audio');
        setTimeout(() => process.exit(0), 2000); // TimeoutStopSec=3 (rideani-d.service): exit before systemd's SIGKILL
        d.close().then(() => process.exit(0), () => process.exit(0));
    }));
    // Majordome's mic hold (micHold): not SIGUSR1, which opens Node's inspector (root) in a process without a listener.
    // ytd.pid is written once both listeners are in: Majordome signals only a daemon that has them (0.5.1 writes none)
    process.on('SIGWINCH', () => d.guard(() => d.micHold()));
    process.on('SIGUSR2', () => d.guard(() => d.micRelease('Majordome')));
    try { fs.writeFileSync(path.join(path.dirname(d.opts.sock), 'ytd.pid'), process.pid + '\n'); } catch (e) { d.log('ytd.pid: ' + e.message); }
    d.start().catch((e) => {
        if (!(e && e.refuse)) return d.fault(e);
        d.log(e.message);
        process.exit(1);
    });
}
