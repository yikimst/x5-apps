'use strict';
// 0.1.11: PrepareForSleep from systemd-logind (system D-Bus): true before the suspend, false after the resume.
// Read with dbus-monitor (a child process), so no D-Bus library is needed. When dbus-monitor ends or cannot start,
// it is started again after restartMs.

const MATCH = "type='signal',interface='org.freedesktop.login1.Manager',member='PrepareForSleep'";

// One line of dbus-monitor output at a time. The signal line names the member; the value is on the next line, as
// "   boolean true" or "   boolean false". onValue(true | false) is called with the value.
function createParser(onValue) {
  let want = false;
  return (line) => {
    if (line.indexOf('member=PrepareForSleep') >= 0) { want = true; return; }
    if (!want) return;
    const m = /^\s*boolean\s+(true|false)\s*$/.exec(line);
    want = false;
    if (m) onValue(m[1] === 'true');
  };
}

// The watcher. onSleep and onWake are called on the Node thread. Returns { stop() }.
function watchSleep(opts) {
  const log = opts.log || (() => {});
  const spawn = opts.spawn || require('child_process').spawn;
  const setTimer = opts.setTimeoutFn || setTimeout;
  const restartMs = opts.restartMs || 2000;
  let child = null;
  let stopped = false;
  let retryPending = false;

  function retry() {
    if (stopped || retryPending) return;
    retryPending = true;
    child = null;
    setTimer(() => { retryPending = false; run(); }, restartMs);
  }

  function run() {
    if (stopped) return;
    const parse = createParser((sleeping) => (sleeping ? opts.onSleep() : opts.onWake()));
    let buf = '';
    let c;
    try {
      c = spawn('dbus-monitor', ['--system', MATCH]);
    } catch (e) {
      log('sleep watch: dbus-monitor not started: ' + e.message);
      retry();
      return;
    }
    child = c;
    c.stderr.on('data', () => {});   // 0.1.42: read, so a full pipe never blocks dbus-monitor
    c.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { parse(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    c.on('error', (e) => { log('sleep watch: dbus-monitor error: ' + e.message); retry(); });
    c.on('exit', (code) => { log('sleep watch: dbus-monitor ended (' + code + '), started again'); retry(); });
  }

  run();
  return {
    stop() {
      stopped = true;
      if (child) child.kill();
    },
  };
}

module.exports = { MATCH, createParser, watchSleep };
