'use strict';
// 0.1.144: the developer log, sent by the UI app (moved from the daemon). The UI app's recent log and the daemon's
// (sent by the daemon over the socket) are redacted and posted to the relay rideani-d uses (POST {server}/v1/report with
// the X-Api-Token header; the body {app, service, os, log}). The reply's id is the code the developer looks up. The
// answers are rideani-d's: 200 with an id, 410 closed, 429 busy, anything else failed. The DNS is the uplink's (lease).
const https = require('https');
const { URL } = require('url');   // 0.1.149: the car's JS runtime has no global URL (the report said bad report server)
const http = require('http');
const fs = require('fs');
const dns = require('dns');

const VERSION = '0.1.144';
const REPORT_MAX = 200 * 1024;   // bytes of the log in one report (the newest lines are kept)
const OS_MAX = 2048;             // bytes of the os-release lines
const TIMEOUT_MS = 15000;

// what must not leave the car: the token and the other secrets the daemon knows, tokens and cookies, e-mails, URLs
// (scheme and host only). The same kinds of rule as rideani-d's redactLog.
function redact(text, secrets) {
  let s = String(text);
  const known = (secrets || []).filter((x) => typeof x === 'string' && x.length >= 6).sort((a, b) => b.length - a.length);
  for (const x of known) s = s.split(x).join('[secret]');
  s = s.replace(/\b(Bearer|OAuth)\s+[\w.~+\/-]+=*/gi, '$1 [secret]')
    .replace(/\b((?:access_token|refresh_token|client_secret|id_token|api[_-]?key|token|password)["']?\s*[:=]\s*["']?)[^"'&\s,;}]+/gi, '$1[secret]')
    .replace(/\b(Set-Cookie|Cookie)\b\s*[:=].*/gi, '$1: [secret]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]');
  s = s.replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\/\s"'<>@]*@)?([^\/\s"'<>?#]+)[^\s"'<>]*/gi, '$1$2');
  return s;
}

// the newest lines whose total size fits in max bytes (oldest dropped first)
function lastBytes(lines, max) {
  const out = [];
  let n = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    n += Buffer.byteLength(lines[i]) + 1;
    if (n > max) break;
    out.unshift(lines[i]);
  }
  return out;
}

function osRelease(file) {
  try { return fs.readFileSync(file || '/etc/os-release', 'utf8').split('\n').slice(0, 5); } catch (e) { return []; }
}

// the uplink's lease (mgu-uplink): its DNS servers. The head unit's resolver answers no internet names, so the names
// are looked up on the lease's servers (as traffic_guidance does). No lease: no lookup function (the system resolver).
function readLease(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file || '/run/mgu-uplink/lease.json', 'utf8'));
    return j && Array.isArray(j.dns) && j.dns.length ? j : null;
  } catch (e) { return null; }
}
function leaseLookup(lease) {
  if (!lease) return undefined;
  const resolver = new dns.Resolver();
  resolver.setServers(lease.dns);
  return (host, opts, cb) => resolver.resolve4(host, (err, addrs) => (err ? cb(err) : cb(null, addrs[0], 4)));
}

// the report body, as rideani-d builds it: app (the UI app's version), service (the daemon's version), os and the redacted
// log. The log has one section per { title, lines } (the UI app's log and the daemon's); each keeps its newest lines in its share.
function buildReport(o) {
  const app = /^[\d.]{1,12}$/.test(String(o.app)) ? String(o.app) : 'unknown';
  const os = lastBytes((o.osRelease || []).map((l) => redact(l, o.secrets)), OS_MAX);
  const sections = o.sections || [{ title: 'log', lines: o.lines || [] }];
  const budget = Math.floor(REPORT_MAX / sections.length);
  const parts = [];
  for (const s of sections) {
    const kept = lastBytes((s.lines || []).map((l) => redact(l, o.secrets)), budget);
    parts.push('--- ' + s.title + ', last ' + kept.length + ' lines');
    for (const l of kept) parts.push(l);
  }
  return { app, service: String(o.service || 'lane-camera-control'), os: os.join('\n'), log: parts.join('\n') };
}

// the POST. https only, except to this machine (a test's fake relay); the token goes only in the header.
function postReport(o) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(String(o.base).replace(/\/+$/, '') + '/v1/report'); } catch (e) { return reject(new Error('bad report server')); }
    const loop = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
    if (u.protocol !== 'https:' && !loop) return reject(new Error('report server must be https'));
    const data = Buffer.from(JSON.stringify(o.body));
    const headers = { 'Content-Type': 'application/json', 'Content-Length': data.length, 'User-Agent': 'lane-camera-control/' + VERSION };
    if (o.token) headers['X-Api-Token'] = String(o.token);
    const mod = loop ? http : https;
    const req = mod.request({ hostname: u.hostname, port: u.port || (loop ? 80 : 443), path: u.pathname + u.search, method: 'POST', headers, lookup: o.lookup }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 1 << 20) { req.destroy(new Error('answer too big')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(o.timeoutMs || TIMEOUT_MS, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

// the relay's answer -> what the UI shows: { t:'logs', ev:'sent', id } or { t:'logs', ev:'error', msg }
function answer(r) {
  let id = null;
  try { id = JSON.parse(r.body).id; } catch (e) { /* not JSON */ }
  if (r.status === 200 && typeof id === 'string' && /^[A-Za-z0-9]{4,16}$/.test(id)) return { t: 'logs', ev: 'sent', id };
  return { t: 'logs', ev: 'error', msg: r.status === 410 ? 'closed' : r.status === 429 ? 'busy' : 'failed', status: r.status };
}

// 0.1.150: the last lines of a text file (the daemon's log file when the daemon is down)
function tailLines(file, n) {
  try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-n); }
  catch (e) { return ['no log file ' + file + ': ' + e.code]; }
}

module.exports = { tailLines, VERSION, redact, lastBytes, osRelease, readLease, leaseLookup, buildReport, postReport, answer, REPORT_MAX };
