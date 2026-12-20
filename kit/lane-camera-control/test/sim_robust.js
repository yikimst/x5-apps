'use strict';
// failures that must not end the daemon: a child that dies while the daemon writes to it, and a child that cannot start
const path = require('path');
const { createBridge } = require('../signals_bridge.js');
let fails = 0;
function check(name, ok, info) { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(info))); if (!ok) fails++; }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const crashes = [];
process.on('uncaughtException', (e) => { crashes.push('uncaught: ' + (e && e.message)); });

(async () => {
    // 1. the child dies, and the daemon writes to it at once (before the close event)
    const b = createBridge({ node: process.execPath, libPath: path.join(__dirname, 'fake_signals_lib.js'), restartMs: 100, log: () => {} });
    await wait(300);
    const big = 'x'.repeat(200000);
    for (let round = 0; round < 3; round++) {
        const pid = b._childPid();
        if (pid) process.kill(pid, 'SIGKILL');
        for (let i = 0; i < 50; i++) b.call({ pid: 1 }, 'm', { big: big }, 100).catch(() => {});
        await wait(20);
    }
    await wait(400);
    check('a write to a dying child does not end the daemon', crashes.length === 0, crashes);
    b._stop();
    await wait(50);

    // 2. the node binary cannot be started
    const logs = [];
    const c = createBridge({ node: '/nonexistent/node-binary', libPath: path.join(__dirname, 'fake_signals_lib.js'), restartMs: 100, log: (t) => logs.push(String(t)) });
    await wait(200);
    const r = await c.watch('de.x.W', '1', {}).catch((e) => ({ error: e.message }));
    check('a missing node binary is reported, not thrown', logs.some((l) => l.indexOf('cannot start') >= 0) && crashes.length === 0, { logs, crashes });
    c._stop();
    await wait(50);
    console.log(fails ? fails + ' FAILED' : 'all passed');
    process.exit(fails ? 1 : 0);
})();
