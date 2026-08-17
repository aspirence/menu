/* Small request/response helpers shared by the router. */
const fs = require('fs');
const path = require('path');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.pdf': 'application/pdf',
};

const typeOf = f => TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream';

function json(res, code, body) {
  const s = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(s),
    'Cache-Control': 'no-store',
  });
  res.end(s);
}

function text(res, code, body, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

function html(res, code, body, headers = {}) {
  res.writeHead(code, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    ...headers,
  });
  res.end(body);
}

const notFound = res => text(res, 404, 'Not found');
/* 308 rather than 302 for the http->https hop: it preserves the method and
   body, so a POST is not silently turned into a GET on the way. */
const redirect = (res, to, code = 302) => { res.writeHead(code, { Location: to }); res.end(); };

/* Serve `file`, but only if it really sits inside `root` — a request for
   ../../.. must not escape the folder it was scoped to. Both sides are
   resolved first, and the separator is required so /projects-secret cannot
   pass as a child of /projects. */
function sendFile(res, root, file, { download = null, cache = null } = {}) {
  const abs = path.resolve(file);
  const base = path.resolve(root);
  if (abs !== base && !abs.startsWith(base + path.sep)) return text(res, 403, 'Forbidden');

  /* lstat, not stat: a symlink planted inside the folder would otherwise be
     followed to wherever it points, and the containment check above only ever
     saw the link's own path. */
  fs.lstat(abs, (err, st) => {
    if (err || !st.isFile()) return notFound(res);

    // fingerprinted artwork can be cached hard; markup and data must not be
    const immutable = /\.(webp|jpe?g|png|gif|svg|woff2?|ttf|mp3)$/i.test(abs);
    const headers = {
      'Content-Type': typeOf(abs),
      'Content-Length': st.size,
      'Cache-Control': cache || (immutable ? 'public, max-age=31536000, immutable' : 'no-cache'),
      // a .js or .svg served as its own type is only safe if nobody re-sniffs it
      'X-Content-Type-Options': 'nosniff',
    };
    if (download) {
      /* The stored filename came from a query parameter. Quotes or a newline in
         it would break out of the header and let a caller inject one of their
         own, so only a plain filename survives. */
      const safe = String(download).replace(/[^\w.\-() ]+/g, '_').slice(0, 100) || 'download';
      headers['Content-Disposition'] = `attachment; filename="${safe}"`;
    }

    res.writeHead(200, headers);
    const stream = fs.createReadStream(abs);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
}

/* Read a JSON request body. Capped so a bad client cannot exhaust memory. */
function readJson(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('Body too large.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('Body was not valid JSON.')); }
    });
    req.on('error', reject);
  });
}

/* Stream a raw upload straight to disk.
 *
 * The admin page POSTs the File object itself as the body, so there is no
 * multipart envelope to parse — the bytes on the wire are the bytes of the
 * file. That keeps this dependency-free and means a 40 MB PDF is never held
 * in memory all at once.
 */
function saveStream(req, dest, limit = 80 << 20) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const out = fs.createWriteStream(dest);
    let size = 0;
    let failed = false;

    const fail = err => {
      if (failed) return;
      failed = true;
      out.destroy();
      fs.rm(dest, { force: true }, () => reject(err));
    };

    req.on('data', c => {
      size += c.length;
      if (size > limit) { req.destroy(); fail(new Error('File is larger than 80 MB.')); }
    });
    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      if (failed) return;
      if (!size) return fail(new Error('Nothing was uploaded.'));
      resolve(size);
    });
    req.pipe(out);
  });
}

module.exports = { typeOf, json, text, html, notFound, redirect, sendFile, readJson, saveStream };
