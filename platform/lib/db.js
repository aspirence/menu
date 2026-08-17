/* The whole platform's state in one JSON file.
 *
 * There are three restaurants today and there will not be three thousand, so a
 * file read into memory at boot and written back atomically is the right size
 * of tool. No database to install, nothing to keep running, and the operator
 * can open data/db.json in Notepad and see exactly what the system believes.
 *
 * Writes go to a temp file and are renamed over the real one, so a crash
 * mid-write leaves the previous good copy rather than a half-written file.
 * Writes are also serialised through one promise chain: two admins saving at
 * the same moment queue instead of clobbering each other.
 */
const fs = require('fs');
const path = require('path');

/* Overridable so a throwaway instance can be run against its own state — a
   test, or a second copy on another port — without touching the real one. */
const DIR = process.env.MENU_DATA_DIR
  ? path.resolve(process.env.MENU_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'db.json');

const EMPTY = {
  version: 1,
  admin: null,        // { user, salt, hash, createdAt } — set by first-run setup
  sessions: {},       // token -> { user, createdAt, expiresAt }
  projects: [],       // see platform/lib/projects.js for the shape
};

let state = null;
let queue = Promise.resolve();

function load() {
  if (state) return state;
  fs.mkdirSync(DIR, { recursive: true });
  try {
    state = { ...EMPTY, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch {
    // missing or corrupt — start clean rather than refusing to boot
    state = structuredClone(EMPTY);
  }
  return state;
}

/* Callers mutate the object they get back and then call save(). That is a
   deliberate shortcut: one process, one writer, and every mutation site is in
   this repo. */
const db = () => load();

function save() {
  const snapshot = JSON.stringify(load(), null, 2);
  queue = queue.then(() => new Promise(resolve => {
    const tmp = FILE + '.' + process.pid + '.tmp';
    fs.writeFile(tmp, snapshot, err => {
      if (err) { console.error('  db: write failed —', err.message); return resolve(); }
      fs.rename(tmp, FILE, e2 => {
        if (e2) console.error('  db: rename failed —', e2.message);
        resolve();
      });
    });
  }));
  return queue;
}

/* ─────────────────────────── one writer only ───────────────────────────
 *
 * The state is a file read into memory at boot and written back whole. Two
 * processes doing that both hold their own copy, and whichever saves last
 * silently erases the other's projects — and nothing about it looks like an
 * error at the time.
 *
 * Ports 80 and 8080 collide and are skipped harmlessly, so a second copy
 * started with a different argv port would otherwise come up looking perfectly
 * healthy while quietly sharing this file. It is refused instead.
 *
 * A lock left behind by a process that was killed is not honoured: the PID
 * inside it is checked, and a stale one is taken over rather than needing to
 * be deleted by hand.
 */
const LOCK = path.join(DIR, '.lock');
let held = false;

function claim() {
  fs.mkdirSync(DIR, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(LOCK, 'wx');       // fails if it already exists
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      held = true;
      return { ok: true };
    } catch (e) {
      if (e.code !== 'EEXIST') return { ok: true, note: `lock unavailable (${e.code})` };

      const pid = Number(String(fs.readFileSync(LOCK, 'utf8')).trim());
      if (pid && pid !== process.pid && alive(pid)) {
        return { ok: false, pid };
      }
      // the holder is gone — clear it and take the lock on the next pass
      try { fs.rmSync(LOCK, { force: true }); } catch { return { ok: true }; }
    }
  }
  return { ok: true };
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }      // exists but owned by someone else
}

function release() {
  if (!held) return;
  held = false;
  try { fs.rmSync(LOCK, { force: true }); } catch { /* going away anyway */ }
}

for (const sig of ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(sig, () => {
    release();
    if (sig !== 'exit') process.exit(0);
  });
}

module.exports = { db, save, FILE, DIR, claim, release };
