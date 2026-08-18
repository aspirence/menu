/* The project model.
 *
 * A project is one restaurant. It owns a public address (`/<slug>/`) and three
 * features:
 *
 *   menu   — the 3D flipbook. Live. Built from an uploaded PDF.
 *   qr     — a printable QR code for the table. Coming soon.
 *   order  — ordering straight from the table. Coming soon.
 *
 * Two kinds of project exist:
 *
 *   flipbook — created in the admin panel. Its artwork lives in
 *              projects/<slug>/ and is served through the shared viewer.
 *   custom   — one of the three hand-built menus that predate this panel.
 *              It keeps its own tuned viewer, fonts and dish index; the panel
 *              lists and links it but does not regenerate it, because that
 *              would throw away work the generic builder cannot reproduce.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, save } = require('./db');

const ROOT = path.join(__dirname, '..', '..');
const PROJECTS_DIR = path.join(ROOT, 'projects');

/* Addresses the platform itself answers on, plus the folders already sitting
   in the repo root. A project may never claim one of these. */
const RESERVED = new Set([
  'admin', 'api', 'platform', 'projects', 'viewer', 'assets', 'static',
  'ping', 'favicon.ico', 'robots.txt', 'sitemap.xml', 'node_modules', 'build', 'data',
]);

const FEATURES = [
  { key: 'menu', label: 'Digital Menu', state: 'live', blurb: '3D flipbook built from your PDF' },
  { key: 'qr', label: 'QR Code', state: 'live', blurb: 'Printable table codes that count their scans' },
  { key: 'order', label: 'Ordering', state: 'soon', blurb: 'Order from the table' },
];

const nowIso = () => new Date().toISOString();
const all = () => db().projects;
const bySlug = slug => all().find(p => p.slug === String(slug || '').toLowerCase()) || null;
const dirOf = p => (p.type === 'custom' ? path.join(ROOT, p.dir) : path.join(PROJECTS_DIR, p.slug));
const pagesDir = p => path.join(dirOf(p), 'pages');
/* Where the page artwork actually sits. The generated projects keep it in
   pages/; the hand-built ones under assets/pages/, which is what their own
   viewers reference. */
const artworkDir = p => (p.type === 'custom'
  ? path.join(dirOf(p), 'assets', 'pages')
  : path.join(dirOf(p), 'pages'));

/* The logo a QR code carries in its middle. Kept with the platform's own state
   rather than in the restaurant's folder — a hand-built folder belongs to
   whoever built it, and nothing here should leave files in it. */
const LOGO_DIR = path.join(require('./db').DIR, 'logos');
const logoFile = p => path.join(LOGO_DIR, p.id + '.png');
const hasLogo = p => fs.existsSync(logoFile(p));
const bookFile = p => path.join(dirOf(p), 'book.json');
const pdfFile = p => path.join(dirOf(p), 'source.pdf');

/* "Sonam's Kitchen!" -> "sonams-kitchen" */
function slugify(s) {
  return String(s || '')
    // decompose, then drop the accent marks: "Café" -> "cafe"
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/* Rejects rather than silently rewrites: an operator who typed an address
   should be told it will not work, not handed a different one. */
function checkSlug(slug, { ignoreId = null } = {}) {
  if (!slug) throw new Error('An address is required.');
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug)) {
    throw new Error('The address may use only lowercase letters, numbers and hyphens.');
  }
  if (slug.length < 2 || slug.length > 60) throw new Error('The address must be 2–60 characters.');
  if (RESERVED.has(slug)) throw new Error(`"${slug}" is reserved by the system.`);
  /* Windows still resolves these to devices wherever they appear as a filename,
     so a project folder named `con` or `nul` would behave in ways no amount of
     path checking upstream can fix. */
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(slug)) {
    throw new Error(`"${slug}" is a reserved Windows device name.`);
  }
  if (all().some(p => p.slug === slug && p.id !== ignoreId)) {
    throw new Error(`Another project already uses "${slug}".`);
  }
  /* A folder sitting in the repo root under this name would shadow the
     project, or be shadowed by it. The one allowed overlap is a custom
     project pointing at its own folder — on Windows `Jugnu-menu` and
     `jugnu-menu` are the same path, and that is exactly the pairing the three
     seeded menus have. */
  const clash = path.join(ROOT, slug);
  const mine = all().find(p => p.id === ignoreId);
  const ownsClash = mine && mine.type === 'custom' &&
    path.resolve(ROOT, mine.dir).toLowerCase() === path.resolve(clash).toLowerCase();
  if (fs.existsSync(clash) && !ownsClash) {
    throw new Error(`A folder named "${slug}" already exists in the site root.`);
  }
  return slug;
}

