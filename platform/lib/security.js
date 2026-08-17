/* The defensive layer.
 *
 * The realistic attacker here is not a botnet — it is someone else on the same
 * Wi-Fi as the restaurant's PC. Everything in this file is aimed at that: keep
 * the admin panel off the open internet, make guessing the password
 * impractical, stop a page on another site from acting through a signed-in
 * browser, and cut the blast radius if something does slip through.
 */
const crypto = require('crypto');

/* ─────────────────────────── who is allowed near /admin ───────────────────
 *
 * The menus are public — that is their whole job. The panel is not. Binding
 * 0.0.0.0 is what lets a phone reach a menu, but it also hands the panel to
 * anyone on the network, and to the internet the moment someone forwards a
 * port on the router.
 *
 * So the panel gets its own, narrower door: by default it answers only to the
 * machine itself and to private LAN addresses. A forwarded port then exposes
 * the menus and nothing else.
 *
 *   MENU_ADMIN_FROM=local     only this PC
 *   MENU_ADMIN_FROM=private   this PC + the LAN            (default)
 *   MENU_ADMIN_FROM=any       anywhere — only behind a VPN or a real proxy
 */
const ADMIN_FROM = (process.env.MENU_ADMIN_FROM || 'private').toLowerCase();

const LOOPBACK = /^(127\.|::1$|0:0:0:0:0:0:0:1$)/;

/* ─────────────────────────── behind a reverse proxy ───────────────────────
 *
 * On a real domain this server sits behind nginx, Caddy or Cloudflare, which
 * terminates TLS and forwards the request onward. The socket then belongs to
 * the proxy, not to the visitor — usually 127.0.0.1 — and every IP-based
 * decision quietly inverts:
 *
 *   adminReachable() sees loopback and lets the entire internet at /admin.
 *   The rate limiters key every request in the world to one bucket, so the
 *   strict five-try lockout never applies to anyone individually, and one
 *   attacker can lock the real operator out by exhausting the shared count.
 *   The looser loopback allowance applies to strangers.
 *
 * The forwarded headers are the fix, but they are also attacker-controlled:
 * anyone can send X-Forwarded-For. They are only believed when the connection
 * itself came from a proxy that was named as trusted.
 *
 *   MENU_TRUST_PROXY=loopback              nginx or Caddy on the same machine
 *   MENU_TRUST_PROXY=10.0.0.5,172.18.0.0/16   specific proxies
 *   MENU_TRUST_PROXY=private               any RFC1918 peer (docker networks)
 *   (unset)                                believe nothing — direct exposure
 */
const TRUST_RAW = (process.env.MENU_TRUST_PROXY || '').trim().toLowerCase();

function parseCidr(entry) {
  const [addr, bitsRaw] = entry.split('/');
  const parts = addr.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null;
  const base = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { base: (base & mask) >>> 0, mask };
}

const TRUST = { loopback: false, private: false, cidrs: [] };
for (const entry of TRUST_RAW.split(',').map(s => s.trim()).filter(Boolean)) {
  if (entry === 'loopback' || entry === 'localhost') TRUST.loopback = true;
  else if (entry === 'private' || entry === 'lan') { TRUST.private = true; TRUST.loopback = true; }
  else {
    const c = parseCidr(entry);
    if (c) TRUST.cidrs.push(c);
    else console.error(`  config: MENU_TRUST_PROXY entry "${entry}" is not an IP or CIDR — ignored`);
  }
}
const TRUSTS_ANY_PROXY = TRUST.loopback || TRUST.private || TRUST.cidrs.length > 0;

const bare = ip => String(ip || '').replace(/^::ffff:/i, '').trim();

function isTrustedProxy(ip) {
  const a = bare(ip);
  if (!a) return false;
  if (TRUST.loopback && LOOPBACK.test(a)) return true;
  if (TRUST.private && isPrivateIp(a)) return true;
  if (!TRUST.cidrs.length) return false;
  const c = parseCidr(a);
  if (!c) return false;                       // IPv6 peer, no CIDR form to match
  return TRUST.cidrs.some(n => ((c.base & n.mask) >>> 0) === n.base);
}

