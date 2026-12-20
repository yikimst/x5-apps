'use strict';
/**
 * signals_bridge.js (0.1.39): the daemon's side of the signal library. The library runs in a child process on the car's
 * /usr/bin/node (signals_child.js). This keeps the interface the daemon uses (watch, proxy, on, call), and every
 * subscription, so a child that dies is started again and its subscriptions are sent again.
 *
 * Calls made while the child is down fail (proxy and watch report the error; a watch is sent again after the restart).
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
    let child = null, ready = false, stopped = false, seq = 0;
    const pending = new Map();   // rid -> {resolve, reject, t}
    const cbs = new Map();       // cid -> fn
    const regs = [];             // subscriptions sent again after a restart: {m}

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

    // one at a time, in the order they were made: an 'on' must come after the proxy it is for
    function replay() {
        regs.reduce((chain, r) => chain.then(() =>
            send(Object.assign({}, r.m)).then(null, (e) => log('signal child: ' + r.m.op + ' not sent again: ' + e.message))),
        Promise.resolve());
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
        // fields: {name: fn(value)}; resolves {error} as the library's watch does, and never rejects
        watch(iface, inst, fields) {
            const names = Object.keys(fields || {});
            const cids = {};
            names.forEach((n) => { const cid = ++seq; cids[n] = cid; cbs.set(cid, fields[n]); });
            const m = { op: 'watch', iface: iface, inst: String(inst), fields: names, cids: cids };
            regs.push({ m: m });
            return send(Object.assign({}, m)).then(
                (r) => ({ error: (r && r.error) || null }),
                (e) => ({ error: e.message }));
        },
        // resolves {pid}; a proxy whose child is down is still returned, and it is made again at the restart
        proxy(iface, inst) {
            const pid = ++seq;
            const m = { op: 'proxy', pid: pid, iface: iface, inst: String(inst) };
            regs.push({ m: m });
            return send(Object.assign({}, m)).then(() => ({ pid: pid }), (e) => { log('proxy ' + iface + ': ' + e.message); return { pid: pid }; });
        },
        on(p, name, fn) {
            const cid = ++seq;
            cbs.set(cid, fn);
            const m = { op: 'on', pid: p.pid, name: name, cid: cid };
            regs.push({ m: m });
            return send(Object.assign({}, m)).then(() => null, (e) => { log('on ' + name + ': ' + e.message); return null; });
        },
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
