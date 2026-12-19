'use strict';
// The UI app's developer log (dev_log.js): the report and its redaction, the POST to a fake relay (the same request as
// rideani-d's: POST /v1/report with X-Api-Token), the relay's answers, the https-only rule, and the uplink's lease (DNS).
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const devlog = require(path.join(__dirname, '..', 'dev_log.js'));

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) passed++; else failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '\n   ' + detail));
}
const J = (x) => JSON.stringify(x);
const TOKEN = 'tok-LANE-test-9f3a';

function fakeRelay() {
  const relay = { seen: [], mode: 'ok', delayMs: 0 };
  relay.server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      relay.seen.push({ method: req.method, url: req.url, token: req.headers['x-api-token'], body: body ? JSON.parse(body) : null });
      setTimeout(() => {
        if (relay.mode === 'ok') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(J({ id: 'AB12cd' })); }
        else if (relay.mode === 'closed') { res.writeHead(410); res.end('gone'); }
        else if (relay.mode === 'busy') { res.writeHead(429); res.end('busy'); }
        else if (relay.mode === 'noid') { res.writeHead(200); res.end(J({ ok: true })); }
        else if (relay.mode === 'undef') { res.writeHead(200); res.end(J({ id: undefined })); }
        else { res.writeHead(500); res.end('boom'); }
      }, relay.delayMs);
    });
  });
  return relay;
}
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

(async () => {
  // A. the report: redacted; the two sections; the newest lines kept; the size capped
  {
    const lines = [
      'token ' + TOKEN + ' in a line',
      'contact driver@example.com about it',
      'fetch https://relay.example.org/path/x?ip=1.2.3.4&sig=abc now',
      'Authorization: Bearer abcDEF123.456-zz',
      'Cookie: SID=secretvalue; other=1',
      'access_token="ya29.secret-value-here"',
    ];
    const b = devlog.buildReport({ app: '0.1.144', service: 'lane-camera-control 0.1.30', osRelease: ['NAME="Linux"'],
      secrets: [TOKEN], sections: [{ title: 'ui app log', lines }, { title: 'lane-camera-control daemon log', lines: ['daemon line one'] }] });
    check('A: the app version and the service are in the report', b.app === '0.1.144' && b.service === 'lane-camera-control 0.1.30', J(b));
    check('A: the token value is not in the report', !b.log.includes(TOKEN), b.log);
    check('A: e-mail, URL path and query, bearer, cookie and token values are gone',
      !/driver@example\.com/.test(b.log) && !/sig=abc/.test(b.log) && !/1\.2\.3\.4/.test(b.log) && !/abcDEF123/.test(b.log) && !/secretvalue/.test(b.log) && !/ya29\.secret/.test(b.log), b.log);
    check('A: the URL keeps its host', b.log.includes('https://relay.example.org'), b.log);
    check('A: both sections are there', b.log.includes('--- ui app log') && b.log.includes('--- lane-camera-control daemon log') && b.log.includes('daemon line one'), b.log);
    const big = [];
    for (let i = 0; i < 20000; i++) big.push('line ' + i + ' ' + 'x'.repeat(40));
    const bb = devlog.buildReport({ app: 'unknown', sections: [{ title: 'ui app log', lines: big }, { title: 'daemon', lines: ['last daemon line'] }] });
    check('A: the log is capped and keeps the newest lines of each section', Buffer.byteLength(bb.log) <= devlog.REPORT_MAX + 200 && bb.log.includes('last daemon line') && bb.log.includes('line 19999'), 'bytes ' + Buffer.byteLength(bb.log));
    check('A: a bad app version becomes unknown', devlog.buildReport({ app: '../x', lines: [] }).app === 'unknown');
  }

  // B. the POST: the path, the header, the body; the relay's id is the answer
  {
    const relay = fakeRelay();
    const port = await listen(relay.server);
    const base = 'http://127.0.0.1:' + port;
    const body = devlog.buildReport({ app: '0.1.144', lines: ['one', 'two'], secrets: [TOKEN] });
    const a = devlog.answer(await devlog.postReport({ base, token: TOKEN, body }));
    check('B: POST /v1/report with the token header', relay.seen.length === 1 && relay.seen[0].method === 'POST' && relay.seen[0].url === '/v1/report' && relay.seen[0].token === TOKEN, J(relay.seen));
    check('B: the body has app, service, os and log', relay.seen[0] && relay.seen[0].body && ['app', 'service', 'os', 'log'].every((k) => k in relay.seen[0].body), J(relay.seen));
    check('B: the id from the relay is the answer', a.t === 'logs' && a.ev === 'sent' && a.id === 'AB12cd', J(a));
    relay.server.close();
  }

  // C. the answers: closed, busy, failed (500), no id, an undefined id
  {
    const relay = fakeRelay();
    const port = await listen(relay.server);
    const base = 'http://127.0.0.1:' + port;
    const body = devlog.buildReport({ app: '0.1.144', lines: [], secrets: [] });
    const got = {};
    for (const mode of ['closed', 'busy', 'fail', 'noid', 'undef']) {
      relay.mode = mode;
      got[mode] = devlog.answer(await devlog.postReport({ base, token: TOKEN, body }));
    }
    check('C: 410 is closed', got.closed.ev === 'error' && got.closed.msg === 'closed', J(got.closed));
    check('C: 429 is busy', got.busy.ev === 'error' && got.busy.msg === 'busy', J(got.busy));
    check('C: 500 is failed', got.fail.ev === 'error' && got.fail.msg === 'failed', J(got.fail));
    check('C: 200 without an id is failed', got.noid.ev === 'error' && got.noid.msg === 'failed', J(got.noid));
    check('C: 200 with an undefined id is failed (not the code "undefined")', got.undef.ev === 'error', J(got.undef));
    relay.server.close();
  }

  // D. https only (the token must not travel in clear), except to this machine
  {
    let msg = '';
    try { await devlog.postReport({ base: 'http://relay.example.org', token: TOKEN, body: {} }); } catch (e) { msg = e.message; }
    check('D: plain http to another host is refused', /https/.test(msg), 'message: ' + msg);
  }

  // E. the uplink's lease: its DNS servers; no lease, no lookup (the system resolver)
  {
    const tmp = path.join(os.tmpdir(), 'lease-test-' + process.pid + '.json');
    fs.writeFileSync(tmp, J({ ip: '10.0.0.5', dns: ['192.0.2.53', '192.0.2.54'] }));
    const lease = devlog.readLease(tmp);
    check('E: the lease gives its DNS servers', lease && lease.dns.length === 2 && lease.dns[0] === '192.0.2.53', J(lease));
    check('E: a lookup function is made from the lease', typeof devlog.leaseLookup(lease) === 'function', '');
    fs.writeFileSync(tmp, J({ ip: '10.0.0.5', dns: [] }));
    check('E: a lease without DNS servers is no lease', devlog.readLease(tmp) === null, '');
    check('E: no lease file: no lease', devlog.readLease(path.join(os.tmpdir(), 'no-such-lease.json')) === null, '');
    check('E: no lease: no lookup function', devlog.leaseLookup(null) === undefined, '');
    fs.unlinkSync(tmp);
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