function create({ name, slug, tagline = '', accent = '#a9762f' }) {
  const clean = String(name || '').trim();
  if (clean.length < 2) throw new Error('A project name is required.');

  const address = checkSlug(slugify(slug || clean));
  const project = {
    id: 'p_' + crypto.randomBytes(6).toString('hex'),
    slug: address,
    name: clean,
    tagline: String(tagline || '').trim().slice(0, 140),
    type: 'flipbook',
    theme: { accent: /^#[0-9a-f]{6}$/i.test(accent) ? accent : '#a9762f' },
    published: true,
    book: { status: 'empty', totalPages: 0, ratio: 1 / 1.414, sourceName: null, builtAt: null, error: null },
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  fs.mkdirSync(pagesDir(project), { recursive: true });
  all().push(project);
  save();
  return project;
}

function update(project, patch) {
  if (patch.name !== undefined) {
    const n = String(patch.name).trim();
    if (n.length < 2) throw new Error('A project name is required.');
    project.name = n;
  }
  if (patch.tagline !== undefined) project.tagline = String(patch.tagline).trim().slice(0, 140);

  /* What the printed table code points at, and how it is drawn.
   *
   * The link is stored rather than derived because a restaurant may want the
   * code to open something other than the menu it sits on — a booking page, a
   * review link, one project's code pointing at another's seasonal menu. It
   * defaults to this menu's own address, and whatever it is, ?src=qr on the
   * end is what makes a scan countable on the Overview page. */
  if (patch.qr !== undefined && patch.qr !== null) {
    const q = patch.qr;
    const next = { ...(project.qr || {}) };

    if (q.link !== undefined) {
      const link = String(q.link || '').trim().slice(0, 800);
      if (link && !/^https?:\/\//i.test(link)) {
        throw new Error('The link must start with http:// or https://');
      }
      next.link = link;
    }
    if (q.useLogo !== undefined) next.useLogo = !!q.useLogo;
    if (q.dark !== undefined && /^#[0-9a-f]{6}$/i.test(q.dark)) next.dark = q.dark;
    if (q.light !== undefined && /^#[0-9a-f]{6}$/i.test(q.light)) next.light = q.light;
    if (q.scale !== undefined) next.scale = Math.max(4, Math.min(24, Number(q.scale) || 10));
    if (q.logoPct !== undefined) next.logoPct = Math.max(10, Math.min(30, Number(q.logoPct) || 22));

    project.qr = next;
  }
  if (patch.published !== undefined) project.published = !!patch.published;
  if (patch.accent !== undefined && /^#[0-9a-f]{6}$/i.test(patch.accent)) {
    project.theme = { ...project.theme, accent: patch.accent };
  }

  /* Renaming the address moves the folder with it, so the artwork the book.json
     points at keeps resolving. Custom projects keep their original folder name
     and only change the address they answer on. */
  if (patch.slug !== undefined) {
    const next = checkSlug(slugify(patch.slug), { ignoreId: project.id });
    if (next !== project.slug && project.type === 'flipbook') {
      const from = path.join(PROJECTS_DIR, project.slug);
      const to = path.join(PROJECTS_DIR, next);
      if (fs.existsSync(from)) fs.renameSync(from, to);
    }
    project.slug = next;
  }

  project.updatedAt = nowIso();
  save();
  return project;
}

/* Removes the row, and the generated artwork with it. A custom project's
   hand-built folder is left on disk untouched — unlisting it from the panel
   should never delete work this panel did not create. */
function remove(project) {
  const i = all().findIndex(p => p.id === project.id);
  if (i < 0) return;
  all().splice(i, 1);
  save();

  if (project.type === 'flipbook') {
    const dir = path.join(PROJECTS_DIR, project.slug);
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch (e) { console.error(`  could not remove ${dir}: ${e.message}`); }
  }
}

/* The PDF this menu came from, if there is one to hand.
 *
 * A generated project always has source.pdf — the panel put it there. A
 * hand-built one keeps its print file loose in its own folder under whatever
 * the designer called it, and two of the three are too large to be committed
 * at all, so it may simply not be present. Whichever it is, the panel needs to
 * know before it offers a download button that would 404.
 */
function sourcePdf(p) {
  const dir = dirOf(p);
  if (p.type !== 'custom') {
    const f = path.join(dir, 'source.pdf');
    return fs.existsSync(f) ? f : null;
  }
  try {
    const hit = fs.readdirSync(dir).find(n => n.toLowerCase().endsWith('.pdf'));
    return hit ? path.join(dir, hit) : null;
  } catch { return null; }
}

/* The thumbnail of page one, for the card in the panel.
 *
 * The two kinds of project file their artwork differently — the generic
 * builder writes pages/thumbs/p01.webp, while the hand-built menus name theirs
 * assets/pages/thumbs/t01.webp — and the panel should not have to know that.
 * Checked on disk so a card never points at a missing image. */
function coverUrl(p) {
  const rel = p.type === 'custom'
    ? path.join('assets', 'pages', 'thumbs', 't01.webp')
    : path.join('pages', 'thumbs', 'p01.webp');
  if (!fs.existsSync(path.join(dirOf(p), rel))) return null;
  return '/' + p.slug + '/' + rel.split(path.sep).join('/');
}

/* What the admin panel and the public pages are allowed to see. Nothing here
   is secret, but the on-disk row carries paths that the browser has no use
   for, so the shape is explicit rather than a spread. */
function publicView(p) {
  return {
    cover: coverUrl(p),
    // set when a hand-built menu was replaced by an upload: the way back
    handBuiltDir: p.handBuiltDir || null,
    /* The Download button always has something to point at: the stored print
       file if there is one, otherwise a PDF rebuilt from the pages. */
    hasSourcePdf: !!sourcePdf(p),
    canDownload: !!sourcePdf(p) || fs.existsSync(artworkDir(p)),
    qr: {
      link: p.qr?.link || '',
      useLogo: !!p.qr?.useLogo,
      dark: p.qr?.dark || '#000000',
      light: p.qr?.light || '#ffffff',
      scale: p.qr?.scale || 10,
      logoPct: p.qr?.logoPct || 22,
      hasLogo: hasLogo(p),
    },
    id: p.id,
    slug: p.slug,
    name: p.name,
    tagline: p.tagline || '',
    type: p.type,
    theme: p.theme || { accent: '#a9762f' },
    published: p.published !== false,
    url: '/' + p.slug + '/',
    book: p.book || { status: 'empty', totalPages: 0 },
    features: FEATURES.map(f => ({
      ...f,
      // a flipbook with no PDF yet is live-but-empty; say so plainly
      state: f.key === 'menu'
        ? (p.type === 'custom' || p.book?.status === 'ready' ? 'live' : 'empty')
        : f.state,
    })),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

/* Turn a hand-built menu into one the panel builds.
 *
 * The three original folders are somebody's tuned work, so the panel refused
 * to touch them at all. That was too strict: a restaurant that reprints its
 * menu should be able to upload the new PDF without needing the person who
 * wrote the build script.
 *
 * So it is allowed, and made reversible instead of made safe by refusal. The
 * original folder is not modified and not deleted — the project simply stops
 * pointing at it and starts pointing at a generated one. `handBuiltDir`
 * remembers the way back.
 */
function convertToFlipbook(project) {
  if (project.type !== 'custom') return project;
  project.handBuiltDir = project.dir;
  project.type = 'flipbook';
  project.book = { status: 'empty', totalPages: 0, ratio: 1 / 1.414, sourceName: null, builtAt: null, error: null };
  fs.mkdirSync(pagesDir(project), { recursive: true });
  project.updatedAt = nowIso();
  save();
  return project;
}

/* Point it back at the folder it came from. The generated artwork is thrown
   away; the hand-built folder was never touched, so it simply resumes. */
function revertToHandBuilt(project) {
  if (!project.handBuiltDir) throw new Error('This project was not hand-built.');
  const generated = path.join(PROJECTS_DIR, project.slug);

  project.dir = project.handBuiltDir;
  project.type = 'custom';
  delete project.handBuiltDir;
  project.book = {
    status: 'ready', totalPages: countHandBuiltPages(project.dir),
    ratio: 1 / 1.414, sourceName: null, builtAt: null, error: null,
  };
  project.updatedAt = nowIso();
  save();

  try { fs.rmSync(generated, { recursive: true, force: true }); }
  catch (e) { console.error(`  could not remove ${generated}: ${e.message}`); }
  return project;
}

function countHandBuiltPages(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'data', 'menu.json'), 'utf8'));
    return j.totalPages || (j.pages || []).length || 0;
  } catch { return 0; }
}

/* Take the book away without taking the project with it. The address stays,
   the settings stay, and any QR code already printed against it keeps
   resolving — to the "not published yet" page rather than to a 404. */
function removeBook(project) {
  if (project.type !== 'flipbook') throw new Error('This menu was not built from an upload.');
  const dir = dirOf(project);
  for (const target of ['pages', 'book.json', 'source.pdf', 'source.pdf.part']) {
    try { fs.rmSync(path.join(dir, target), { recursive: true, force: true }); }
    catch (e) { console.error(`  could not remove ${target}: ${e.message}`); }
  }
  project.book = { status: 'empty', totalPages: 0, ratio: 1 / 1.414, sourceName: null, builtAt: null, error: null };
  project.updatedAt = nowIso();
  save();
  return project;
}

module.exports = {
  ROOT, PROJECTS_DIR, RESERVED, FEATURES,
  all, bySlug, dirOf, pagesDir, bookFile, pdfFile,
  slugify, checkSlug, create, update, remove, publicView, sourcePdf, artworkDir,
  LOGO_DIR, logoFile, hasLogo,
  convertToFlipbook, revertToHandBuilt, removeBook,
};
