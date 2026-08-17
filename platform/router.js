/* Every request the platform answers.
 *
 *   /ping                      plain-text reachability probe
 *   /admin                     the superadmin panel
 *   /api/...                   the panel's JSON API
 *   /<slug>/                   a restaurant's 3D menu
 *   /<slug>/qr                 QR codes        — coming soon
 *   /<slug>/order              table ordering  — coming soon
 *
 * The bare host still serves nothing, exactly as it did before the panel
 * existed: a card opens only when its own address is typed.
 */
const fs = require('fs');
const path = require('path');

const H = require('./lib/http');
const auth = require('./lib/auth');
const P = require('./lib/projects');
const build = require('./lib/build');
const S = require('./lib/security');
const stats = require('./lib/stats');
const { comingSoon } = require('./lib/pages');

const ROOT = P.ROOT;
const ADMIN_DIR = path.join(ROOT, 'admin');
const VIEWER_DIR = path.join(ROOT, 'viewer');

const clientIp = S.clientIp;

const fail = (message, code) => { const e = new Error(message); e.code = code; return e; };

const guard = req => {
  const s = auth.sessionOf(req);
  if (!s) throw fail('Please sign in.', 401);
  return s;
};

/* Nothing may rearrange a project's files while the converter is writing into
   them. Deleting a book mid-build wiped the folder, the render finished a
   second later and put it all back, and the stored record and the disk then
   disagreed about whether the menu existed. A build is seconds long, so
   waiting is a better answer than racing it. */
const guardIdle = project => {
  if (build.jobOf(project.id)?.status === 'building') {
    throw fail('The book is still being built. Try again once it finishes.', 409);
  }
};

/* Encrypted end to end? Behind the built-in TLS listener the socket says so;
   behind a reverse proxy only the forwarded header knows, and it is believed
   on the same terms as the client address — see security.js. */
const isSecure = S.isSecure;

/* Set before any handler writes, so every response carries them — including
   the 404s and the 400s, which is where a missing header usually bites. */
function applyHeaders(res, kind, req) {
  const opts = { secure: isSecure(req), host: S.requestHost(req) };
  for (const [k, v] of Object.entries(S.headers(kind, opts))) res.setHeader(k, v);
}

/* Re-checked at the point of use rather than trusted from storage. The colour
   is validated when it is saved, but it is interpolated into a stylesheet, and
   a value that only has to be right once is a value that will eventually be
   wrong. */
const safeAccent = p =>
  /^#[0-9a-f]{6}$/i.test(p?.theme?.accent || '') ? p.theme.accent : '#a9762f';

/* ─────────────────────────── the panel's API ─────────────────────────── */

