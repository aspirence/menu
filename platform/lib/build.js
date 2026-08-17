/* Drives the PDF → flipbook conversion.
 *
 * The rendering itself is Python (PyMuPDF for the raster, Pillow for WebP) —
 * the same toolchain the three hand-built menus were made with, so a book
 * produced by the panel looks like a book produced by hand. Node's job is to
 * spawn it, follow its progress, and write the result back onto the project.
 *
 * One build per project at a time. Jobs live in memory: if the server is
 * restarted mid-build the project is marked failed on next boot rather than
 * left claiming to be building forever.
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { save } = require('./db');
const P = require('./projects');

const WORKER = path.join(__dirname, '..', 'worker', 'pdf2book.py');

/* A crafted PDF can make a renderer work forever — a page whose dimensions are
   enormous, or one that recurses. The operator is the only one who can start a
   build, so this is not a hostile-input defence so much as a promise that the
   server never ends up with a Python process it cannot account for. */
const BUILD_TIMEOUT = 10 * 60 * 1000;

/* Two at a time. Rendering is CPU-bound, and a fleet of concurrent builds
   would starve the server that is meant to be serving menus while they run. */
const MAX_CONCURRENT = 2;

/* projectId -> { status, done, total, error, startedAt, finishedAt } */
const jobs = new Map();

const running = () => [...jobs.values()].filter(j => j.status === 'building').length;

/* Windows installs Python as `py`, most everything else as `python3`. Probing
   once at boot and caching keeps every build from paying for the search. */
let interpreter;
function findPython() {
  if (interpreter !== undefined) return interpreter;
  for (const [cmd, pre] of [['python', []], ['py', ['-3']], ['python3', []]]) {
    try {
      /* Ask the interpreter where it actually lives, and use that absolute
         path from then on.
       *
       * On Windows a bare command name is searched for in the *working
       * directory* before PATH. The working directory here is the repo root,
       * which is also where uploaded artwork lands — so spawning `python` by
       * name meant a file called python.exe appearing beside serve.js would be
       * run instead of the real one. An absolute path cannot be shadowed. */
      const r = spawnSync(cmd, [...pre, '-c',
        'import pymupdf, PIL, sys; sys.stdout.write(sys.executable)'],
        { timeout: 30000, encoding: 'utf8', windowsHide: true });
      if (r.status !== 0) continue;

      const exe = String(r.stdout || '').trim();
      if (exe && path.isAbsolute(exe) && fs.existsSync(exe)) {
        return (interpreter = { cmd: exe, pre: [], via: cmd });
      }
      // it works but will not say where it is; fall back to the name
      return (interpreter = { cmd, pre, via: cmd });
    } catch { /* not on PATH — try the next one */ }
  }
  return (interpreter = null);
}

/* Told to the admin panel so a missing dependency reads as a clear sentence
   rather than as a build that mysteriously fails. */
function toolchain() {
  const py = findPython();
  return py
    ? { ok: true, detail: `${py.cmd} ${py.pre.join(' ')}`.trim() }
    : {
        ok: false,
        detail: 'Python with PyMuPDF and Pillow was not found on PATH. ' +
                'Install it with:  pip install pymupdf pillow',
      };
}

const jobOf = id => jobs.get(id) || null;

function finish(project, patch) {
  project.book = { ...project.book, ...patch };
  project.updatedAt = new Date().toISOString();
  save();
}

/* Kicks off a build and returns immediately — the upload response should not
   wait on a 60-page render. The panel polls the job for progress. */