function isPrivateIp(ip) {
  if (!ip) return false;
  const a = ip.replace(/^::ffff:/, '');
  if (LOOPBACK.test(a)) return true;
  if (/^10\./.test(a)) return true;
  if (/^192\.168\./.test(a)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(a)) return true;
  if (/^169\.254\./.test(a)) return true;                 // link-local
  if (/^(fc|fd)/i.test(a)) return true;                   // IPv6 unique-local
  if (/^fe80:/i.test(a)) return true;                     // IPv6 link-local
  return false;
}

const isLoopback = ip => LOOPBACK.test(String(ip || '').replace(/^::ffff:/, ''));

function adminReachable(ip) {
  if (ADMIN_FROM === 'any') return true;
  if (ADMIN_FROM === 'local') return isLoopback(ip);
  return isPrivateIp(ip);
}

/* ─────────────────────────── cross-site requests ─────────────────────────
 *
 * The session cookie is SameSite=Lax, so a browser will not attach it to a
 * cross-site POST at all — that alone stops classic CSRF. This is the second
 * lock: if a browser tells us where the request came from, it has to be us.
 *
 * A request with no Origin at all is not a browser doing CSRF (curl, a script,
 * a health check), and such a client has no victim's cookie to ride on, so it
 * is allowed through to be judged on its session alone.
 */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) {
    // Chrome and Firefox both send this, and it is unforgeable from a page
    const site = req.headers['sec-fetch-site'];
    return !site || site === 'same-origin' || site === 'none';
  }
  // a sandboxed iframe or a data: URL sends this, and it is never us
  if (origin === 'null') return false;
  try {
    // compared against the host the visitor actually reached, which behind a
    // proxy lives in the forwarded header rather than in Host
    return new URL(origin).host.toLowerCase() === requestHost(req);
  } catch {
    return false;
  }
}

/* ─────────────────────────── rate limiting ───────────────────────────────
 *
 * Sliding window per client address, with a lockout that lengthens as the
 * failures pile up. scrypt already makes each guess cost real CPU; this makes
 * a sustained run pointless, and it is the difference between a weak password
 * falling in an afternoon and never falling at all.
 *
 * In memory on purpose. A restart clears it, which is acceptable: an attacker
 * cannot cause a restart, and the operator restarting their own server should
 * not have to wait out a lockout.
 */
class RateLimiter {
  constructor({ limit, windowMs, lockoutMs = 0, name = 'requests' }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.lockoutMs = lockoutMs;
    this.name = name;
    this.hits = new Map();       // key -> { times: number[], strikes, until }
    this.lastSweep = Date.now();
  }

  /* Called before doing the work. Returns null when allowed, or the number of
     seconds to wait. */
  check(key) {
    this.sweep();
    const rec = this.hits.get(key);
    if (!rec) return null;
    if (rec.until && rec.until > Date.now()) {
      return Math.ceil((rec.until - Date.now()) / 1000);
    }
    const cutoff = Date.now() - this.windowMs;
    rec.times = rec.times.filter(t => t > cutoff);
    if (rec.times.length >= this.limit) {
      return Math.ceil((rec.times[0] + this.windowMs - Date.now()) / 1000);
    }
    return null;
  }

  /* Called after a failure. Successes should call clear() instead, so an
     operator who fat-fingers a password once is not counted against. */
  fail(key) {
    const rec = this.hits.get(key) || { times: [], strikes: 0, until: 0 };
    rec.times.push(Date.now());
    this.hits.set(key, rec);

    if (rec.times.length >= this.limit && this.lockoutMs) {
      rec.strikes++;
      // 1 min, 5 min, 25 min, ... capped at two hours
      const wait = Math.min(this.lockoutMs * Math.pow(5, rec.strikes - 1), 2 * 60 * 60 * 1000);
      rec.until = Date.now() + wait;
      rec.times = [];
      return Math.ceil(wait / 1000);
    }
    return null;
  }

  clear(key) { this.hits.delete(key); }

