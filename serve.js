/* The menu platform.
 *
 *   node serve.js            listens on port 80 AND 8080
 *   node serve.js 3456       adds 3456 to the list
 *
 *   http://localhost/admin              the superadmin panel
 *   http://localhost/scorpioclub-menu
 *   http://localhost/jugnu-menu
 *   http://localhost/sonamkitchen-menu
 *
 * Projects are no longer folders someone codes by hand. The panel creates
 * them: type a name and an address, upload a PDF, and the 3D flipbook builds
 * itself. The three menus above predate the panel and keep their own tuned
 * viewers; the panel adopts and lists them.
 *
 * There is still no home page and no picker: the bare host serves nothing. A
 * card opens only when its own address is typed.
 *
 * Binds 0.0.0.0 so other devices on the same network can reach it, prints
 * every URL it can be reached at, and logs each request with the client's IP
 * so you can tell whether a phone is actually getting through.
 *
 * Needs nothing from npm. The PDF converter needs Python:
 *     pip install pymupdf pillow
 */
const http = require('http');
const https = require('https');
const os = require('os');

const router = require('./platform/router');
const P = require('./platform/lib/projects');
const auth = require('./platform/lib/auth');
const build = require('./platform/lib/build');
const S = require('./platform/lib/security');
const tls = require('./platform/lib/tls');
const { seed } = require('./platform/lib/seed');

const ARGV = process.argv.slice(2);
const FLAGS = new Set(ARGV.filter(a => a.startsWith('--')));
const EXTRA = ARGV.filter(a => !a.startsWith('--')).map(Number).filter(n => n > 0 && n < 65536);
/* `--only` binds just the port that was asked for. On a server, nginx or Caddy
   already owns 80 and 443, and quietly grabbing 80 as well is how you get a
   port clash that only shows up as "the site is down" after a reboot. */
const ONLY = FLAGS.has('--only');
const PORTS = ONLY && EXTRA.length ? [...new Set(EXTRA)] : [...new Set([...EXTRA, 80, 8080])];

const WANT_TLS = FLAGS.has('--https');
/* One above the first port asked for, so `node serve.js 3456 --https` puts the
   encrypted listener on 3457 without another argument to remember. */
const TLS_PORT = Number(
  (ARGV.find(a => /^--https-port=\d+$/.test(a)) || '').split('=')[1]
) || (EXTRA[0] ? EXTRA[0] + 1 : 8443);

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

/* ── boot ── */

/* Refuse to be the second copy. Two servers sharing one state file overwrite
   each other's projects, and nothing about it looks wrong until something has
   already been lost. */
const lock = require('./platform/lib/db').claim();
if (!lock.ok) {
  console.log(`\n  Another menu server is already running on this PC (process ${lock.pid}).`);
  console.log('  Two copies would overwrite each other\'s projects, so this one will stop.');
  console.log('  Close the other window first, or add a port to the one already running.\n');
  process.exit(1);
}

const seeded = seed();
build.reconcileOnBoot();

/* Generated (or read) before anything binds, so a certificate problem is one
   clear line at startup rather than a listener that quietly never appeared. */
const cert = WANT_TLS ? tls.load() : null;
if (WANT_TLS && !cert.ok) console.log(`\n  HTTPS could not start: ${cert.detail}`);

const live = [];
const liveTls = [];
let pending = PORTS.length + (cert && cert.ok ? 1 : 0);

function report() {
  if (--pending) return;

  const ips = lanAddresses();
  const line = '─'.repeat(64);
  console.log(`\n${line}\n  DIGITAL MENU PLATFORM\n${line}`);

  if (!live.length) {
    console.log('  Could not bind any port. Is another copy already running?');
    return;
  }

  if (seeded) console.log(`  Adopted ${seeded} existing menu${seeded === 1 ? '' : 's'} as projects.`);

  const projects = P.all();
  const base = p => `http://localhost${p === 80 ? '' : ':' + p}`;
  const main = live[0];

  console.log(`\n  Admin panel:`);
  console.log(`     ${base(main)}/admin`);
  console.log(auth.isSetUp()
    ? '     (sign in with the administrator account you created)'
    : '     (first visit — the panel will ask you to create the superadmin)');

  if (liveTls.length) {
    console.log(`\n  Encrypted (use this one over Wi-Fi):`);
    console.log(`     https://localhost:${liveTls[0]}/admin`);
    if (ips.length) console.log(`     https://${ips[0].ip}:${liveTls[0]}/admin`);
    console.log('     The browser warns once about the self-signed certificate.');
    console.log('     That is expected — only this PC signed it. Choose Advanced -> Proceed.');
  }

  const tc = build.toolchain();
  console.log(`\n  PDF converter: ${tc.ok ? 'ready (' + tc.detail + ')' : 'NOT READY'}`);
  if (!tc.ok) console.log(`     ${tc.detail}`);

  securityReport(liveTls.length > 0);

  console.log(`\n  Menus on this PC:`);
  if (!projects.length) {
    console.log('     none yet — create the first one in the admin panel');
  } else {
    projects.forEach(p => {
      const state = p.published === false ? '  [unpublished]'
        : p.book?.status === 'ready' ? ''
        : `  [${p.book?.status || 'empty'}]`;
      console.log(`     ${base(main)}/${p.slug}      (${p.name})${state}`);
    });
  }

  if (live.length > 1) {
    console.log(`\n  Also listening on: ${live.filter(p => p !== main).map(p => base(p)).join('   ')}`);
  }

  if (ips.length) {
    console.log('\n  On another device on the same Wi-Fi:');
    ips.forEach(({ name, ip }) =>
      live.forEach(p => console.log(`     http://${ip}${p === 80 ? '' : ':' + p}      (${name})`)));
    console.log(`\n  Quick test from the phone:  http://${ips[0].ip}${main === 80 ? '' : ':' + main}/ping`);
  } else {
    console.log('\n  No network address found — this PC is not on a network.');
  }

  console.log(`\n  Type it with http:// in front, or the browser will search for it.`);
  console.log(`${line}\n  Requests appear below. Nothing here = the device never`);
  console.log(`  reached this PC (firewall or the router blocking it).\n${line}`);
}

