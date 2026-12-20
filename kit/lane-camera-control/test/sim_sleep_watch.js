'use strict';
// PrepareForSleep: the dbus-monitor parser and the watcher (fake child process, fake timer). No D-Bus needed.
const { EventEmitter } = require('events');
const { createParser, watchSleep, MATCH } = require('../sleep_watch.js');

let failed = 0;
function check(name, ok, detail) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + (detail || ''))); }

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();   // the daemon reads dbus-monitor's stderr too (0.1.42)
  c.kill = () => { c.killed = true; };
  return c;
}

const sig = 'signal time=1 sender=:1.5 path=/org/freedesktop/login1 interface=org.freedesktop.login1.Manager member=PrepareForSleep';
{
  const seen = [];
  const p = createParser((v) => seen.push(v));
  p(sig); p('   boolean true');
  p('signal time=2 sender=:1.5 member=PrepareForSleep'); p('   boolean false');
  p('signal time=3 sender=:1.9 member=Other'); p('   boolean true');
  p('   string "x"');
  check('parser reads true then false, and ignores other members', JSON.stringify(seen) === '[true,false]', JSON.stringify(seen));
}
{
  const seen = [];
  const p = createParser((v) => seen.push(v));
  p(sig); p('   string "garbage"'); p('   boolean true');
  check('a PrepareForSleep line without a boolean is skipped', JSON.stringify(seen) === '[]', JSON.stringify(seen));
}
check('the match rule names PrepareForSleep on logind', MATCH.indexOf('login1.Manager') > 0 && MATCH.indexOf('PrepareForSleep') > 0);

{   // the watcher: output is split across chunks; the values reach onSleep / onWake
  const monitor = fakeChild();
  const spawned = [];
  const timers = [];
  const events = [];
  const w = watchSleep({
    onSleep: () => events.push('sleep'), onWake: () => events.push('wake'),
    spawn: (cmd, args) => { spawned.push([cmd, args]); return monitor; },
    setTimeoutFn: (fn, ms) => { timers.push([fn, ms]); },
  });
  check('dbus-monitor is started with the system bus and the match', spawned.length === 1 && spawned[0][0] === 'dbus-monitor' && spawned[0][1][0] === '--system' && spawned[0][1][1] === MATCH);
  monitor.stdout.emit('data', sig.slice(0, 30));
  monitor.stdout.emit('data', sig.slice(30) + '\n   boolean tr');
  monitor.stdout.emit('data', 'ue\n');
  monitor.stdout.emit('data', sig + '\n   boolean false\n');
  check('the chunks give sleep then wake', JSON.stringify(events) === '["sleep","wake"]', JSON.stringify(events));
  monitor.emit('exit', 1);
  check('a dropped dbus-monitor is started again after 2 s', timers.length === 1 && timers[0][1] === 2000 && spawned.length === 1);
  timers[0][0]();
  check('the restart spawns dbus-monitor again', spawned.length === 2);
  w.stop();
  check('stop kills the child', monitor.killed === true);
}
{   // dbus-monitor missing: the error is logged and the start is retried, no crash
  const logs = [];
  const timers = [];
  let calls = 0;
  const w = watchSleep({
    onSleep: () => {}, onWake: () => {}, log: (m) => logs.push(m),
    spawn: () => { calls++; throw new Error('spawn dbus-monitor ENOENT'); },
    setTimeoutFn: (fn, ms) => { timers.push([fn, ms]); },
  });
  check('a missing dbus-monitor is logged and retried', logs.length === 1 && timers.length === 1 && calls === 1, JSON.stringify(logs));
  w.stop();
}

console.log(failed === 0 ? 'ALL PASS' : failed + ' FAILED');
process.exit(failed === 0 ? 0 : 1);
