// rideani-d 0.1.153: one HTTPS GET for animp4's Range requests, with Node's https (the same trust as the library's
// list and thumbnails). argv: url, Range ('' for none), timeout seconds. Headers: a JSON object on stdin.
// stdout: one JSON head line {status, content-range}, then the body bytes. exit 3: a redirect (refused), 4: a network
// error or timeout, 5: bad arguments. https only.
const https = require('https');
const fs = require('fs');
const [url, range, timeoutS] = process.argv.slice(2);
let headers = {};
try { headers = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch (e) { process.stderr.write('bad headers'); process.exit(5); }
if (range) headers.Range = range;
let u;
try { u = new URL(url); } catch (e) { process.stderr.write('bad url'); process.exit(5); }
if (u.protocol !== 'https:') { process.stderr.write('https only'); process.exit(5); }
const req = https.request(u, { method: 'GET', headers, timeout: (Number(timeoutS) || 20) * 1000 }, (res) => {
  const st = res.statusCode;
  if (st >= 300 && st < 400) { res.resume(); process.stderr.write(String(st)); process.exit(3); }
  process.stdout.write(JSON.stringify({ status: st, 'content-range': res.headers['content-range'] || '' }) + '\n');
  res.on('error', (e) => { process.stderr.write(String(e.message)); process.exit(4); });
  res.pipe(process.stdout);
});
req.on('timeout', () => req.destroy(new Error('timeout')));
req.on('error', (e) => { process.stderr.write(String(e.message)); process.exit(4); });
req.end();