  sweep() {
    if (Date.now() - this.lastSweep < 60000) return;
    this.lastSweep = Date.now();
    const cutoff = Date.now() - this.windowMs;
    for (const [k, rec] of this.hits) {
      const stale = (!rec.until || rec.until < Date.now()) &&
                    !rec.times.some(t => t > cutoff);
      if (stale) this.hits.delete(k);
    }
    // never let the table itself become the memory leak
    if (this.hits.size > 20000) this.hits.clear();
  }
}

/* Guessing the password. Deliberately tight — a real operator signs in once. */
const strictLogin = new RateLimiter({
  limit: 5, windowMs: 15 * 60 * 1000, lockoutMs: 60 * 1000, name: 'sign-in attempts',
});

/* The same rule from the machine itself would be a foot-gun rather than a
 * defence. Whoever is typing at this keyboard can already read the password
 * hash straight out of platform/data/db.json and attack it offline, at any
 * speed they like, with no server involved — so a five-try lockout buys
 * nothing against them, while a stray script or a mistyped password could
 * lock the operator out of their own panel for two hours.
 *
 * Loopback therefore gets a looser allowance, not an exemption: still capped,
 * still logged, still enough to make a blind local guessing loop pointless.
 */
const localLogin = new RateLimiter({
  limit: 30, windowMs: 15 * 60 * 1000, lockoutMs: 30 * 1000, name: 'local sign-in attempts',
});

const loginLimiter = {
  check: ip => (isLoopback(ip) ? localLogin : strictLogin).check(ip),
  fail: ip => (isLoopback(ip) ? localLogin : strictLogin).fail(ip),
  clear: ip => { localLogin.clear(ip); strictLogin.clear(ip); },
};

/* Everything else under /api, so a stolen session cannot be used to hammer the
   server and a bug cannot be probed thousands of times a second. */
const apiLimiter = new RateLimiter({
  limit: 240, windowMs: 60 * 1000, name: 'API requests',
});

/* ─────────────────────────── response headers ────────────────────────────
 *
 * The Content-Security-Policy is the one that matters: if any escaping bug
 * ever does let a <script> through, this stops it running. Nothing on this
 * server loads from another origin, so the policy can be absolute about it.
 *
 * `style-src` has to allow inline: the placeholder pages carry the
 * restaurant's accent colour in a <style> block, and the panel paints a card's
 * accent stripe as an inline style.
 */
const BASE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
];

function headers(kind, { secure = false, host = '' } = {}) {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };

  /* HSTS: once a browser has seen this, it refuses to talk to the domain over
     plain http at all, which closes the one-request window where a first visit
     could be intercepted and downgraded.
   *
     Only ever sent over a connection that is already secure — announcing it
     over http is meaningless and browsers ignore it — and never for a bare IP
     or localhost, where it cannot apply and would only strand a LAN install
     that later drops back to http. */
  if (secure) {
    const bareHost = String(host).replace(/:\d+$/, '');
    const isName = bareHost && !/^\d+\.\d+\.\d+\.\d+$/.test(bareHost) &&
                   !bareHost.includes(':') && bareHost !== 'localhost';
    if (isName) h['Strict-Transport-Security'] = 'max-age=15552000; includeSubDomains';
  }

  if (kind === 'admin') {
    /* Nothing may frame the panel, and it must never be cached to disk — a
       shared PC should not hand the next person the project list out of the
       back button. */
    h['Content-Security-Policy'] = [...BASE_CSP, "frame-ancestors 'none'"].join('; ');
    h['X-Frame-Options'] = 'DENY';
    h['Cache-Control'] = 'no-store, must-revalidate';
    h['X-Robots-Tag'] = 'noindex, nofollow';
    h['Cross-Origin-Opener-Policy'] = 'same-origin';
  } else {
    /* A menu is meant to be embeddable — a restaurant putting its own booklet
       in an iframe on its website is the point — so frame-ancestors is left
       open here on purpose. */
    h['Content-Security-Policy'] = BASE_CSP.join('; ');
  }
  return h;
}

