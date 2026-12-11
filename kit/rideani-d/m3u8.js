'use strict';
// RideAni: reads a VOD .m3u8 (fMP4/CMAF, as the AniDownloader server keeps it). Checks and lists only; no network.
// Accepts: EXT-X-MAP (an fMP4 init segment; none means MPEG-TS segments), EXTINF + absolute https segment URLs, EXT-X-ENDLIST (VOD), no encryption.
// Anything else is refused with a code: unsupported (not a VOD fMP4 we can read) or encrypted (EXT-X-KEY with a method).

const URL = require('url').URL;

const MAX_BYTES = 1024 * 1024;
const MAX_SEGMENTS = 20000;

function fail(code, msg) {
    const e = new Error(msg);
    e.code = code;
    return e;
}

function absHttps(u, what) {
    let x;
    try { x = new URL(u); } catch (e) { throw fail('unsupported', what + ': not an absolute URL'); }
    if (x.protocol !== 'https:') throw fail('unsupported', what + ': https only');
    return x.href;
}

// an attribute's value, quoted ("...") or bare (NONE, AES-128)
function attr(line, name) {
    const m = new RegExp(name + '=(?:"([^"]*)"|([^,\\s]*))').exec(line);
    if (!m) return null;
    return m[1] !== undefined ? m[1] : m[2];
}

function parse(text) {
    if (typeof text !== 'string' || text.length === 0 || Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
        throw fail('unsupported', 'playlist: empty, too big, or not text');
    }
    const lines = text.replace(/\r\n?/g, '\n').split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
    if (lines[0] !== '#EXTM3U') throw fail('unsupported', 'not an m3u8 playlist');
    let init = null, pending = null, endlist = false, durationMs = 0;
    const segments = [];
    lines.forEach((line) => {
        if (line.indexOf('#EXT-X-KEY:') === 0) {
            const method = attr(line, 'METHOD');
            if (method !== 'NONE') throw fail('encrypted', 'encrypted segments (' + (method || 'no METHOD') + ') are not supported');
        } else if (line.indexOf('#EXT-X-MAP:') === 0) {
            const uri = attr(line, 'URI');
            if (!uri) throw fail('unsupported', 'EXT-X-MAP without URI');
            init = absHttps(uri, 'init segment');
        } else if (line.indexOf('#EXTINF:') === 0) {
            const d = parseFloat(line.slice(8));
            if (!(d > 0)) throw fail('unsupported', 'bad EXTINF duration');
            pending = d;
        } else if (line === '#EXT-X-ENDLIST') {
            endlist = true;
        } else if (line.charAt(0) !== '#') {
            if (pending === null) throw fail('unsupported', 'segment without EXTINF');
            segments.push({ url: absHttps(line, 'segment'), dur: pending });
            durationMs += Math.round(pending * 1000);
            pending = null;
            if (segments.length > MAX_SEGMENTS) throw fail('unsupported', 'too many segments');
        }
    });
    if (!endlist) throw fail('unsupported', 'live playlist (no EXT-X-ENDLIST): VOD only');
    if (segments.length === 0) throw fail('unsupported', 'no segments');
    return { init: init, segments: segments, durationMs: durationMs };
}

module.exports = { parse: parse };
