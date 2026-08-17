/* Superadmin login.
 *
 * One account, created on first visit to /admin (the setup screen), stored as
 * a scrypt hash — never the password itself. Logging in mints a random token
 * kept in an httpOnly cookie; the token is the only thing the browser ever
 * holds, and it is compared in constant time.
 *
 * Node's own crypto does all of this, so the platform still installs nothing.
 */
const crypto = require('crypto');
const { db, save } = require('./db');
const S = require('./security');

const DAY = 24 * 60 * 60 * 1000;
/* Twelve hours idle, seven days absolute. A flat thirty-day cookie meant a
   token lifted off a browser stayed good for a month; a session that has to be
   used to stay alive, and dies outright after a week, closes that window
   without making the operator sign in constantly. */
const IDLE_TTL = 12 * 60 * 60 * 1000;
const ABSOLUTE_TTL = 7 * DAY;
const COOKIE = 'menu_admin';

/* N=16384 is scrypt's common floor. New accounts are hashed harder than that:
   this server verifies a handful of logins a day, so ~100ms per attempt is
   invisible to the operator while multiplying the cost of cracking the stored
   hash offline.
 *
 * The parameters are written next to the hash rather than assumed, so raising
 * them here never locks out an account created under the old ones. An existing
 * password is re-hashed at the next successful sign-in, when the plaintext is
 * in hand and can be checked first. */
const SCRYPT = { N: 65536, r: 8, p: 1 };
const LEGACY_SCRYPT = { N: 16384, r: 8, p: 1 };

const paramsOf = a => a.scrypt || LEGACY_SCRYPT;

/* Asynchronous, not scryptSync.
 *
 * This is a single-threaded server that also serves the menus. scryptSync at
 * these parameters occupies the event loop for something like a tenth of a
 * second — nothing at all for one sign-in, but it is the whole process that
 * stops, so a handful of attempts arriving together would visibly stall a
 * guest's page turning at the table. crypto.scrypt hands the work to libuv's
 * threadpool instead, and the server keeps answering while it runs.
 *
 * Raising N made the synchronous version worse, not better; moving it off the
 * loop is what makes the harder parameters affordable. */
/* Moving scrypt off the event loop moved it onto libuv's threadpool, which is
 * four threads by default and is also where every file read goes. Left
 * unbounded, enough simultaneous sign-in attempts — from enough different
 * addresses that the per-IP limiter never trips — would occupy all four and
 * the menus would stall behind them, which is the same denial of service by a
 * different door.
 *
 * So hashing gets a lane of its own: two at a time, a short queue behind that,
 * and a plain refusal once even the queue is full. Refusing a sign-in under
 * load is a far better failure than a restaurant's menu not opening.
 */
const HASH_PARALLEL = 2;
const HASH_QUEUE_MAX = 24;
let hashRunning = 0;
const hashQueue = [];

function pump() {
  while (hashRunning < HASH_PARALLEL && hashQueue.length) {
    const job = hashQueue.shift();
    hashRunning++;
    crypto.scrypt(job.password, job.salt, 64, { ...job.params, maxmem: 256 * 1024 * 1024 },
      (err, buf) => {
        hashRunning--;
        if (err) job.reject(err);
        else job.resolve(buf.toString('hex'));
        pump();
      });
  }
}

const hash = (password, salt, params = SCRYPT) =>
  new Promise((resolve, reject) => {
    if (hashQueue.length >= HASH_QUEUE_MAX) {
      const e = new Error('The server is busy. Try signing in again in a moment.');
      e.code = 429;
      return reject(e);
    }
    hashQueue.push({ password, salt, params, resolve, reject });
    pump();
  });

const isSetUp = () => !!db().admin;

/* One place that builds a credential record, so create and change cannot drift
   apart on which parameters they used. */
async function stamp(admin, password) {
  admin.salt = crypto.randomBytes(16).toString('hex');
  admin.scrypt = { ...SCRYPT };
  admin.hash = await hash(password, admin.salt, admin.scrypt);
  return admin;
}

async function verify(admin, password) {
  return S.safeEqual(await hash(password, admin.salt, paramsOf(admin)), admin.hash);
}

async function createAdmin(user, password) {
  if (isSetUp()) throw new Error('An administrator already exists.');
  const name = String(user || '').trim();
  if (name.length < 3) throw new Error('Username needs at least 3 characters.');
  if (name.length > 60) throw new Error('Username is too long.');
  if (!/^[\w.@ -]+$/.test(name)) throw new Error('Username may use letters, numbers, dots, dashes and spaces.');
  S.checkPassword(password, { user: name });

  /* The account is claimed here, synchronously, before the hashing starts.
   *
   * Hashing takes about a tenth of a second, and it used to sit between the
   * "is there an admin yet?" test and the assignment. Two setup requests
   * arriving together both passed the test, both hashed, and both wrote — the
   * second overwriting the first, while the first walked away holding a
   * perfectly valid session for a week. On a fresh install that is a stranger
   * racing the operator for their own server.
   *
   * There is no await between the test above and this line, so on a
   * single-threaded server the second request cannot get between them. */
  const record = { user: name, createdAt: new Date().toISOString() };
  db().admin = record;
  try {
    await stamp(record, password);
  } catch (err) {
    if (db().admin === record) db().admin = null;   // release the claim
    throw err;
  }
  save();
  return record.user;
}

