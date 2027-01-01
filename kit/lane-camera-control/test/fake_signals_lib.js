'use strict';
// a stand-in for runtime/signals.js: the same surface, events without SOME/IP
module.exports = {
    watch(iface, inst, fields) {
        Object.keys(fields).forEach((n) => setTimeout(() => fields[n]({ field: n }), 5));
        const proxy = { shutdown: () => Promise.resolve() };
        return Promise.resolve({ error: null, proxy: proxy, shutdown: () => Promise.resolve() });
    },
    proxy(iface, inst) { return Promise.resolve({ iface: iface, inst: inst, shutdown: () => Promise.resolve() }); },
    on(p, name, fn) { setTimeout(() => fn({ event: name }), 5); return Promise.resolve(); },
    call(p, method, args) { return Promise.resolve({ method: method, args: args }); },
    hasNative: () => true,
    someipLoadError: () => null,
};
