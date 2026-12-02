'use strict';
/**
 * kml-pretty.js - the KML text as indented lines for the KML page (Node 8 syntax).
 *
 *   prettyXml(text)            -> array of lines, one element per line, indented by depth
 *   wrapRows(lines, width)     -> the same lines cut to `width` characters (continuations indented)
 *
 * Elements that hold text on one line (<name>x</name>) and self-closing tags do not change the depth.
 */

function prettyXml(xml) {
    const parts = String(xml || '').replace(/>\s*</g, '>\n<').split('\n');
    const out = [];
    let depth = 0;
    parts.forEach((raw) => {
        const line = raw.trim();
        if (!line) return;
        if (/^<\//.test(line)) {                       // closing tag: back one level, then print
            depth = Math.max(0, depth - 1);
            out.push('  '.repeat(depth) + line);
            return;
        }
        out.push('  '.repeat(depth) + line);
        if (/^<[?!]/.test(line)) return;               // <?xml ...?>, <!DOCTYPE ...>
        if (/\/>$/.test(line)) return;                 // self-closing
        if (/^<[^>]+>[^<]*<\/[^>]+>$/.test(line)) return; // element with its text on one line
        if (/^<[^/][^>]*>$/.test(line)) depth++;       // opening tag
    });
    return out;
}

function wrapRows(lines, width) {
    const rows = [];
    const w = Math.max(width, 20);
    (lines || []).forEach((line) => {
        const text = String(line);
        if (text.length <= w) { rows.push(text); return; }
        rows.push(text.slice(0, w));
        let rest = text.slice(w);
        while (rest.length > 0) {
            rows.push('    ' + rest.slice(0, w - 4));
            rest = rest.slice(w - 4);
        }
    });
    return rows;
}

module.exports = { prettyXml, wrapRows };