async function api(req, res, parts, url) {
  const [, ...rest] = parts;              // drop 'api'
  const route = rest.join('/');
  const method = req.method;
  const ip = clientIp(req);

  /* A blanket ceiling on the whole API. The sign-in limiter below is far
     tighter; this one is here so no other endpoint — nor a bug in one — can be
     hammered thousands of times a second. */
  const flood = S.apiLimiter.check(ip);
  if (flood) throw fail(`Too many requests. Try again in ${flood}s.`, 429);
  S.apiLimiter.fail(ip);

  /* Cross-site request forgery.
   *
   * The cookie is already SameSite=Lax, which stops a browser attaching it to
   * a cross-site POST at all, and the API speaks JSON, which a plain HTML form
   * cannot send cross-origin without a preflight. This is the third lock: if
   * the browser told us where the request came from, it has to be us. */
  if (method !== 'GET' && method !== 'HEAD' && !S.sameOrigin(req)) {
    console.log(`  block  cross-site ${method} /api/${route} from ${ip} (origin ${req.headers.origin})`);
    throw fail('This request did not come from the admin panel.', 403);
  }

  // ---- session ----------------------------------------------------------

  if (route === 'state' && method === 'GET') {
    const s = auth.sessionOf(req);
    return H.json(res, 200, {
      setUp: auth.isSetUp(),
      authed: !!s,
      user: s ? s.user : null,
      /* Which Python is on this machine, and where, is nobody's business
         until they have signed in. A stranger only needs to know whether the
         panel is usable at all. */
      toolchain: s ? build.toolchain() : { ok: build.toolchain().ok, detail: '' },
      secure: isSecure(req),
      /* The deployment's own posture, so the operator can read it in the panel
         rather than having to find the console the server was started from.
         Signed-in only: it describes exactly where the defences are. */
      server: s ? { ...S.config(), secure: isSecure(req), host: S.requestHost(req) } : null,
    });
  }

  if (route === 'setup' && method === 'POST') {
    /* Whoever reaches an un-set-up server first becomes the administrator, so
       this is rate limited exactly like a sign-in — otherwise a script on the
       LAN could sit on the address and win the race after a state reset. */
    const wait = S.loginLimiter.check(ip);
    if (wait) throw fail(`Too many attempts. Try again in ${wait}s.`, 429);
    S.loginLimiter.fail(ip);              // claimed before the first await

    const b = await H.readJson(req);
    const user = await auth.createAdmin(b.user, b.password);
    const token = await auth.login(user, b.password);
    S.loginLimiter.clear(ip);
    console.log(`  admin  superadmin "${user}" created from ${ip}`);
    res.setHeader('Set-Cookie', auth.setCookie(token, { secure: isSecure(req) }));
    return H.json(res, 200, { ok: true, user });
  }

  if (route === 'login' && method === 'POST') {
    const wait = S.loginLimiter.check(ip);
    if (wait) {
      console.log(`  auth   sign-in blocked from ${ip} (locked out, ${wait}s left)`);
      throw fail(`Too many sign-in attempts. Try again in ${wait}s.`, 429);
    }

    /* The attempt is counted HERE, before the first await, not in the catch
       below. check() and the count have to be one uninterrupted step: with the
       count happening only after `await readJson`, a burst of simultaneous
       requests all passed check() before any of them had been recorded, and
       the whole burst got through a limit of five. Reserving the slot up front
       closes that window; a correct password clears the count a moment later,
       so an operator who signs in normally is never penalised. */
    const locked = S.loginLimiter.fail(ip);

    const b = await H.readJson(req);
    let token;
    try {
      token = await auth.login(b.user, b.password);
    } catch (err) {
      console.log(`  auth   failed sign-in from ${ip}${locked ? ` — locked out for ${locked}s` : ''}`);
      // one generic message, and never a hint about which half was wrong
      throw fail(locked
        ? `Too many sign-in attempts. Try again in ${locked}s.`
        : 'Wrong username or password.', locked ? 429 : 401);
    }

    S.loginLimiter.clear(ip);
    console.log(`  auth   signed in from ${ip}`);
    res.setHeader('Set-Cookie', auth.setCookie(token, { secure: isSecure(req) }));
    return H.json(res, 200, { ok: true, user: String(b.user).trim() });
  }

  if (route === 'logout' && method === 'POST') {
    const s = auth.sessionOf(req);
    if (s) auth.logout(s.token);
    res.setHeader('Set-Cookie', auth.clearCookie());
    return H.json(res, 200, { ok: true });
  }

  if (route === 'password' && method === 'POST') {
    guard(req);
    /* Rate limited too. A session token borrowed from an unlocked browser
       should not let someone stand there guessing the current password in
       order to lock the real operator out. */
    const wait = S.loginLimiter.check(ip);
    if (wait) throw fail(`Too many attempts. Try again in ${wait}s.`, 429);
    S.loginLimiter.fail(ip);              // claimed before the first await

    const b = await H.readJson(req);
    await auth.changePassword(b.current, b.next);
    S.loginLimiter.clear(ip);
    console.log(`  auth   password changed from ${ip} — all sessions dropped`);
    res.setHeader('Set-Cookie', auth.clearCookie());
    return H.json(res, 200, { ok: true, signedOut: true });
  }

  // ---- projects ---------------------------------------------------------

  if (route === 'projects' && method === 'GET') {
    guard(req);
    return H.json(res, 200, { projects: P.all().map(P.publicView) });
  }

  if (route === 'projects' && method === 'POST') {
    guard(req);
    const b = await H.readJson(req);
    const project = P.create(b);
    console.log(`  admin  created project "${project.name}" at /${project.slug}/`);
    return H.json(res, 201, { project: P.publicView(project) });
  }

  if (rest[0] === 'projects' && rest[1]) {
    guard(req);
    const project = P.bySlug(rest[1]);
    if (!project) return H.json(res, 404, { error: 'No project with that address.' });
    const tail = rest.slice(2).join('/');

    if (!tail && method === 'GET') return H.json(res, 200, { project: P.publicView(project) });

    if (!tail && method === 'PATCH') {
      const b = await H.readJson(req);
      P.update(project, b);
      build.refreshBookMeta(project);       // name/accent live in book.json too
      return H.json(res, 200, { project: P.publicView(project) });
    }

    if (!tail && method === 'DELETE') {
      P.remove(project);
      console.log(`  admin  removed project "${project.name}"`);
      return H.json(res, 200, { ok: true });
    }

    if (tail === 'pdf' && method === 'POST') {
      /* A hand-built menu can be replaced, but only when the caller says so in
         as many words. The panel asks first and sends ?convert=1; without it
         the original is still protected from a stray drag-and-drop. */
      if (project.type === 'custom') {
        if (url.searchParams.get('convert') !== '1') {
          return H.json(res, 409, {
            error: 'This menu is hand-built. Uploading a PDF replaces it with a ' +
                   'generated book — confirm the change first.',
            needsConvert: true,
          });
        }
        P.convertToFlipbook(project);
        console.log(`  admin  ${project.slug}: hand-built menu replaced by an upload ` +
                    `(original folder ${project.handBuiltDir || ''} left on disk)`);
      }
      const name = (url.searchParams.get('name') || 'menu.pdf').slice(0, 120);
      const dest = P.pdfFile(project);

      /* Staged, then moved into place. Writing straight to source.pdf meant a
         mis-dropped file replaced the real one and — once rejected — was
         deleted, taking the restaurant's original PDF with it. A rejected or
         half-finished upload must leave the previous one exactly as it was. */
      const staged = dest + '.part';
      const size = await H.saveStream(req, staged);

      // an upload that is not a PDF should fail here, not three seconds into
      // a Python traceback
      const head = Buffer.alloc(5);
      const fd = fs.openSync(staged, 'r');
      fs.readSync(fd, head, 0, 5, 0);
      fs.closeSync(fd);
      if (head.toString('latin1', 0, 4) !== '%PDF') {
        fs.rmSync(staged, { force: true });
        return H.json(res, 400, { error: 'That file is not a PDF.' });
      }
      fs.renameSync(staged, dest);

      const job = build.startBuild(project, name);
      console.log(`  admin  building ${project.slug} from ${name} (${(size / 1048576).toFixed(1)} MB)`);
      return H.json(res, 202, { ok: true, job, project: P.publicView(project) });
    }

    if (tail === 'rebuild' && method === 'POST') {
      if (project.type === 'custom') return H.json(res, 409, { error: 'Hand-built menus are not rebuilt here.' });
      const job = build.startBuild(project);
      return H.json(res, 202, { ok: true, job });
    }

    /* Remove the book, keep the project. The address and every printed code
       against it keep working; they land on "not published yet". */
    if (tail === 'pdf' && method === 'DELETE') {
      guardIdle(project);
      P.removeBook(project);
      console.log(`  admin  ${project.slug}: menu removed`);
      return H.json(res, 200, { ok: true, project: P.publicView(project) });
    }

    /* Undo a conversion. The hand-built folder was never touched, so this is
       simply pointing back at it. */
    if (tail === 'revert' && method === 'POST') {
      guardIdle(project);
      P.revertToHandBuilt(project);
      console.log(`  admin  ${project.slug}: reverted to the hand-built menu`);
      return H.json(res, 200, { ok: true, project: P.publicView(project) });
    }

    if (tail === 'build' && method === 'GET') {
      return H.json(res, 200, { job: build.jobOf(project.id), book: project.book || null });
    }

    /* The logo that sits in the middle of the QR code.
     *
     * Normalised to a PNG on the way in rather than stored as whatever was
     * uploaded: the panel draws it onto a canvas, and a stray SVG or a CMYK
     * JPEG would either fail to draw or come out with the wrong colours. */
    if (tail === 'logo' && method === 'POST') {
      const staged = P.logoFile(project) + '.part';
      const size = await H.saveStream(req, staged, 6 << 20);

      const head = fs.readFileSync(staged, { encoding: null }).subarray(0, 12);
      const isPng = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const isJpeg = head[0] === 0xff && head[1] === 0xd8;
      const isWebp = head.subarray(0, 4).toString('latin1') === 'RIFF' &&
                     head.subarray(8, 12).toString('latin1') === 'WEBP';
      if (!isPng && !isJpeg && !isWebp) {
        fs.rmSync(staged, { force: true });
        return H.json(res, 400, { error: 'Please choose a PNG, JPEG or WebP image.' });
      }

      try {
        await build.normaliseLogo(staged, P.logoFile(project));
      } catch (err) {
        fs.rmSync(staged, { force: true });
        return H.json(res, 503, { error: err.message });
      }
      fs.rmSync(staged, { force: true });

      P.update(project, { qr: { useLogo: true } });
      console.log(`  admin  ${project.slug}: QR logo set (${(size / 1024).toFixed(0)} KB in)`);
      return H.json(res, 200, { ok: true, project: P.publicView(project) });
    }

    if (tail === 'logo' && method === 'DELETE') {
      fs.rmSync(P.logoFile(project), { force: true });
      P.update(project, { qr: { useLogo: false } });
      return H.json(res, 200, { ok: true, project: P.publicView(project) });
    }

    if (tail === 'logo' && method === 'GET') {
      if (!P.hasLogo(project)) return H.text(res, 404, 'No logo');
      return H.sendFile(res, P.LOGO_DIR, P.logoFile(project), { cache: 'no-store' });
    }

    if (tail === 'stats' && method === 'GET') {
      const days = Math.min(90, Math.max(7, Number(url.searchParams.get('days')) || 30));
      return H.json(res, 200, stats.overview(project, days));
    }
  }

  return H.json(res, 404, { error: 'No such endpoint.' });
}

