'use strict';
/**
 * signals_bridge.js (0.1.41): the daemon's side of the signal library. The library runs in a child process on the car's
 * /usr/bin/node (signals_child.js). This keeps the interface the daemon uses (watch, proxy, on, call) and every
 * subscription. A subscription made while the child is still starting waits for it; a child that dies is started
 * again after restartMs, and its subscriptions are sent again one at a time, in the order they were made.
 *
 * A call (call) made while the child is down fails at once; a subscription is answered by the replay at the restart.
 */
const cp = require('child_process');
const readline = require('readline');
const path = require('path');

function createBridge(opts) {
    const log = opts.log || (() => {});
    const nodePath = opts.node || process.env.LANE_CAMERA_CONTROL_SIGNAL_NODE || '/usr/bin/node';
    const childPath = path.join(__dirname, 'signals_child.js');
    const restartMs = opts.restartMs || 2000;
    const callTimeoutMs = opts.timeoutMs || 15000;
    const waitMs = opts.waitMs || 10000;    // how long a subscription waits for its answer (the start or the restart)
    let child = null, ready = false, stopped = false, seq = 0;
    const pending = new Map();   // rid -> {resolve, reject, t}
    const cbs = new Map();       // cid -> fn
    const regs = [];             // subscriptions, sent again after each restart: {m, done, timer, answered}

    function send(m) {
        return new Promise((resolve, reject) => {
            if (!child || !ready) { reject(new Error('signal child is down')); return; }
            const rid = ++seq;
            m.rid = rid;
            const t = setTimeout(() => { pending.delete(rid); reject(new Error('signal child timeout: ' + m.op)); },
                (m.timeout || 0) + callTimeoutMs);
            pending.set(rid, { resolve: resolve, reject: reject, t: t });
            child.stdin.write(JSON.stringify(m) + '\n');
        });
    }

    // one subscription sent; its caller gets the answer the first time
    function sendReg(r) {
        return send(Object.assign({}, r.m)).then(
            (v) => { r.answered = true; if (r.done) { const d = r.done; r.done = null; clearTimeout(r.timer); d(v); } },
            (e) => log('signal child: ' + r.m.op + ' not sent: ' + e.message));
    }

    // all of them, one at a time: an 'on' must come after the proxy it is for
    function replay() {
        regs.slice().reduce((chain, r) => chain.then(() => sendReg(r)), Promise.resolve());
    }

    // a subscription: sent now if the child is up, else at its start or restart (replay). shape(answer, reg) gives the handle
    function subscribe(m, shape) {
        const r = { m: m, answered: false, done: null, timer: null };
        regs.push(r);
        return new Promise((resolve) => {
            r.done = (v) => resolve(shape(v, r));
            r.timer = setTimeout(() => {
                if (r.done) { r.done = null; log('signal child: ' + m.op + ' not answered in ' + waitMs + ' ms'); resolve(shape({ error: 'not answered' }, r)); }
            }, waitMs);
            if (ready) sendReg(r);
        });
    }

    function onLine(line) {
        let m;
        try { m = JSON.parse(line); } catch (e) { return; }
        if (m.ev === 'ready') {
            ready = true;
            log('signal child ready: native ' + m.hasNative + (m.someipError ? ', ' + m.someipError : ''));
            replay();
            return;
        }
        if (m.ev === 'cb') {
            const fn = cbs.get(m.cid);
            if (fn) { try { fn(m.value); } catch (e) { log('signal callback: ' + e.message); } }
            return;
        }
        if (m.ev === 'log') { log(m.text); return; }
        const p = pending.get(m.rid);
        if (!p) return;
        pending.delete(m.rid);
        clearTimeout(p.t);
        if (m.ok) p.resolve(m.value); else p.reject(new Error(m.error));
    }

    function spawnChild() {
        child = cp.spawn(nodePath, [childPath, opts.libPath], { stdio: ['pipe', 'pipe', 'pipe'] });
        ready = false;
        readline.createInterface({ input: child.stdout }).on('line', onLine);
        child.stderr.on('data', (d) => log('signal child: ' + String(d).trim().slice(0, 300)));
        child.on('error', (e) => { log('signal child cannot start (' + nodePath + '): ' + e.message); stopped = true; });
        // 0.1.42: a write to a child that just died is EPIPE on its stdin; with no listener it ends the daemon
        child.stdin.on('error', (e) => log('signal child input: ' + e.code));
        child.stdout.on('error', (e) => log('signal child output: ' + e.code));
        child.stderr.on('error', () => {});
        child.on('close', (code, sig) => {
            log('signal child ended (' + code + (sig ? ' ' + sig : '') + ')');
            ready = false;
            child = null;
            pending.forEach((p) => { clearTimeout(p.t); p.reject(new Error('signal child ended')); });
            pending.clear();
            if (!stopped) setTimeout(spawnChild, restartMs);
        });
    }

    spawnChild();

    return {
        // fields: {name: fn(value)}; resolves a handle {kind, id, cids, error}, never rejects. Pass the handle to release().
        watch(iface, inst, fields, opts) {
            const names = Object.keys(fields || {});
            const cids = {};
            names.forEach((n) => { const cid = ++seq; cids[n] = cid; cbs.set(cid, fields[n]); });
            const cidList = names.map((n) => cids[n]);
            const m = { op: 'watch', iface: iface, inst: String(inst), fields: names, cids: cids, opts: opts || null };
            return subscribe(m, (v, r) => ({ kind: 'watch', id: v && v.sid, cids: cidList, error: (v && v.error) || null, reg: r, released: false }));
        },
        // resolves a handle {kind: 'proxy', id: pid, pid}; the proxy is made at the start or the restart
        proxy(iface, inst) {
            const pid = ++seq;
            const m = { op: 'proxy', pid: pid, iface: iface, inst: String(inst) };
            return subscribe(m, (v, r) => ({ kind: 'proxy', id: pid, pid: pid, reg: r, released: false }));
        },
        // resolves a handle {kind: 'on', cid, pid}
        on(p, name, fn) {
            const cid = ++seq;
            cbs.set(cid, fn);
            const m = { op: 'on', pid: p.pid, name: name, cid: cid };
            return subscribe(m, (v, r) => ({ kind: 'on', cid: cid, pid: p.pid, reg: r, released: false }));
        },
        // 0.1.63: ends one subscription (a handle from watch, proxy or on). The callbacks stop at once; a watch or a proxy is
        // shut down in the child. Resolves true when it is done (or the child is down: then nothing is left to end), false
        // when the child did not finish it: the handle is kept by the caller, and a second call tries again.
        release(h) {
            if (!h || h.released) return Promise.resolve(true);
            if (h.reg) {
                const i = regs.indexOf(h.reg);
                if (i >= 0) regs.splice(i, 1);
                clearTimeout(h.reg.timer);
                const d = h.reg.done;
                h.reg.done = null;
                if (d) d({ error: 'released' });
            }
            if (h.cids) h.cids.forEach((cid) => cbs.delete(cid));
            if (h.kind === 'on') { cbs.delete(h.cid); h.released = true; return Promise.resolve(true); }
            if (!ready || !child || h.id === undefined) { h.released = true; return Promise.resolve(true); }
            return send({ op: 'release', kind: h.kind, id: h.id }).then((v) => {
                if (v && v.released) { h.released = true; return true; }
                log('signal release ' + h.kind + ' not done: ' + ((v && v.error) || '?'));
                return false;
            }, (e) => { log('signal release ' + h.kind + ' failed: ' + e.message); return false; });
        },
        // a call is not kept: while the child is down it fails
        call(p, method, args, timeoutMs) {
            return send({ op: 'call', pid: p.pid, method: method, args: args || {}, timeout: timeoutMs || 5000 });
        },
        _childPid: () => (child ? child.pid : null),
        _stop() { stopped = true; if (child) child.kill(); },
    };
}

// one child per daemon process: the start is retried, the bridge is not
let shared = null;
function sharedBridge(opts) {
    if (!shared) shared = createBridge(opts);
    return shared;
}

module.exports = { createBridge, sharedBridge };