/* ─────────────────────────── request paths ───────────────────────────────
 *
 * Belt and braces over the containment check in sendFile(). URL parsing
 * normalises a literal `/a/../b`, but it leaves `%2e%2e` encoded — and that
 * only becomes `..` after decoding, which is exactly where a traversal would
 * sneak back in. Anything that still looks like an escape after decoding is
 * refused outright rather than resolved and then argued about.
 *
 * The Windows-only cases matter here because this runs on Windows: a backslash
 * is a separator, a colon opens an alternate data stream, and the reserved
 * device names still resolve to devices.
 */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

function pathIsSafe(pathname, parts) {
  if (pathname.includes('\0')) return false;
  if (pathname.includes('\\')) return false;
  for (const p of parts) {
    if (p === '.' || p === '..') return false;
    if (p.includes('\0') || p.includes('/') || p.includes('\\')) return false;
    if (p.includes(':')) return false;                 // NTFS alternate data stream
    if (WINDOWS_DEVICE.test(p)) return false;
    if (/[ .]$/.test(p)) return false;                 // Windows strips these
  }
  return true;
}

/* ─────────────────────────── passwords ───────────────────────────────────
 *
 * A length floor beats a character-class rule: "correct horse battery staple"
 * is far stronger than "P@ss1!" and far easier to remember. The blocklist only
 * catches the handful of passwords that get tried first, by name.
 */
const TERRIBLE = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890',
  'qwertyuiop', 'letmein123', 'adminadmin', 'admin1234', 'superadmin',
  'menuadmin', 'restaurant', 'changeme123', 'iloveyou1', 'welcome123',
]);

function checkPassword(pw, { user = '' } = {}) {
  const s = String(pw || '');
  if (s.length < 10) throw new Error('Password needs at least 10 characters. A short phrase works well.');
  if (s.length > 200) throw new Error('Password is too long.');
  if (TERRIBLE.has(s.toLowerCase())) throw new Error('That password is one of the first anyone would try.');
  if (user && s.toLowerCase().includes(String(user).toLowerCase())) {
    throw new Error('The password must not contain the username.');
  }
  if (new Set(s).size < 5) throw new Error('That password repeats too few characters.');
  return s;
}

/* Both sides hex of the same length, so this is a real constant-time compare
   rather than one that bails on the first differing byte. */
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) {
    // still burn a comparison so length alone is not a timing signal
    crypto.timingSafeEqual(x, x);
    return false;
  }
  return crypto.timingSafeEqual(x, y);
}

/* Who is this request really from?
 *
 * Without a trusted proxy configured, the socket is the only truth and any
 * X-Forwarded-For present is a lie someone typed.
 *
 * With one, the header is a chain: each hop appends the address it heard from,
 * so it reads client, proxy1, proxy2. An attacker can prepend anything they
 * like to the left of it, so the chain is walked from the RIGHT, discarding
 * hops that are themselves trusted proxies, and the first address that is not
 * one of ours is the visitor. Anything further left was written by the client
 * and is ignored.
 */
function clientIp(req) {
  const socketIp = bare(req.socket.remoteAddress) || '?';
  if (!TRUSTS_ANY_PROXY || !isTrustedProxy(socketIp)) return socketIp;

  const chain = String(req.headers['x-forwarded-for'] || '')
    .split(',').map(s => bare(s)).filter(Boolean);
  for (let i = chain.length - 1; i >= 0; i--) {
    if (!isTrustedProxy(chain[i])) return chain[i];
  }
  return socketIp;
}

/* Was the visitor's own connection encrypted?
 *
 * Behind a proxy the TLS ended at the proxy, so this server's socket is plain
 * and only the forwarded header knows. Believed on exactly the same terms as
 * the address: the peer has to be a proxy we named. */
function isSecure(req) {
  if (req.socket.encrypted) return true;
  if (!TRUSTS_ANY_PROXY || !isTrustedProxy(bare(req.socket.remoteAddress))) return false;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https' || String(req.headers['x-forwarded-ssl'] || '').toLowerCase() === 'on';
}

/* The hostname the visitor actually typed, which behind a proxy may only be in
 * the forwarded header. Used for the same-origin check and for the host
 * allowlist, so it follows the same trust rule again. */
