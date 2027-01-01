'use strict';
// a stand-in for runtime/signals.js that keeps sending values (every 20 ms) and logs what is made and shut down.
// FAKE_NO_SHUTDOWN=1 (set in the environment before the child starts): the proxies have no shutdown (a binding that cannot end one).
const noShutdown = !!process.env.FAKE_NO_SHUTDOWN;
const every = 20;
module.exports = {
    watch(iface, inst, fields, logger) {
        const timers = [];
        Object.keys(fields).forEach((n) => timers.push(setInterval(() => fields[n]({ field: n, iface: iface }), every)));
        logger.info('watch made ' + iface);
        const proxy = noShutdown ? {} : { shutdown: () => Promise.resolve() };
        return Promise.resolve({ error: null, proxy: proxy, shutdown: () => { timers.forEach(clearInterval); logger.info('shutdown watch ' + iface); return Promise.resolve(); } });
    },
    proxy(iface, inst) {
        const p = { iface: iface, inst: inst, timers: [] };
        if (!noShutdown) p.shutdown = () => { p.timers.forEach(clearInterval); p.timers = []; console.log('proxy shutdown ' + iface); return Promise.resolve(); };
        return Promise.resolve(p);
    },
    on(p, name, fn) { p.timers.push(setInterval(() => fn({ event: name, iface: p.iface }), every)); return Promise.resolve(); },
    call(p, method) { return Promise.resolve({ method: method }); },
    hasNative: () => true,
    someipLoadError: () => null,
};
