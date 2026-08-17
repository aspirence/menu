/* Optional HTTPS for the LAN.
 *
 * Over plain http every byte between the operator's browser and this PC is
 * readable by anyone else on the same Wi-Fi — including the admin password as
 * it is typed, and the session cookie on every request afterwards. On a home
 * network that is a small risk; on a restaurant's shared Wi-Fi it is the most
 * likely way this server is ever broken into.
 *
 *     node serve.js 3456 --https
 *
 * turns on a TLS listener, generating a self-signed certificate the first time
 * with the OpenSSL that ships with Git for Windows. The browser will warn once
 * about that certificate — it is untrusted because nobody but this machine
 * signed it, not because anything is wrong — and the connection is encrypted
 * either way.
 *
 * A certificate placed at platform/data/tls/{cert.pem,key.pem} by hand (from a
 * real CA, or mkcert) is used as-is and never regenerated.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = path.join(__dirname, '..', 'data', 'tls');
const CERT = path.join(DIR, 'cert.pem');
const KEY = path.join(DIR, 'key.pem');

/* Every name and address this machine answers to, so the certificate covers
   the URL the operator actually types — including the LAN IP a phone uses. */
function subjectNames() {
  const dns = new Set(['localhost', os.hostname(), os.hostname().toLowerCase()]);
  const ips = new Set(['127.0.0.1', '::1']);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) ips.add(a.address);
    }
  }
  return { dns: [...dns].filter(Boolean), ips: [...ips] };
}

function openssl() {
  for (const cmd of ['openssl', 'C:/Program Files/Git/usr/bin/openssl.exe']) {
    try {
      if (spawnSync(cmd, ['version'], { timeout: 10000 }).status === 0) return cmd;
    } catch { /* not this one */ }
  }
  return null;
}

function generate() {
  const exe = openssl();
  if (!exe) {
    return { ok: false, detail: 'OpenSSL was not found, so a certificate could not be generated.' };
  }

  const { dns, ips } = subjectNames();
  const alt = [
    ...dns.map((d, i) => `DNS.${i + 1} = ${d}`),
    ...ips.map((p, i) => `IP.${i + 1} = ${p}`),
  ].join('\n');

  const conf = path.join(DIR, 'openssl.cnf');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(conf, `[req]
distinguished_name = dn
x509_extensions = v3
prompt = no

[dn]
CN = ${os.hostname()}
O = Digital Menu Platform

[v3]
subjectAltName = @alt
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth

[alt]
${alt}
`);

  const r = spawnSync(exe, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', KEY, '-out', CERT,
    '-days', '825', '-config', conf,
  ], { timeout: 120000 });

  try { fs.rmSync(conf, { force: true }); } catch { /* leave it */ }

  if (r.status !== 0 || !fs.existsSync(CERT) || !fs.existsSync(KEY)) {
    return { ok: false, detail: 'OpenSSL could not generate a certificate: ' + String(r.stderr || '').trim().split('\n').pop() };
  }

  // the private key is readable only by this account
  try { fs.chmodSync(KEY, 0o600); } catch { /* Windows ACLs differ; not fatal */ }

  return { ok: true, generated: true, names: [...dns, ...ips] };
}

/* Returns { key, cert } for https.createServer, or null with the reason. */
function load({ create = true } = {}) {
  if (!fs.existsSync(CERT) || !fs.existsSync(KEY)) {
    if (!create) return { ok: false, detail: 'No certificate at platform/data/tls/.' };
    const made = generate();
    if (!made.ok) return made;
  }
  try {
    return {
      ok: true,
      key: fs.readFileSync(KEY),
      cert: fs.readFileSync(CERT),
      path: DIR,
    };
  } catch (e) {
    return { ok: false, detail: `The certificate could not be read (${e.message}).` };
  }
}

module.exports = { load, generate, CERT, KEY, DIR };
