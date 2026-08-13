/* Static server for the digital menu.
 *
 *   node serve.js            listens on port 80 AND 8080
 *   node serve.js 3000       adds 3000 to the list
 *
 * Binds 0.0.0.0 so other devices on the same network can reach it, prints
 * every URL it can be reached at, and logs each request with the client's IP
 * so you can tell whether a phone is actually getting through.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = __dirname;
const EXTRA = process.argv.slice(2).map(Number).filter(n => n > 0 && n < 65536);
const PORTS = [...new Set([...EXTRA, 80, 8080])];

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

/* every IPv4 this machine actually holds, minus loopback and the 169.254.x
   self-assigned ones an unplugged adapter leaves behind */
function lanAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue;
      out.push({ name, ip: a.address });
    }
  }
  // a plain 192.168.x / 10.x is far more likely to be the one a phone can see
  return out.sort((a, b) =>
    (b.ip.startsWith('192.168.') || b.ip.startsWith('10.')) -
    (a.ip.startsWith('192.168.') || a.ip.startsWith('10.')));
}

const clientIp = req =>
  (req.socket.remoteAddress || '').replace('::ffff:', '') || '?';

function handler(req, res) {
  const from = clientIp(req);
  const url = decodeURIComponent(req.url.split('?')[0]);

  // plain-text probe — easiest thing to open on a phone to prove it connects
  if (url === '/ping') {
    console.log(`  ping  from ${from}`);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`ok — reached the menu server from ${from}\n`);
    return;
  }

  // only log page loads, not every image, so the console stays readable
  if (url === '/' || url.endsWith('.html')) console.log(`  page  from ${from}  ${url}`);

  const file = path.join(ROOT, url === '/' ? 'index.html' : url);
  if (!path.resolve(file).startsWith(path.resolve(ROOT))) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.stat(file, (err, st) => {
    if (err || st.isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const cache = /\.(webp|jpg|png|woff2)$/i.test(file)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, 'Content-Length': st.size });
    fs.createReadStream(file).pipe(res);
  });
}

const live = [];
let pending = PORTS.length;

function report() {
  if (--pending) return;

  const ips = lanAddresses();
  const line = '─'.repeat(58);
  console.log(`\n${line}\n  THE SCORPIO CLUB — digital menu\n${line}`);

  if (!live.length) {
    console.log('  Could not bind any port. Is another copy already running?');
    return;
  }

  console.log('  On this PC:');
  live.forEach(p => console.log(`     http://localhost${p === 80 ? '' : ':' + p}`));

  if (ips.length) {
    console.log('\n  On another device on the same Wi-Fi:');
    ips.forEach(({ name, ip }) =>
      live.forEach(p => console.log(`     http://${ip}${p === 80 ? '' : ':' + p}      (${name})`)));
    console.log(`\n  Quick test from the phone:  http://${ips[0].ip}/ping`);
  } else {
    console.log('\n  No network address found — this PC is not on a network.');
  }

  console.log(`\n  Type it with http:// in front, or the browser will search for it.`);
  console.log(`${line}\n  Requests appear below. Nothing here = the device never`);
  console.log(`  reached this PC (firewall or the router blocking it).\n${line}`);
}

for (const port of PORTS) {
  const srv = http.createServer(handler);
  srv.on('error', e => {
    console.log(`  port ${port}: not available (${e.code})`);
    report();
  });
  srv.listen(port, '0.0.0.0', () => { live.push(port); report(); });
}