function startBuild(project, sourceName) {
  const current = jobs.get(project.id);
  if (current && current.status === 'building') {
    throw new Error('A build for this project is already running.');
  }
  if (running() >= MAX_CONCURRENT) {
    throw new Error(`${MAX_CONCURRENT} books are already being built. Try again in a moment.`);
  }

  const py = findPython();
  if (!py) {
    const t = toolchain();
    finish(project, { status: 'failed', error: t.detail });
    throw new Error(t.detail);
  }

  const outDir = P.dirOf(project);
  const src = P.pdfFile(project);
  if (!fs.existsSync(src)) throw new Error('No PDF has been uploaded for this project.');

  const job = { status: 'building', done: 0, total: 0, error: null, startedAt: Date.now(), finishedAt: null };
  jobs.set(project.id, job);
  finish(project, { status: 'building', error: null, sourceName: sourceName || project.book?.sourceName || null });

  /* No shell, and every argument its own array element — so nothing in a path
     (a space, a quote, an ampersand) can ever be read as a command. This is
     the only place the platform starts a process, and only a signed-in
     operator can reach it.
   *
   * Python's `-I` was tried here and removed: it also ignores PYTHON*
   * variables, which is where the UTF-8 settings live, and it drops the user
   * site directory, so a `pip install --user` of PyMuPDF would stop being
   * found. `-X utf8` carries the encoding on the command line instead, where
   * isolation cannot strip it. */
  const child = spawn(py.cmd, [...py.pre, '-X', 'utf8', WORKER, src, outDir], {
    cwd: P.ROOT,
    shell: false,
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  });

  /* A build that has stopped making progress is killed rather than left
     holding a slot forever. */
  const killer = setTimeout(() => {
    if (job.status !== 'building') return;
    job.error = `The converter ran for over ${Math.round(BUILD_TIMEOUT / 60000)} minutes and was stopped.`;
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }, BUILD_TIMEOUT);
  killer.unref?.();

  let tail = '';
  let stderr = '';
  let result = null;

  child.stdout.on('data', chunk => {
    tail += chunk.toString('utf8');
    /* Progress lines are tiny. A partial line that keeps growing means the
       worker is printing something that is not our protocol, and holding it
       all in memory would be the only harm it could do. */
    if (tail.length > 64 * 1024) tail = tail.slice(-1024);
    const lines = tail.split('\n');
    tail = lines.pop();                    // keep the partial line for next time
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      let msg;
      try { msg = JSON.parse(s); } catch { continue; }
      if (msg.error) { job.error = msg.error; continue; }
      if (msg.phase === 'start') job.total = msg.total || 0;
      if (msg.phase === 'render') { job.done = msg.done || 0; job.total = msg.total || job.total; }
      if (msg.phase === 'done') result = msg;
    }
  });

  child.stderr.on('data', c => { stderr = (stderr + c.toString('utf8')).slice(-2000); });

  child.on('error', err => {
    clearTimeout(killer);
    job.status = 'failed';
    job.error = `Could not start Python (${err.message}).`;
    job.finishedAt = Date.now();
    finish(project, { status: 'failed', error: job.error });
  });

  child.on('close', code => {
    clearTimeout(killer);
    if (job.status !== 'building') return;   // already settled by 'error'
    job.finishedAt = Date.now();

    if (code === 0 && result) {
      job.status = 'ready';
      job.done = result.totalPages;
      job.total = result.totalPages;
      job.dishes = result.dishes || 0;

      const builtAt = new Date().toISOString();
      stampBook(project, builtAt);
      finish(project, {
        status: 'ready',
        totalPages: result.totalPages,
        ratio: result.ratio || 1 / 1.414,
        dishes: result.dishes || 0,
        builtAt,
        error: null,
      });
      console.log(`  built  ${project.slug}: ${result.totalPages} pages, ${result.dishes || 0} dishes`);
    } else {
      job.status = 'failed';
      job.error = job.error || stderr.trim().split('\n').pop() ||
                  `The converter exited with code ${code}.`;
      finish(project, { status: 'failed', error: job.error });
      console.log(`  build failed  ${project.slug}: ${job.error}`);
    }
  });

  return job;
}

/* The worker leaves builtAt null because Node owns the clock — the viewer uses
   it to bust its own cache after a re-upload. */
function stampBook(project, builtAt) {
  const file = P.bookFile(project);
  try {
    const book = JSON.parse(fs.readFileSync(file, 'utf8'));
    book.builtAt = builtAt;
    book.name = project.name;
    book.tagline = project.tagline || '';
    book.accent = project.theme?.accent || '#a9762f';
    fs.writeFileSync(file, JSON.stringify(book, null, 1));
  } catch (e) {
    console.error(`  could not stamp ${file}: ${e.message}`);
  }
}

/* Re-stamps name/tagline/accent onto an existing book without re-rendering, so
   renaming a restaurant does not mean re-uploading its PDF. */
function refreshBookMeta(project) {
  if (project.type !== 'flipbook' || project.book?.status !== 'ready') return;
  stampBook(project, project.book.builtAt || new Date().toISOString());
}

/* A build cannot survive a restart, so anything still claiming to be building
   at boot is stale. */
