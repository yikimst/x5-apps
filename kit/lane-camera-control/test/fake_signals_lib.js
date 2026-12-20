'use strict';
// a stand-in for runtime/signals.js: the same surface, events without SOME/IP
module.exports = {
    watch(iface, inst, fields) { Object.keys(fields).forEach((n) => setTimeout(() => fields[n]({ field: n }), 5)); return Promise.resolve({ error: null }); },
    proxy(iface, inst) { return Promise.resolve({ iface: iface, inst: inst }); },
    on(p, name, fn) { setTimeout(() => fn({ event: name }), 5); return Promise.resolve(); },
    call(p, method, args) { return Promise.resolve({ method: method, args: args }); },
    hasNative: () => true,
    someipLoadError: () => null,
};