async function changePassword(current, next) {
  const a = db().admin;
  if (!a) throw new Error('No administrator yet.');
  if (!await verify(a, current)) throw new Error('Current password is wrong.');
  S.checkPassword(next, { user: a.user });
  if (S.safeEqual(String(current), String(next))) throw new Error('That is the password you already have.');

  await stamp(a, next);
  a.changedAt = new Date().toISOString();
  // every other device is signed out — a password change should mean that
  db().sessions = {};
  save();
}

async function login(user, password) {
  const a = db().admin;
  if (!a) throw new Error('No administrator yet.');

  /* The password is hashed even when the username is already wrong, and one
     message covers both cases. Otherwise a wrong username would answer
     noticeably faster than a wrong password, which tells an attacker when
     they have found the right name. Both halves are computed before either is
     judged, so no `&&` can short-circuit the expensive one away. */
  const nameOk = S.safeEqual(String(user).trim(), a.user);
  const passOk = await verify(a, password);
  if (!nameOk || !passOk) throw new Error('Wrong username or password.');

  // an account made under the old parameters is upgraded now, while we hold
  // the plaintext and have just proved it correct
  if (!a.scrypt || a.scrypt.N < SCRYPT.N) await stamp(a, password);

  sweep();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db().sessions[token] = {
    user: a.user,
    createdAt: now,
    lastSeen: now,
    hardExpiry: now + ABSOLUTE_TTL,
  };
  save();
  return token;
}

function logout(token) {
  if (token && db().sessions[token]) {
    delete db().sessions[token];
    save();
  }
}

/* Sessions minted before the idle/absolute split only carry `expiresAt`. They
   are honoured up to that stamp rather than being killed on sight, so tighten-
   ing the rules does not sign the operator out of the browser they are sitting
   in front of. They pick up the new shape on their next sign-in. */
function dead(s, now) {
  if (!s) return true;
  if (!s.hardExpiry && !s.lastSeen) return !(s.expiresAt > now);
  if ((s.hardExpiry || 0) < now) return true;
  return (s.lastSeen || 0) + IDLE_TTL < now;
}

function sweep() {
  const s = db().sessions;
  const now = Date.now();
  let dropped = false;
  for (const [t, v] of Object.entries(s)) {
    if (dead(v, now)) { delete s[t]; dropped = true; }
  }
  if (dropped) save();
}

const readCookie = (req, name) => {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
};

/* Returns the session or null. Called on every admin API request.
 *
 * Looking a token up by object key would be a timing oracle on a hash-map
 * probe; the tokens are 256 bits of randomness so that is theoretical, but the
 * compare is done in constant time anyway because it costs nothing to. */
function sessionOf(req) {
  const token = readCookie(req, COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;

  const sessions = db().sessions;
  let match = null;
  for (const known of Object.keys(sessions)) {
    if (S.safeEqual(known, token)) match = known;
  }
  if (!match) return null;

  const s = sessions[match];
  const now = Date.now();
  if (dead(s, now)) { delete sessions[match]; save(); return null; }

  /* A session belongs to an account, not to the server. If the administrator
     record is gone or is now somebody else, the token is a leftover from a
     previous owner and means nothing — the case a lost setup race used to
     leave behind. */
  const admin = db().admin;
  if (!admin || !S.safeEqual(String(s.user || ''), admin.user)) {
    delete sessions[match];
    save();
    return null;
  }

  /* Sliding idle window. Written back at most once a minute so a busy panel
     does not rewrite the state file on every single request. */
  if (now - (s.lastSeen || 0) > 60000) { s.lastSeen = now; save(); }

  return { ...s, token: match };
}

/* `Secure` is set only when the request actually arrived over TLS. Setting it
   unconditionally on a plain-http LAN server would stop the browser storing
   the cookie at all, and the operator would never be able to sign in. */
const setCookie = (token, { secure = false } = {}) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ABSOLUTE_TTL / 1000)}` +
  (secure ? '; Secure' : '');
const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

module.exports = {
  isSetUp, createAdmin, changePassword, login, logout, sessionOf,
  setCookie, clearCookie, COOKIE, IDLE_TTL, ABSOLUTE_TTL,
};
