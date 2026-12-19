'use strict';
// The link between the daemon and the UI app: a unix socket, one JSON object per line.
// Daemon -> UI: {t:'state', receive, side, speed, warn, gongOn} (on change), {t:'hb', seq} (every 1 s while a UI is
//               connected), {t:'log', text}, {t:'ack', what, ok, key?}, {t:'error', text}
// UI -> daemon: {t:'snapshot', settings:{...}} (all settings, first), {t:'set', key, value} (each change)
//
// The daemon never waits for a UI app and never drops it for being slow. The UI app may be in the background and
// not read for a long time: then the daemon keeps only the newest state, and at most MAX_PENDING_LOGS log lines
// (the oldest go first, with a count). Memory stays bounded, the car logic is never blocked.
const net = require('net');
const fs = require('fs');

const MAX_PENDING_LOGS = 500;          // log lines kept for a UI that does not read
const HIGH_WATER = 64 * 1024;          // bytes queued in the socket before a UI client is written to later
const HEARTBEAT_MS = 1000;             // a heartbeat while a UI app is connected

function serve(opts) {
  const clients = new Set();
  let lastState = null;
  let seq = 0;
  let hb = null;

  function writeLine(c, msg) {
    try { c.sock.write(JSON.stringify(msg) + '\n'); } catch (e) { /* the client is gone: its close event removes it */ }
  }

  // writes what is pending for this client, while the socket can take it; the rest waits for 'drain'
  function flush(c) {
    if (c.dead || paused) return;   // 0.1.14: nothing is written during a sleep (the queue waits)
    while (c.state || c.logs.length || c.dropped > 0) {
      if (c.sock.writableLength > HIGH_WATER) {
        if (!c.waiting) { c.waiting = true; c.sock.once('drain', () => { c.waiting = false; flush(c); }); }
        return;
      }
      if (c.dropped > 0) {   // the count of lines dropped since the last notice: written before the lines that follow
        const n = c.dropped;
        c.dropped = 0;
        writeLine(c, { t: 'log', text: 'daemon: ' + n + ' log lines dropped (the UI was not reading)' });
      } else if (c.state) { writeLine(c, c.state); c.state = null; }
      else writeLine(c, c.logs.shift());
    }
  }

  function reply(c, line) {
    let msg;
    try { msg = JSON.parse(line); } catch (e) { return writeLine(c, { t: 'error', text: 'not JSON' }); }
    if (msg.t === 'snapshot') {
      const ok = opts.onSnapshot(msg.settings);
      return writeLine(c, { t: 'ack', what: 'snapshot', ok: !!ok });
    }
    if (msg.t === 'set') {
      const ok = opts.onSet(msg.key, msg.value);
      return writeLine(c, { t: 'ack', what: 'set', key: msg.key, ok: !!ok });
    }
    writeLine(c, { t: 'error', text: 'unknown message ' + msg.t });
  }

  // 0.1.13/0.1.14: paused during a sleep: no timer, no write, no read (the UI's lines wait in the socket)
  let paused = false;
  function startHeartbeat() {
    if (hb || paused) return;
    hb = setInterval(() => { seq++; send({ t: 'hb', seq }); }, HEARTBEAT_MS);
  }
  function stopHeartbeat() {
    if (hb && clients.size === 0) { clearInterval(hb); hb = null; }
  }

  const server = net.createServer((sock) => {
    const c = { sock, state: null, logs: [], dropped: 0, waiting: false, dead: false };
    clients.add(c);
    if (lastState) c.state = lastState;
    if (paused) sock.pause();
    flush(c);
    startHeartbeat();
    let buf = '';
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim()) reply(c, line);
      }
    });
    const drop = () => { c.dead = true; clients.delete(c); stopHeartbeat(); };
    sock.on('close', drop);
    sock.on('error', drop);
  });

  if (fs.existsSync(opts.socketPath)) fs.unlinkSync(opts.socketPath);
  server.listen(opts.socketPath, () => {
    // 0.1.16: the UI app (an OAP app process) connects to it: 0660, as the sidecar's sockets
    try { fs.chmodSync(opts.socketPath, 0o660); } catch (e) { /* the socket stays as the system made it */ }
    // 0.1.32: the daemon runs as root, so the socket is root's group; the UI app (an OAP app process) is only in tm_oap_app
    // (the sidecar's socket had SocketGroup=tm_oap_app). Without this the app cannot connect and shows "not connected".
    const gid = groupGid(opts.socketGroup || 'tm_oap_app');
    if (gid === null) console.log('ui_link: group tm_oap_app not found; the socket stays in its own group');
    else { try { fs.chownSync(opts.socketPath, -1, gid); } catch (e) { console.log('ui_link: chown failed: ' + e.message); } }
  });

  function send(msg) {
    if (msg.t === 'state') lastState = msg;
    for (const c of clients) {
      if (msg.t === 'state') c.state = msg;   // the newest state replaces the one not yet written
      else if (msg.t === 'log') {
        if (c.logs.length >= MAX_PENDING_LOGS) { c.logs.shift(); c.dropped++; }   // the oldest goes; the count is kept
        c.logs.push(msg);
      } else c.logs.push(msg);
      flush(c);
    }
  }

  return {
    send,
    clientCount: () => clients.size,
    // 0.1.14: no traffic in either direction until resume()
    pause() {
      paused = true;
      if (hb) clearInterval(hb);
      hb = null;
      for (const c of clients) c.sock.pause();
    },
    resume() {
      paused = false;
      for (const c of clients) { c.sock.resume(); flush(c); }
      if (clients.size > 0) startHeartbeat();
    },
    isPaused: () => paused,
    // the most log lines waiting for the UI app (the bound the daemon keeps)
    pending: () => { let n = 0; for (const c of clients) n = Math.max(n, c.logs.length); return n; },
    close() {
      if (hb) clearInterval(hb);
      hb = null;
      for (const c of clients) c.sock.destroy();
      clients.clear();
      server.close();
    },
  };
}


// 0.1.32: the numeric id of a group name, from a group file (default /etc/group). null when it is not there.
function groupGid(name, file) {
  let text;
  try { text = fs.readFileSync(file || '/etc/group', 'utf8'); } catch (e) { return null; }
  for (const line of text.split('\n')) {
    const f = line.split(':');
    if (f[0] === name && f.length >= 3 && /^\d+$/.test(f[2])) return Number(f[2]);
  }
  return null;
}

module.exports = { serve, groupGid, MAX_PENDING_LOGS, HIGH_WATER, HEARTBEAT_MS };
