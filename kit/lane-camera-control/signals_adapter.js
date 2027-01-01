'use strict';
// Adapter: lane-camera-control's signal interface on top of the car's signal library (kit/runtime/signals.js).
// The library path is given by the caller (on the car it is the runtime's signals.js), and the interfaces
// must be listed in the app manifest "signals" so the installer generates their SOME/IP configs.
// The adapter only renames the calls; the library keeps the SOME/IP details.

function createSignalsAdapter(lib, log) {
  const L = log || (() => {});
  if (lib.someipLoadError && lib.someipLoadError()) L('someip load failed: ' + lib.someipLoadError());
  return {
    watch: (iface, inst, fields, opts) => lib.watch(iface, inst, fields, { warn: (m) => L('signals warn ' + m), info: (m) => L(m) }, opts),
    proxy: (iface, inst) => lib.proxy(iface, inst),
    on: (p, ev, fn) => lib.on(p, ev, fn, { warn: (m) => L('signals warn ' + m), info: (m) => L(m) }),
    call: (p, method, args, timeoutMs) => lib.call(p, method, args, timeoutMs),
    release: (h) => (lib.release ? lib.release(h) : Promise.resolve(true)),   // 0.1.63
  };
}

module.exports = { createSignalsAdapter };