/* ─────────────────────────── public menus ─────────────────────────── */

/* What a guest's browser is allowed to ask a project folder for.
 *
 * An allowlist rather than a blocklist: the folders these menus live in were
 * never designed as web roots, so guessing which files are *not* meant to be
 * public is a losing game — the next one added would be public by default.
 * Everything the three booklets actually load is here, and nothing else.
 */
const PUBLIC_DIRS = new Set(['assets', 'data', 'pages']);
const PUBLIC_FILES = new Set([
  'index.html', 'manifest.webmanifest', 'book.json',
  'robots.txt', 'sitemap.xml', 'favicon.ico', 'favicon.png', 'favicon.svg',
]);

function isPublicAsset(rel) {
  const segs = rel.split('/').filter(Boolean);
  if (!segs.length) return false;
  if (segs.some(s => s === '.' || s === '..')) return false;
  if (segs.length === 1) return PUBLIC_FILES.has(segs[0].toLowerCase());
  return PUBLIC_DIRS.has(segs[0].toLowerCase());
}

function serveProject(req, res, project, tail) {
  // an unpublished project is invisible to guests; the panel still links it
  if (project.published === false && !auth.sessionOf(req)) {
    return H.text(res, 404, 'Not found');
  }

  // the two features that are not built yet
  if (tail === 'qr' || tail === 'qr/' || tail === 'order' || tail === 'order/') {
    return H.html(res, 200, comingSoon(project, tail.replace('/', '')));
  }

  /* A hand-built menu is served straight out of its own folder — its viewer,
     its fonts, its dish index, untouched.
   *
   * Straight out of the folder, but not ALL of it. These folders are working
   * directories: they hold build scripts, package.json, a .gitignore, the
   * print-resolution source PDF. Mapping the whole tail into them turned every
   * one of those into a public download for anyone who guessed the name. Only
   * what the booklet actually loads is served. */
  /* The print file, for the Download button in the panel. Signed-in only, for
     both kinds of project — it is the restaurant's own artwork, not something
     to hand to whoever guesses the address. A hand-built folder keeps it under
     the designer's own filename, so it is looked up rather than assumed. */
  if (tail === 'source.pdf') {
    if (!auth.sessionOf(req)) return H.text(res, 404, 'Not found');

    const stored = P.sourcePdf(project);
    if (stored) {
      return H.sendFile(res, P.dirOf(project), stored,
        { download: project.book?.sourceName || path.basename(stored) });
    }

    /* No print file survives for this menu, so one is assembled from the pages
       the flipbook is already drawing. Built once and cached; the first
       request on a thirty-page menu takes a second or two. */
    return build.derivedPdf(project).then(
      file => H.sendFile(res, path.dirname(file), file,
        { download: project.slug + '-menu.pdf' }),
      err => H.text(res, 503, err.message || 'The download could not be prepared.'));
  }

  if (project.type === 'custom') {
    const dir = P.dirOf(project);
    const rel = tail === '' ? 'index.html' : tail.replace(/\/$/, '/index.html');
    if (!isPublicAsset(rel)) return H.text(res, 404, 'Not found');
    return H.sendFile(res, dir, path.join(dir, rel));
  }

  // a generated project with no PDF yet
  if (project.book?.status !== 'ready' && (tail === '' || tail === 'index.html')) {
    return H.html(res, 200, awaitingPdf(project));
  }

  if (tail === '' || tail === 'index.html') {
    return H.sendFile(res, VIEWER_DIR, path.join(VIEWER_DIR, 'index.html'));
  }
  // the shared viewer shell: one copy on disk, served under every project
  if (tail.startsWith('assets/')) {
    return H.sendFile(res, VIEWER_DIR, path.join(VIEWER_DIR, tail));
  }
  // this project's own artwork and index
  if (tail === 'book.json' || tail.startsWith('pages/')) {
    const dir = P.dirOf(project);
    return H.sendFile(res, dir, path.join(dir, tail));
  }
  return H.text(res, 404, 'Not found');
}

