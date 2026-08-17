/* What actually happened, per project, per day.
 *
 * The panel shows a dashboard, so there has to be something true to put on it.
 * This counts three things as they happen and nothing else:
 *
 *   views     a guest opened a menu page
 *   visitors  how many distinct people that was, that day
 *   qr        of those, how many arrived from a printed code (?src=qr)
 *
 * Orders are not counted because ordering does not exist yet. The dashboard
 * says so rather than drawing a flat line at zero and letting it look like a
 * measurement.
 *
 * ── on privacy ──
 * No IP address, user agent or path is ever written to disk. "Distinct people"
 * is worked out from a keyed hash of the address and browser, salted with a
 * secret generated on this machine, truncated, and kept only for the day it
 * belongs to. It cannot be turned back into a visitor, it cannot be matched
 * across days, and it is thrown away at midnight. What survives is a count.
 *
 * ── on honesty ──
 * Counting starts the first time this file runs. There is no history before
 * that and none is invented; `collectingSince` is reported so the panel can
 * say how much of the window is real.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { db, save, DIR } = require('./db');

const FILE = path.join(DIR, 'stats.json');
const KEEP_DAYS = 120;
const FLUSH_MS = 15000;

let state = null;
let dirty = false;
let timer = null;

const today = (d = new Date()) =>
  d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

function load() {
  if (state) return state;
  try {
    state = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    state = { version: 1, since: new Date().toISOString(), days: {}, seen: {}, seenDay: today() };
  }
  state.days = state.days || {};
  state.seen = state.seen || {};

  /* The visitor fingerprints belong to one day. Anything left from an earlier
     one is both useless and the only thing here worth deleting, so it goes at
     boot rather than waiting for a request. */
  if (state.seenDay !== today()) { state.seen = {}; state.seenDay = today(); }
  return state;
}

/* Per-install, never leaves the machine. Kept in the main state file so it
   survives restarts — a rotating salt would count every returning visitor as
   a new one after every restart. */
function salt() {
  if (!db().statsSalt) { db().statsSalt = crypto.randomBytes(16).toString('hex'); save(); }
  return db().statsSalt;
}

const fingerprint = (ip, ua) =>
  crypto.createHmac('sha256', salt())
    .update(String(ip) + '|' + String(ua || '') + '|' + today())
    .digest('hex').slice(0, 12);

function flush(sync = false) {
  if (!dirty || !state) return;
  dirty = false;
  const body = JSON.stringify(state);
  try {
    if (sync) fs.writeFileSync(FILE, body);
    else fs.writeFile(FILE, body, () => {});
  } catch (e) {
    console.error('  stats: could not write —', e.message);
  }
}

function schedule() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; flush(); }, FLUSH_MS);
  timer.unref?.();
}

/* Called once per menu page view. Deliberately cheap and never able to fail a
   request: a dashboard is not worth a 500 on a guest's menu. */
function record(projectId, { ip, ua, source } = {}) {
  try {
    const s = load();
    const day = today();
    if (s.seenDay !== day) { s.seen = {}; s.seenDay = day; }

    const bucket = (s.days[projectId] = s.days[projectId] || {});
    const row = (bucket[day] = bucket[day] || { views: 0, uniq: 0, qr: 0 });

    row.views++;
    if (source === 'qr') row.qr++;

    const key = projectId + ':' + fingerprint(ip, ua);
    const seen = (s.seen[projectId] = s.seen[projectId] || []);
    if (!seen.includes(key)) {
      // a busy day is hundreds, not millions; an array is the right size of tool
      if (seen.length < 20000) seen.push(key);
      row.uniq++;
    }

    prune(bucket);
    dirty = true;
    schedule();
  } catch { /* never let counting break serving */ }
}

function prune(bucket) {
  const keys = Object.keys(bucket);
  if (keys.length <= KEEP_DAYS) return;
  keys.sort();
  for (const k of keys.slice(0, keys.length - KEEP_DAYS)) delete bucket[k];
}

/* The series the dashboard draws, plus the window before it so a change can be
   stated as a change rather than as a bare number. */
function series(projectId, days = 30) {
  const s = load();
  const bucket = s.days[projectId] || {};
  const out = [];
  const now = new Date();

  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const key = today(d);
    const row = bucket[key] || {};
    out.push({ date: key, views: row.views || 0, visitors: row.uniq || 0, qr: row.qr || 0 });
  }

  const prev = { views: 0, visitors: 0, qr: 0 };
  for (let i = days * 2 - 1; i >= days; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const row = bucket[today(d)] || {};
    prev.views += row.views || 0;
    prev.visitors += row.uniq || 0;
    prev.qr += row.qr || 0;
  }

  const totals = out.reduce((a, r) => ({
    views: a.views + r.views, visitors: a.visitors + r.visitors, qr: a.qr + r.qr,
  }), { views: 0, visitors: 0, qr: 0 });

  return { series: out, totals, previous: prev, collectingSince: s.since };
}

/* Everything for one project's overview, in one call. */
function overview(project, days = 30) {
  const s = series(project.id, days);
  const created = project.createdAt ? new Date(project.createdAt) : null;
  const ageDays = created ? Math.max(0, Math.floor((Date.now() - created.getTime()) / 86400000)) : null;

  return {
    ...s,
    days,
    createdAt: project.createdAt || null,
    ageDays,
    builtAt: project.book?.builtAt || null,
    totalPages: project.book?.totalPages || 0,
    dishes: project.book?.dishes || 0,
    /* Stated plainly so the panel never has to imply a measurement it does not
       have. Ordering has no source of truth yet. */
    ordersAvailable: false,
  };
}

for (const sig of ['exit', 'SIGINT', 'SIGTERM']) {
  process.on(sig, () => flush(true));
}

module.exports = { record, series, overview, FILE };