function requestHost(req) {
  if (TRUSTS_ANY_PROXY && isTrustedProxy(bare(req.socket.remoteAddress))) {
    const fwd = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
    if (fwd) return fwd.toLowerCase();
  }
  return String(req.headers.host || '').trim().toLowerCase();
}

/* ─────────────────────────── which domains we answer to ───────────────────
 *
 * On a live domain the Host header decides what this server thinks it is. An
 * unrecognised one is a request that was not meant for us — a scanner walking
 * IP ranges, or an attempt to make the server generate links pointing at
 * somebody else's domain.
 *
 *   MENU_HOSTS=menu.example.com,www.menu.example.com
 *
 * Left unset everything is accepted, which is what a LAN install wants: the
 * same server is reached as localhost, as 192.168.1.19, and by hostname.
 */
const HOSTS = (process.env.MENU_HOSTS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const OWN_NAME = require('os').hostname().toLowerCase();

/* A name that can only mean "this machine, on this network".
 *
 * This is the defence against DNS rebinding, which is how an outside attacker
 * reaches a LAN-only panel without ever being on the LAN:
 *
 *   1. A browser inside the restaurant loads evil.com — any page, an ad frame
 *      will do. Its DNS record has a one-second lifetime.
 *   2. A moment later the record is re-pointed at 192.168.1.19, this server.
 *   3. Script on that page fetches http://evil.com:3456/api/... The browser
 *      still calls it evil.com, so it counts as same-origin and sends the
 *      request happily.
 *
 * Every address check then agrees with the attacker. The socket really does
 * come from a LAN machine, so adminReachable() passes. Origin and Host are
 * both "evil.com", so sameOrigin() passes — it only ever compared them with
 * each other. On a server not yet set up, POST /api/setup would hand over the
 * superadmin account outright.
 *
 * What the attack cannot do is present a name it does not own. So the panel
 * accepts only names that are not owned by anyone: a bare IP, localhost, an
 * mDNS .local name, or this machine's own hostname. An attacker's domain is
 * refused before any of the other checks are consulted.
 */
function isLocalName(host) {
  if (!host) return true;                         // no Host at all is not a name
  if (host === 'localhost' || host === 'localhost.localdomain') return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;      // IPv4 literal
  if (host.startsWith('[') || host.includes(':')) return true; // IPv6 literal
  if (host.endsWith('.local')) return true;                    // mDNS / Bonjour
  if (host === OWN_NAME || host === OWN_NAME + '.local') return true;
  return false;
}

/* `panel` is true for /admin and /api.
 *
 * The menus are public and are meant to answer to whatever name a restaurant
 * points at them, so they are left alone when no MENU_HOSTS is configured —
 * a domain deployed without that variable still serves its menus. Only the
 * panel is held to the stricter implicit rule, because the panel is the only
 * thing worth rebinding to.
 */
function hostAllowed(req, { panel = false } = {}) {
  const host = requestHost(req).replace(/:\d+$/, '');
  if (HOSTS.length) {
    if (!host) return false;
    return HOSTS.some(h => host === h || (h.startsWith('*.') && host.endsWith(h.slice(1))));
  }
  return panel ? isLocalName(host) : true;
}

/* Redirect plain http to https. Wanted on a public domain, wrong on a LAN
   install where there may be no certificate to redirect to. */
const FORCE_HTTPS = /^(1|true|yes|on)$/i.test(process.env.MENU_FORCE_HTTPS || '');

/* Everything about the deployment that the operator got to decide, gathered in
   one place so the boot banner can state it plainly instead of leaving it to
   be discovered. */
const config = () => ({
  adminFrom: ADMIN_FROM,
  trustProxy: TRUSTS_ANY_PROXY ? TRUST_RAW : null,
  hosts: HOSTS,
  forceHttps: FORCE_HTTPS,
});

module.exports = {
  ADMIN_FROM, FORCE_HTTPS, HOSTS, config,
  adminReachable, isPrivateIp, isLoopback, isTrustedProxy,
  sameOrigin, RateLimiter, loginLimiter, apiLimiter,
  headers, pathIsSafe, checkPassword, safeEqual,
  clientIp, isSecure, requestHost, hostAllowed,
};