/* What this server's exposure actually is, said out loud at every boot.
 *
 * Every one of these is a choice the operator made, or did not make. The
 * dangerous combinations are dangerous precisely because they look like
 * nothing — the panel comes up, the menus work, and only the wrong people
 * notice the difference. So the state is printed, and the combinations that
 * amount to "the admin panel is on the open internet in plaintext" are
 * printed as warnings rather than left as facts to be pieced together.
 */
function securityReport(encrypted) {
  const c = S.config();
  const proxied = !!c.trustProxy;
  const warn = [];

  console.log(`\n  Security:`);
  console.log(`     Admin panel reachable from: ${
    c.adminFrom === 'local' ? 'this PC only'
    : c.adminFrom === 'any' ? 'anywhere on the internet'
    : 'this PC and the local network'}   (MENU_ADMIN_FROM=${c.adminFrom})`);
  console.log(`     Trusted reverse proxy     : ${proxied ? c.trustProxy : 'none — using the socket address'}`);
  console.log(`     Answers for host(s)       : ${c.hosts.length ? c.hosts.join(', ') : 'any (fine on a LAN)'}`);
  console.log(`     Encryption                : ${
    encrypted ? `built-in TLS on ${liveTls[0]}`
    : proxied ? 'terminated at the proxy (make sure it really is https)'
    : 'NONE — plain http'}`);

  /* The one that actually gets people: a proxy forwards every request from
     127.0.0.1, so without MENU_TRUST_PROXY the LAN gate sees loopback, decides
     everyone is local, and lets the whole internet at the panel. */
  if (c.adminFrom !== 'any' && !proxied && FLAGS.has('--behind-proxy')) {
    warn.push('--behind-proxy was passed but MENU_TRUST_PROXY is not set.');
  }
  if (!proxied && c.adminFrom === 'any' && !encrypted) {
    warn.push('The admin panel is open to any address over plain http.',
              'Anyone who can reach this port can read the password as it is typed.',
              'Put it behind https, or set MENU_ADMIN_FROM=private.');
  }
  if (proxied && c.adminFrom !== 'any') {
    warn.push(`Behind a proxy every visitor arrives from the proxy's address, so`,
              `MENU_ADMIN_FROM=${c.adminFrom} is judged on the forwarded address.`,
              'Confirm the proxy sets X-Forwarded-For, or the gate will not work as meant.');
  }
  if (c.hosts.length === 0 && c.adminFrom === 'any') {
    warn.push('No MENU_HOSTS set while open to the internet — set it to your domain.');
  }
  if (!encrypted && !proxied && c.adminFrom === 'private') {
    warn.push('Traffic is not encrypted. On a shared or guest Wi-Fi the admin password',
              'can be read off the network. Start with --https, or keep to a trusted LAN.');
  }

  if (warn.length) {
    console.log('');
    warn.forEach(w => console.log(`     !  ${w}`));
  }
  console.log('\n     Menus stay public. Sign-in is rate limited and locks out after 5 tries.');
}

/* Limits that decide how a badly-behaved client is treated.
 *
 * The defaults let a connection sit half-open indefinitely, which is all a
 * slowloris is: open many sockets, send a header byte now and then, and hold
 * every worker hostage. Headers must arrive promptly; the request as a whole
 * gets long enough for a large PDF over Wi-Fi and no longer. */
function harden(srv) {
  srv.headersTimeout = 20 * 1000;
  srv.requestTimeout = 10 * 60 * 1000;      // an upload may legitimately be slow
  srv.keepAliveTimeout = 20 * 1000;
  srv.maxHeadersCount = 100;
  srv.maxRequestsPerSocket = 0;             // unlimited; the rate limiter governs
  srv.timeout = 0;                          // governed by the two above instead

  srv.on('clientError', (err, socket) => {
    // an unhealthy socket must never take the process with it
    if (!socket.writable) return socket.destroy();
    const code = err.code === 'HPE_HEADER_OVERFLOW' ? '431 Request Header Fields Too Large'
      : '400 Bad Request';
    socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`);
  });

  // a TLS handshake that fails is normal traffic noise, not a crash
  srv.on('tlsClientError', () => {});
  return srv;
}

for (const port of PORTS) {
  const srv = harden(http.createServer(router));
  srv.on('error', e => {
    console.log(`  port ${port}: not available (${e.code})`);
    report();
  });
  srv.listen(port, '0.0.0.0', () => { live.push(port); report(); });
}

if (cert && cert.ok) {
  const srv = harden(https.createServer({
    key: cert.key,
    cert: cert.cert,
    minVersion: 'TLSv1.2',
    honorCipherOrder: true,
  }, router));
  srv.on('error', e => {
    console.log(`  https port ${TLS_PORT}: not available (${e.code})`);
    report();
  });
  srv.listen(TLS_PORT, '0.0.0.0', () => { liveTls.push(TLS_PORT); report(); });
}

/* Last resort. The router already catches per-request failures; anything that
   reaches here is a bug, and staying up serving menus beats vanishing. */
process.on('uncaughtException', err => console.error('  uncaught:', err.stack || err.message));
process.on('unhandledRejection', err => console.error('  unhandled:', (err && err.stack) || err));