function reconcileOnBoot() {
  for (const p of P.all()) {
    if (p.book && p.book.status === 'building') {
      p.book.status = fs.existsSync(P.bookFile(p)) ? 'ready' : 'failed';
      if (p.book.status === 'failed') p.book.error = 'The server restarted while this book was being built.';
    }
  }
  save();
}

/* ─────────────────── a downloadable PDF, rebuilt from the pages ───────────
 *
 * Two of the three hand-built menus never had their print PDF committed, so a
 * Download button had nothing to offer for them. Every menu does have its page
 * artwork though — it is what the flipbook is drawn from — so the file is
 * assembled from that on first request and kept.
 *
 * Cached beside the platform's own state rather than inside the restaurant's
 * folder: a hand-built folder is somebody else's directory and this should not
 * leave anything in it. The cache is rebuilt whenever the artwork is newer.
 */
const DERIVED = path.join(require('./db').DIR, 'derived');
const PAGES2PDF = path.join(__dirname, '..', 'worker', 'pages2pdf.py');
const pending = new Map();

function newestPageTime(dir) {
  try {
    return fs.readdirSync(dir)
      .filter(n => /^p\d{2,3}\./i.test(n))
      .reduce((t, n) => Math.max(t, fs.statSync(path.join(dir, n)).mtimeMs), 0);
  } catch { return 0; }
}

function derivedPdf(project) {
  const src = P.artworkDir(project);
  const out = path.join(DERIVED, project.id + '.pdf');

  let fresh = false;
  try { fresh = fs.statSync(out).mtimeMs >= newestPageTime(src); } catch { /* absent */ }
  if (fresh) return Promise.resolve(out);

  // one build per project, however many tabs ask at once
  if (pending.has(project.id)) return pending.get(project.id);

  const py = findPython();
  if (!py) return Promise.reject(new Error(toolchain().detail));

  const job = new Promise((resolve, reject) => {
    fs.mkdirSync(DERIVED, { recursive: true });
    const child = spawn(py.cmd, [...py.pre, '-X', 'utf8', PAGES2PDF, src, out], {
      cwd: P.ROOT, shell: false, windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });

    let last = '';
    child.stdout.on('data', c => { last = (last + c.toString('utf8')).slice(-4000); });
    const killer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 3 * 60 * 1000);
    killer.unref?.();

    child.on('error', err => { clearTimeout(killer); reject(new Error(`Could not start Python (${err.message}).`)); });
    child.on('close', code => {
      clearTimeout(killer);
      if (code === 0 && fs.existsSync(out)) return resolve(out);
      let why = 'The download could not be prepared.';
      for (const line of last.split('\n')) {
        try { const m = JSON.parse(line); if (m.error) why = m.error; } catch { /* not ours */ }
      }
      reject(new Error(why));
    });
  }).finally(() => pending.delete(project.id));

  pending.set(project.id, job);
  return job;
}

/* Shared plumbing for the one-shot Python helpers — the PDF assembler above and
   the logo normaliser below both just want "run this script, tell me if it
   worked, and never hang". */
function runWorker(script, args, { timeout = 60000 } = {}) {
  const py = findPython();
  if (!py) return Promise.reject(new Error(toolchain().detail));

  return new Promise((resolve, reject) => {
    const child = spawn(py.cmd, [...py.pre, '-X', 'utf8', script, ...args], {
      cwd: P.ROOT, shell: false, windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    let out = '';
    child.stdout.on('data', c => { out = (out + c.toString('utf8')).slice(-4000); });

    const killer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeout);
    killer.unref?.();

    child.on('error', err => { clearTimeout(killer); reject(new Error(`Could not start Python (${err.message}).`)); });
    child.on('close', code => {
      clearTimeout(killer);
      if (code === 0) return resolve(out);
      let why = 'That step could not be completed.';
      for (const line of out.split('\n')) {
        try { const m = JSON.parse(line); if (m.error) why = m.error; } catch { /* not ours */ }
      }
      reject(new Error(why));
    });
  });
}

const LOGO_WORKER = path.join(__dirname, '..', 'worker', 'logo.py');
const normaliseLogo = (src, out) => runWorker(LOGO_WORKER, [src, out], { timeout: 45000 });

module.exports = {
  startBuild, jobOf, toolchain, reconcileOnBoot, refreshBookMeta, derivedPdf,
  normaliseLogo,
};
