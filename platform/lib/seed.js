/* First-boot seeding.
 *
 * Three menus were built by hand before this panel existed. They are adopted
 * as projects so the panel is not empty on day one and their public addresses
 * keep working, but they stay type 'custom': the panel lists, renames and
 * links them, and leaves their hand-tuned viewers alone.
 *
 * Runs once. After that the operator owns the list, so a project deleted in
 * the panel does not come back on the next restart.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, save } = require('./db');
const P = require('./projects');

const SEEDS = [
  {
    slug: 'scorpioclub-menu',
    dir: 'scorpio-club',
    name: 'The Scorpio Club',
    tagline: 'Bar & kitchen',
    accent: '#a9762f',
  },
  {
    slug: 'jugnu-menu',
    dir: 'Jugnu-menu',
    name: 'Jugnu Indian Cuisine',
    tagline: 'Indian cuisine',
    accent: '#c9821f',
  },
  {
    slug: 'sonamkitchen-menu',
    dir: 'Sonam-Kitchen',
    name: "Sonam's Kitchen",
    tagline: 'Pure veg · No palm oil · 100% egg free',
    accent: '#3f9b47',
  },
];

/* Each hand-built menu already ships a page index; borrowing the page count
   from it means the card in the panel shows a real number rather than a dash. */
function pageCount(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(P.ROOT, dir, 'data', 'menu.json'), 'utf8'));
    return j.totalPages || (j.pages || []).length || 0;
  } catch { return 0; }
}

function seed() {
  if (db().seeded) return 0;

  let added = 0;
  for (const s of SEEDS) {
    if (P.bySlug(s.slug)) continue;
    if (!fs.existsSync(path.join(P.ROOT, s.dir))) continue;   // folder was moved away

    const pages = pageCount(s.dir);
    db().projects.push({
      id: 'p_' + crypto.randomBytes(6).toString('hex'),
      slug: s.slug,
      name: s.name,
      tagline: s.tagline,
      type: 'custom',
      dir: s.dir,
      theme: { accent: s.accent },
      published: true,
      book: {
        status: 'ready',
        totalPages: pages,
        ratio: 1 / 1.414,
        sourceName: null,
        builtAt: null,
        error: null,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    added++;
  }

  db().seeded = new Date().toISOString();
  save();
  return added;
}

module.exports = { seed, SEEDS };
