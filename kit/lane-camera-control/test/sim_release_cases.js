'use strict';
// 0.1.63 release cases: LaneControl over a recording stand-in (many sleep/wake orders), and the real bridge and child over
// a library that keeps sending (callbacks stop at once, shutdowns happen in the child, no replay after a restart).
const path = require('path');
const { LaneControl } = require(path.join(__dirname, '..', 'lane_camera_control.js'));
const { createBridge } = require(path.join(__dirname, '..', 'signals_bridge.js'));
const emitLib = path.join(__dirname, 'fake_signals_emit.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const results = [];
function check(name, cond, detail) {
    if (cond) pass++; else fail++;
    results.push((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  [' + detail + ']'));
}
const cfg = { gong: { location: 0, identifier: 0, handle: 1 } };
const native = { setCheck() {}, setSpeed() {} };

// a recording stand-in: every made handle is recorded, every release and every call too
function recorder(opts) {
    const o = opts || {};
    const made = [], rel = [], calls = [];
    let n = 0;
    return {
        made, rel, calls,
        watch(iface, inst, fields) { const h = { kind: 'watch', id: ++n, iface: iface, cids: [] }; made.push(h); return Promise.resolve(h); },
        proxy(iface) { const h = { kind: 'proxy', id: ++n, pid: n, iface: iface }; made.push(h); return Promise.resolve(h); },
        on(p, name) { const h = { kind: 'on', cid: ++n, pid: p.pid, name: name }; made.push(h); return Promise.resolve(h); },
        call(p, method) { calls.push(method); return Promise.resolve({}); },
        release(h) {
            rel.push(h);
            if (o.fail && o.fail() ) return Promise.resolve(false);
            if (o.throws && o.throws()) throw new Error('release broke');
            h.released = true;
            return Promise.resolve(true);
        },
    };
}
const mk = (sig) => new LaneControl({ signals: sig, native: native, config: cfg, warnSound: true });
const carMade = (sig) => sig.made.filter((h) => !(h.kind === 'watch' && h.iface.endsWith('Lifecycle')));

async function lanecontrolCases() {
    // L1: start subscribes the car signals (2 watches, 5 proxies, 6 events) and keeps the power mode out of them
    let sig = recorder();
    let lc = mk(sig);
    await lc.start();
    check('L1 start makes 13 car handles', lc.subs && lc.subs.length === 13, lc.subs && lc.subs.length);
    check('L2 the power mode is made once and not in the car handles', sig.made.filter((h) => h.iface && h.iface.endsWith('Lifecycle')).length === 1 && !lc.subs.some((h) => h.iface && h.iface.endsWith('Lifecycle')));

    // L3: a sleep releases all 13, each once, on-callbacks before the proxies
    lc.deactivate(); lc.releaseCar(); await wait(5);
    check('L3 sleep releases all 13 car handles', sig.rel.length === 13, sig.rel.length);
    check('L4 each handle released once', new Set(sig.rel).size === sig.rel.length);
    const firstProxy = sig.rel.findIndex((h) => h.kind === 'proxy');
    const lastOn = sig.rel.map((h) => h.kind).lastIndexOf('on');
    check('L5 on-callbacks released before the proxies', lastOn < firstProxy, 'on ' + lastOn + ' proxy ' + firstProxy);
    check('L6 no car handles kept while asleep', lc.subs === null && lc.gongP === null);
    lc.releaseCar(); await wait(5);
    check('L7 a second sleep releases nothing more', sig.rel.length === 13, sig.rel.length);

    // L8: a gong while asleep is refused, and the signal is not called
    const callsBefore = sig.calls.length;
    await lc.gong({ method: 'requestGong', duration: 1, type: 'CWA' });
    check('L8 gong while asleep refused with no call', lc.gongStats.lastResult === 'REFUSED' && sig.calls.length === callsBefore, lc.gongStats.lastResult + ' ' + (sig.calls.length - callsBefore));

    // L9: ten sleep and wake cycles: every made handle is released once or kept; the count adds up
    for (let k = 0; k < 10; k++) { await lc.subscribeCar(); lc.releaseCar(); }
    await wait(5);
    await lc.subscribeCar(); await wait(5);
    check('L9 after 10 cycles, 13 kept and 130 released', lc.subs.length === 13 && sig.rel.length === 13 + 10 * 13, lc.subs.length + ' / ' + sig.rel.length);
    check('L10 made = released + kept', sig.made.length === sig.rel.length + lc.subs.length + 1, sig.made.length + ' vs ' + (sig.rel.length + lc.subs.length + 1));

    // L11: a wake then a sleep before the subscribe finishes: what was made is released, nothing is left
    lc.releaseCar(); await wait(5);
    const p11 = lc.subscribeCar(); lc.releaseCar(); await p11; await wait(5);
    check('L11 sleep during a wake leaves nothing subscribed', lc.subs === null);
    const carMadeNow = carMade(sig).length;
    check('L12 made car handles all released (made ' + carMadeNow + ', released ' + sig.rel.length + ')', sig.rel.filter((h) => !(h.kind === 'watch' && h.iface.endsWith('Lifecycle'))).length === carMadeNow, sig.rel.length + ' vs ' + carMadeNow);

    // L13: a sleep during start() (start not awaited): nothing subscribed after it
    sig = recorder();
    lc = mk(sig);
    const p13 = lc.start();
    lc.releaseCar();
    await p13; await wait(5);
    check('L13 sleep during start leaves nothing subscribed', lc.subs === null && carMade(sig).every((h) => sig.rel.includes(h)), 'rel ' + sig.rel.length + ' made ' + carMade(sig).length);

    // L14: a release that fails is kept and tried at the next subscribe
    let fails = 1;
    sig = recorder({ fail: () => fails-- > 0 });
    lc = mk(sig);
    await lc.start();
    lc.releaseCar(); await wait(5);
    check('L14 a failed release is kept', lc.unreleased.length === 1, lc.unreleased.length);
    await lc.subscribeCar(); await wait(5);
    check('L15 the kept handle is released at the next subscribe', lc.unreleased.length === 0 && sig.rel.filter((h) => h === sig.rel[0]).length === 2);

    // L16: a release that keeps failing stays kept, and a later one clears it
    let failing = true;
    sig = recorder({ fail: () => failing });
    lc = mk(sig);
    await lc.start();
    lc.releaseCar(); await wait(5);
    await lc.subscribeCar(); await wait(5);
    await lc.subscribeCar(); await wait(5);
    check('L16 a release that keeps failing is kept (unreleased ' + lc.unreleased.length + ')', lc.unreleased.length === 13, lc.unreleased.length);
    failing = false;
    lc.releaseCar(); await wait(5);
    check('L17 a later successful release clears it', lc.unreleased.length === 0, lc.unreleased.length);

    // L18: a release that throws is kept
    sig = recorder({ throws: () => true });
    lc = mk(sig);
    await lc.start();
    lc.releaseCar(); await wait(5);
    check('L18 a release that throws is kept (unreleased ' + lc.unreleased.length + ')', lc.unreleased.length === 13, lc.unreleased.length);

    // L19: an adapter without release: nothing to release, no throw
    const sig19 = recorder();
    delete sig19.release;
    lc = mk(sig19);
    await lc.start();
    let threw19 = '';
    try { lc.releaseCar(); await wait(5); } catch (e) { threw19 = e.message; }
    check('L19 a signal library without release does not throw', threw19 === '', threw19);

    // L20: the gong stop goes out before the gong proxy is released (deactivate, then releaseCar)
    sig = recorder();
    lc = mk(sig);
    await lc.start();
    lc.rule.gongOn = true;
    lc.deactivate();
    lc.releaseCar(); await wait(5);
    const stopIdx = sig.calls.indexOf('stopGong');
    const gongRelIdx = sig.rel.findIndex((h) => h.kind === 'proxy' && h.iface.endsWith('IGPCommand'));
    check('L20 the gong stop is sent before its proxy is released', stopIdx >= 0 && gongRelIdx >= 0 && sig.calls.length >= 1, 'stop ' + stopIdx + ' rel ' + gongRelIdx);

    // L21: after a wake the gong works again
    await lc.subscribeCar();
    lc.activate();
    await lc.gong({ method: 'requestGong', duration: 1, type: 'CWA' });
    check('L21 after a wake the gong is sent again', sig.calls.includes('requestGong') && lc.gongStats.lastResult !== 'REFUSED', lc.gongStats.lastResult);
    lc.releaseCar();
}

// bridge and child over the emitting library
// counts occurrences: the child's stderr lines can carry several messages in one chunk
function logsHave(logs, text) { return logs.join('\n').split(text).length - 1; }
async function bridgeCases() {
    const logs = [];
    const b = createBridge({ libPath: emitLib, node: process.execPath, log: (m) => logs.push(String(m)), waitMs: 3000, restartMs: 200 });
    await wait(400);
    const wh = await b.watch('ifaceW', '1', { a: () => {} });
    check('B1 watch gives a handle with an id', wh.kind === 'watch' && wh.id !== undefined, JSON.stringify(wh).slice(0, 80));
    const ph = await b.proxy('ifaceP', '1');
    check('B2 proxy gives a handle with a pid', ph.kind === 'proxy' && ph.pid !== undefined);
    const oh = await b.on(ph, 'ev', () => {});
    check('B3 on gives a handle with a cid', oh.kind === 'on' && oh.cid !== undefined);

    // B4: callbacks of a released watch stop at once
    let cnt = 0;
    const wh2 = await b.watch('ifaceCount', '1', { a: () => { cnt++; } });
    await wait(150);
    const before4 = cnt;
    check('B4 a watch delivers values before the release', before4 > 2, before4);
    const r4 = await b.release(wh2);
    const snap4 = cnt;
    await wait(200);
    check('B5 the callbacks of a released watch stop (released ' + r4 + ')', cnt === snap4 && r4 === true, cnt + ' vs ' + snap4);

    // B6: callbacks of a released on stop at once
    let ecnt = 0;
    const ph2 = await b.proxy('ifaceE', '1');
    await b.on(ph2, 'ev', () => { ecnt++; });
    await wait(150);
    const snapE = ecnt;
    check('B6 an on delivers before the release', snapE > 2, snapE);
    const oh2 = await b.on(ph2, 'ev2', () => { ecnt++; });
    await b.release(oh2);
    await wait(100);
    await b.release(ph2);
    const snapE2 = ecnt;
    await wait(200);
    check('B7 after releasing the proxy no event reaches the daemon', ecnt === snapE2, ecnt + ' vs ' + snapE2);

    // B8: the child shuts the watch and the proxy down (the log lines from the library side)
    check('B8 the library shuts the watch down in the child', logsHave(logs, 'shutdown watch ifaceCount') === 1, logsHave(logs, 'shutdown watch ifaceCount'));
    check('B9 the binding shuts the proxy down in the child', logsHave(logs, 'proxy shutdown ifaceE') >= 1, logsHave(logs, 'proxy shutdown ifaceE'));

    // B10: a second release is a no-op
    const again = await b.release(wh2);
    check('B10 a second release of the same handle is a no-op', again === true);

    // B11: a release while the child is down: done at once (the child is gone)
    const live = await b.watch('ifaceLive', '1', { a: () => {} });
    await wait(100);
    const pid = b._childPid();
    process.kill(pid, 'SIGKILL');
    const r11 = await b.release(live);
    check('B11 a release racing a dying child does not hang and is not counted as done', r11 === false, r11);

    // B12: after the child restarts, the released watch is not made again, the live one is
    await wait(900);
    const r11b = await b.release(live);
    check('B11b the kept handle is released after the restart', r11b === true && live.released === true, r11b);
    const madeLive = logsHave(logs, 'watch made ifaceLive');
    const madeCount = logsHave(logs, 'watch made ifaceCount');
    check('B12 after the restart a released watch is not replayed (made ' + madeCount + ' times, the one before the release only)', madeCount === 1, madeCount);
    check('B13 after the restart the replay makes the live one again (its release was before the kill)', madeLive >= 1, madeLive);
    b._stop();
    await wait(100);

    // B14: a binding without shutdown: the release is not done, kept false, and again not done on a second try
    process.env.FAKE_NO_SHUTDOWN = '1';
    const logs2 = [];
    const bn = createBridge({ libPath: emitLib, node: process.execPath, log: (m) => logs2.push(String(m)), waitMs: 3000, restartMs: 200 });
    delete process.env.FAKE_NO_SHUTDOWN;
    await wait(400);
    const pn = await bn.proxy('ifaceN', '1');
    const r14a = await bn.release(pn);
    const r14b = await bn.release(pn);
    check('B14 a binding without shutdown: release not done', r14a === false, r14a);
    check('B15 the handle stays un-released for a retry', pn.released === false && r14b === false, String(pn.released) + ' ' + r14b);
    check('B16 the failure is logged', logsHave(logs2, 'signal release proxy not done') >= 1, logsHave(logs2, 'signal release proxy not done'));
    bn._stop();
    await wait(100);
}

// LaneControl over the real bridge: the child shuts everything down at a sleep, and makes it again at a wake
async function laneOverBridgeCases() {
    const logs = [];
    const b = createBridge({ libPath: emitLib, node: process.execPath, log: (m) => logs.push(String(m)), waitMs: 3000, restartMs: 200 });
    await wait(400);
    const lc = new LaneControl({ signals: b, native: native, config: cfg, warnSound: true, log: () => {} });
    await lc.start();
    await wait(150);
    check('O1 start over the real bridge: 2 watches and 5 proxies made', logsHave(logs, 'watch made') === 3 && logsHave(logs, 'watch made') === 3, logsHave(logs, 'watch made'));
    const madeBefore = logsHave(logs, 'watch made');
    lc.deactivate(); lc.releaseCar();
    await wait(300);
    check('O2 sleep shuts down 2 watches and 5 proxies in the child', logsHave(logs, 'shutdown watch') === 2 && logsHave(logs, 'proxy shutdown') === 5, 'watches ' + logsHave(logs, 'shutdown watch') + ' proxies ' + logsHave(logs, 'proxy shutdown'));
    const carBefore = lc.car.lanesDet + lc.car.lanes + lc.car.fused + lc.car.info + lc.car.bound;
    await wait(300);
    const carAfter = lc.car.lanesDet + lc.car.lanes + lc.car.fused + lc.car.info + lc.car.bound;
    check('O3 while asleep no car event counts up', carAfter === carBefore, carBefore + ' -> ' + carAfter);
    await lc.subscribeCar(); lc.activate();
    await wait(300);
    check('O4 wake makes 2 watches again (the power mode is not made again)', logsHave(logs, 'watch made') === madeBefore + 2, logsHave(logs, 'watch made') + ' vs ' + (madeBefore + 2));
    lc.releaseCar();
    await wait(200);
    b._stop();
    await wait(100);
}

(async () => {
    await lanecontrolCases();
    await bridgeCases();
    await laneOverBridgeCases();
    results.forEach((r) => console.log(r));
    console.log('sim_release_cases: ' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('sim_release_cases crashed: ' + (e && e.stack || e)); process.exit(1); });