/* Shown at a project's address between "created" and "PDF uploaded", so the
   operator can open the link straight away and see something true. */
function awaitingPdf(project) {
  const { escapeHtml } = require('./lib/pages');
  const building = project.book?.status === 'building';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(project.name)}</title>
<meta name="robots" content="noindex">
${building ? '<meta http-equiv="refresh" content="4">' : ''}
<style>
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;background:#0b1511;color:#ece7dd;
       font:400 16px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif;padding:26px;text-align:center}
  h1{font-size:clamp(22px,5vw,28px);margin:0 0 10px;font-weight:600}
  p{margin:0;color:#9aa79d;max-width:38ch}
  .dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:${safeAccent(project)};
       margin-right:8px;animation:pulse 1.4s ease-in-out infinite}
  @keyframes pulse{0%,100%{opacity:.35}50%{opacity:1}}
</style></head>
<body><main>
  <h1>${escapeHtml(project.name)}</h1>
  <p>${building
      ? '<span class="dot"></span>The menu is being built from the PDF. This page refreshes itself.'
      : 'This menu has not been published yet. Upload the PDF in the admin panel and it appears here.'}</p>
</main></body></html>`;
}

/* ─────────────────────────── the front door ─────────────────────────── */

async function handle(req, res) {
  const from = clientIp(req);

  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch {
    return H.text(res, 400, 'Bad request');
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    // a stray % that is not a valid escape — never a real address
    return H.text(res, 400, 'Bad request');
  }
  const parts = pathname.split('/').filter(Boolean);

  /* The URL parser normalises a literal `/a/../b`, but it leaves `%2e%2e`
     encoded — which only becomes `..` once decoded, right here. Rather than
     resolve that and argue about it afterwards, anything still shaped like an
     escape is refused. sendFile() re-checks containment regardless; this is
     the outer of the two locks. */
  if (!S.pathIsSafe(pathname, parts)) {
    console.log(`  block  suspicious path from ${from}: ${req.url}`);
    return H.text(res, 400, 'Bad request');
  }

  const isPanel = parts[0] === 'api' || parts[0] === 'admin';

  /* Which name this server answers to.
   *
   * With MENU_HOSTS set it is that list, for everything. Without it the menus
   * answer to anything — they are public and a restaurant may point any
   * domain at them — while the panel accepts only a name that cannot be
   * owned by an attacker. That second rule is what stops DNS rebinding; see
   * isLocalName() in security.js.
   *
   * The panel's refusal says what to do about it, because the one person who
   * will ever hit it legitimately is an operator who deployed to a domain and
   * has not set MENU_HOSTS yet. */
  if (!S.hostAllowed(req, { panel: isPanel })) {
    const host = S.requestHost(req);
    if (isPanel && !S.HOSTS.length) {
      console.log(`  block  panel request for host "${host}" from ${from} — MENU_HOSTS is not set`);
      return H.text(res, 421,
        `This server does not answer for "${host}".\n\n` +
        `The menus are public and work on any domain. The admin panel is not:\n` +
        `it accepts only an address that cannot be spoofed — an IP, localhost,\n` +
        `or this machine's own name — unless you name your domain explicitly.\n\n` +
        `To use the panel on this domain, restart with:\n` +
        `    MENU_HOSTS=${host.replace(/:\d+$/, '')} node serve.js ...\n`);
    }
    return H.text(res, 421, 'Misdirected request');
  }

  /* Send everything to https where the operator has said the site has a
     certificate. Done before anything else touches the request, so a password
     is never accepted over a plain connection and then redirected afterwards. */
  if (S.FORCE_HTTPS && !isSecure(req)) {
    const host = S.requestHost(req) || 'localhost';
    return H.redirect(res, 'https://' + host + req.url, 308);
  }

  /* The menus are public; the panel is not. Off the LAN it does not exist at
     all — not a 401 that says "keep guessing", but a 404 that says there is
     nothing here. A forwarded port then exposes the menus and only the menus. */
  if (isPanel && !S.adminReachable(from)) {
    console.log(`  block  ${req.method} ${pathname} from ${from} — outside MENU_ADMIN_FROM=${S.ADMIN_FROM}`);
    return H.text(res, 404, 'Not found');
  }

  applyHeaders(res, isPanel ? 'admin' : 'public', req);

  if (pathname === '/ping') {
    console.log(`  ping  from ${from}`);
    return H.text(res, 200, `ok — reached the menu server from ${from}\n`);
  }

  if (parts[0] === 'api') {
    try {
      return await api(req, res, parts, url);
    } catch (err) {
      const code = [400, 401, 403, 404, 409, 429].includes(err.code) ? err.code : 400;
      if (code === 429) res.setHeader('Retry-After', '60');
      return H.json(res, code, { error: err.message || 'Something went wrong.' });
    }
  }

  if (parts[0] === 'admin') {
    /* /admin -> /admin/ — the panel loads admin.css and admin.js relatively,
       so without the trailing slash the browser resolves them against the site
       root and the page comes up blank. */
    if (parts.length === 1 && !pathname.endsWith('/')) return H.redirect(res, '/admin/');
    const rel = parts.slice(1).join('/') || 'index.html';
    const file = /\.[a-z0-9]+$/i.test(rel) ? rel : 'index.html';   // client-side routes
    // never written to the browser's disk cache — a shared PC should not hand
    // the next person the panel out of the back button
    return H.sendFile(res, ADMIN_DIR, path.join(ADMIN_DIR, file), { cache: 'no-store, must-revalidate' });
  }

  // the shared viewer shell, so the panel can reuse its icon and fonts
  if (parts[0] === 'viewer' && parts[1] === 'assets') {
    return H.sendFile(res, VIEWER_DIR, path.join(VIEWER_DIR, parts.slice(1).join('/')));
  }

  // browsers ask for this unprompted on every server-rendered page
  if (pathname === '/favicon.ico') {
    return H.sendFile(res, VIEWER_DIR, path.join(VIEWER_DIR, 'assets', 'img', 'favicon.svg'));
  }

  // the bare host is deliberately empty — no home page, no picker
  if (!parts.length) return H.text(res, 404, 'Not found');

  const project = P.bySlug(parts[0]);
  if (!project) return H.text(res, 404, 'Not found');

  /* /jugnu-menu -> /jugnu-menu/ — the menus reference `assets/...` relatively,
     so without the trailing slash every image resolves against the site root
     and 404s. */
  if (parts.length === 1 && !pathname.endsWith('/')) {
    return H.redirect(res, '/' + project.slug + '/');
  }

  const tail = parts.slice(1).join('/') + (pathname.endsWith('/') && parts.length > 1 ? '/' : '');
  if (tail === '' || tail.endsWith('/') || tail.endsWith('.html')) {
    console.log(`  page  from ${from}  ${pathname}`);

    /* One count per page opened, not per file fetched — a booklet pulls down
       thirty images and none of them is a visit. A signed-in operator checking
       their own menu is not a guest either, so they are not counted. */
    if (req.method === 'GET' && !auth.sessionOf(req)) {
      stats.record(project.id, {
        ip: from,
        ua: req.headers['user-agent'],
        // what a printed table code will carry: /<slug>/?src=qr
        source: (url.searchParams.get('src') || '').toLowerCase(),
      });
    }
  }
  return serveProject(req, res, project, tail);
}

/* Never let one bad request take the whole server down with it. */
module.exports = function router(req, res) {
  handle(req, res).catch(err => {
    console.error(`  500 ${req.method} ${req.url}: ${err.stack || err.message}`);
    if (!res.headersSent) H.text(res, 500, 'Server error');
    else res.destroy();
  });
};
