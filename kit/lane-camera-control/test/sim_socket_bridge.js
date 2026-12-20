'use strict';
// The sockets as the car runs them, except the car: the UI app's socket to the daemon, and the daemon's pipe to the
// signal child (a child on this node stands for the car's /usr/bin/node). Stub addon, fake signal library.
const path = require('path');
const fs = require('fs');
const net = require('net');
const os = require('os');
process.env.LANE_CAMERA_CONTROL_SIGNAL_NODE = process.execPath;   // the child's node (the car: /usr/bin/node)
const { createDaemon } = require(path.join(__dirname, '..', 'daemon.js'));

let fails = 0;
function check(name, ok, info) { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(info))); if (!ok) fails++; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const nat = { started: false, calls: [] };
const native = {
    init() { if (nat.started) throw new Error('init: already started'); nat.started = true; nat.calls.push('init'); return true; },
    onWarn() {}, onStatus() {},
    setOptions() {}, setCheck() {}, setSpeed() {},
    setModel() { return nat.started; },
    stop() { nat.started = false; nat.calls.push('stop'); },
};

function client(sockPath) {
    const got = [];
    const sock = net.connect(sockPath);
    let buf = '';
    sock.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
    });
    const ready = new Promise((r, j) => { sock.on('connect', r); sock.on('error', j); });
    return { got, sock, ready, send: (m) => sock.write(J(m) + '\n') };
}

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sockb-'));
    const sock = path.join(dir, 'ui.sock');
    const settingsPath = path.join(dir, 'settings.json');
    const logs = [];
    const d = createDaemon({
        socketPath: sock, native, settingsPath, modelRoot: dir,
        signalsPath: path.join(__dirname, 'fake_signals_lib.js'),
        log: (t) => logs.push(String(t)),
    });
    const ui = client(sock);
    await ui.ready;
    await sleep(100);

    const snap = { speedThreshold: 40, gateLane: true, warnSound: true, gongSound: 'CWA', sampleFps: 3, detectRuntime: 'ov-int8', clearModel: false, resetStatus: false };
    ui.send({ t: 'snapshot', settings: snap });
    await sleep(700);

    const acks = ui.got.filter((m) => m.t === 'ack');
    check('UI to daemon: the snapshot is acknowledged', acks.some((a) => a.what === 'snapshot' && a.ok === true), acks);
    check('daemon to UI: state lines arrive', ui.got.some((m) => m.t === 'state'), ui.got.map((m) => m.t));
    check('the car logic started (native init once)', nat.calls.filter((c) => c === 'init').length === 1, nat.calls);
    check('the signal child started, no start failure in the log', logs.some((l) => l.indexOf('signal child ready') >= 0) && !logs.some((l) => l.indexOf('start failed') >= 0), logs);

    // a change from the UI goes through the socket and the car logic
    ui.send({ t: 'set', key: 'speedThreshold', value: 30 });
    await sleep(100);
    check('UI to daemon: a set is acknowledged', ui.got.some((m) => m.t === 'ack' && m.key === 'speedThreshold' && m.ok === true), ui.got.filter((m) => m.t === 'ack'));

    // the child dies: the daemon keeps its socket to the UI, and the child comes back
    const n0 = ui.got.length;
    logs.length = 0;
    const childPid = require(path.join(__dirname, '..', 'signals_bridge.js')).sharedBridge({})._childPid();
    if (childPid) process.kill(childPid);
    await sleep(2600);   // the bridge waits 2 s before it starts the child again
    check('the UI socket survives a child death', ui.sock.writable && !ui.sock.destroyed, { writable: ui.sock.writable });
    check('the child is started again', logs.some((l) => l.indexOf('signal child ended') >= 0) && logs.some((l) => l.indexOf('signal child ready') >= 0), logs);
    check('the UI still gets state after the restart', ui.got.length > n0, { before: n0, now: ui.got.length });

    // a late UI client gets the daemon's state
    const late = client(sock);
    await late.ready;
    await sleep(200);
    check('a new UI client gets the state', late.got.some((m) => m.t === 'state' || m.t === 'settings'), late.got.map((m) => m.t));
    check('no start failure after the restart', !logs.some((l) => l.indexOf('start failed') >= 0), logs);

    ui.sock.destroy(); late.sock.destroy();
    require(path.join(__dirname, '..', 'signals_bridge.js')).sharedBridge({})._stop();
    await sleep(100);
    try { d.stop && d.stop(); } catch (e) { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(fails ? fails + ' FAILED' : 'all passed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL exception ' + (e && e.stack || e)); process.exit(1); });
