'use strict';
/**
 * signals_child.js (0.1.39): the SOME/IP side of the signal library, run by the car's /usr/bin/node. The binding
 * (/usr/lib/someip.node) is built for that node, not for the daemon's jap-node22 (undefined V8 symbol, 0.1.38 log).
 *
 * Protocol: one JSON object per line. Parent -> child: {op, rid, ...}. Child -> parent: {rid, ok, value | error} answers,
 * {ev:'cb', cid, value} for a field or an event, {ev:'log', text} for the library's log lines, {ev:'ready', ...} once.
 * Written for Node 8 (the car's node): no optional chaining, no object spread.
 *
 *   node signals_child.js <path to runtime/signals.js>
 */
const readline = require('readline');
const path = require('path');

// stdout is the protocol: anything else printed goes to stderr
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const toErr = (...a) => process.stderr.write(a.join(' ') + '\n');
console.log = toErr; console.info = toErr; console.warn = toErr; console.error = toErr;

const lib = require(path.resolve(process.argv[2]));
const handles = new Map();      // pid (the parent's id) -> proxy object
const subs = new Map();         // 0.1.63: sid -> the library's watch result (its shutdown ends the subscription)
let subSeq = 0;
const logger = {
    warn: (m) => out({ ev: 'log', text: 'signals warn ' + m }),
    info: (m) => out({ ev: 'log', text: String(m) }),
};

const ops = {
    watch(m) {
        const fields = {};
        m.fields.forEach((name) => { fields[name] = (v) => out({ ev: 'cb', cid: m.cids[name], value: v }); });
        return lib.watch(m.iface, m.inst, fields, logger, m.opts || undefined).then((res) => {
            const sid = ++subSeq;
            subs.set(sid, res);
            return { error: (res && res.error) || null, sid: sid };
        });
    },
    proxy(m) {
        return lib.proxy(m.iface, m.inst).then((p) => { handles.set(m.pid, p); return null; });
    },
    on(m) {
        const p = handles.get(m.pid);
        if (!p) throw new Error('no proxy ' + m.pid);
        return lib.on(p, m.name, (v) => out({ ev: 'cb', cid: m.cid, value: v }), logger).then(() => null);
    },
    call(m) {
        const p = handles.get(m.pid);
        if (!p) throw new Error('no proxy ' + m.pid);
        return lib.call(p, m.method, m.args, m.timeout);
    },
    // 0.1.63: ends a subscription. A watch: the library's shutdown (its poll, its count, its proxy). A proxy: the binding's
    // shutdown, which ends every event subscribed on it. Answers {released: true} or {released: false, error}; an entry that
    // did not finish stays, so the daemon can try again.
    release(m) {
        if (m.kind === 'watch') {
            const res = subs.get(m.id);
            if (!res) return { released: true };
            const noShutdown = !res.proxy || typeof res.proxy.shutdown !== 'function';
            return Promise.resolve().then(() => res.shutdown()).then(() => {
                if (noShutdown) return { released: false, error: 'binding has no shutdown' };
                subs.delete(m.id);
                return { released: true };
            });
        }
        const p = handles.get(m.id);
        if (!p) return { released: true };
        if (typeof p.shutdown !== 'function') return { released: false, error: 'binding has no shutdown' };
        return Promise.resolve().then(() => p.shutdown()).then(() => {
            handles.delete(m.id);
            return { released: true };
        });
    },
};

function answer(rid, promise) {
    promise.then(
        (value) => out({ rid: rid, ok: true, value: value === undefined ? null : value }),
        (e) => out({ rid: rid, ok: false, error: String((e && e.message) || e) }));
}

out({ ev: 'ready', hasNative: !!lib.hasNative(), someipError: lib.someipLoadError ? lib.someipLoadError() : null });

readline.createInterface({ input: process.stdin }).on('line', (line) => {
    let m;
    try { m = JSON.parse(line); } catch (e) { out({ ev: 'log', text: 'signal child: bad line' }); return; }
    const op = ops[m.op];
    if (!op) { answer(m.rid, Promise.reject(new Error('unknown op ' + m.op))); return; }
    answer(m.rid, Promise.resolve().then(() => op(m)));
});
// the parent went away: nothing to serve
process.stdin.on('end', () => process.exit(0));
