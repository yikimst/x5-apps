'use strict';
// 0.1.138: the UI app's link to the lane-camera-control daemon: a unix socket, one JSON object per line (lane-camera-control ui_link.js).
// The daemon sends state, log and heartbeat; the UI sends the settings (snapshot on connect, set on each change).
// The UI reads no car signal. When the socket is down it retries; nothing is sent while it is down.
const net = require('net');

function createLink(opts) {
  const sockPath = opts.socketPath;
  const onMessage = opts.onMessage || (() => {});
  const onUp = opts.onUp || (() => {});
  const onDown = opts.onDown || (() => {});
  const connect = opts.connect || ((p) => net.connect(p));
  const retryMs = opts.retryMs || 1000;
  const setT = opts.setTimeoutFn || setTimeout;
  let sock = null;
  let buf = '';
  let up = false;
  let retryPending = false;
  let stopped = false;

  function open() {
    if (stopped) return;
    const s = connect(sockPath);
    sock = s;
    s.on('connect', () => { up = true; onUp(); });
    s.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (e) { continue; }   // a line that is not JSON is skipped
        onMessage(msg);
      }
    });
    const gone = () => {
      if (sock !== s) return;   // the 'error' and 'close' of one socket: handled once
      sock = null;
      buf = '';
      if (up) { up = false; onDown(); }
      retry();
    };
    s.on('error', gone);
    s.on('close', gone);
  }

  function retry() {
    if (stopped || retryPending) return;
    retryPending = true;
    setT(() => { retryPending = false; open(); }, retryMs);
  }

  // true when the line was written; false while the socket is down (the caller keeps its own copy)
  function send(msg) {
    if (!sock || !up) return false;
    try { sock.write(JSON.stringify(msg) + '\n'); return true; } catch (e) { return false; }
  }

  open();
  return {
    send,
    isUp: () => up,
    close() {
      stopped = true;
      if (sock) sock.destroy();
    },
  };
}

module.exports = { createLink };
