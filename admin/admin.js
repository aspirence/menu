/* ==========================================================================
   Menu Platform — admin panel

   Routes off the hash:

     #/projects              the grid of every restaurant
     #/settings              this account, and how this server is exposed
     #/p/<slug>/<section>    one project — overview | menu | qr | order | settings

   Inside a project the rail collapses to icons and the tray becomes that
   project: a switcher naming the one you are in, and its own sections under
   it. Every other project lives behind the switcher with a search box, because
   three restaurants become thirty and a flat list stops being a list.

   No framework. One list, one project view, one settings page, a few fetches.
   ========================================================================== */

(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  let state = { user: null, projects: [], toolchain: { ok: true }, server: null };
  let poll = null;            // the build-progress timer, if one is running
  let statsRange = 30;

  /* ── the API ─────────────────────────────────────────────────────────── */

  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch('/api' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch { /* empty body */ }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
    return data;
  }

  const escapeHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const slugify = s => String(s || '').toLowerCase()
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  const fmt = n => Number(n || 0).toLocaleString();
  const initial = name => (String(name).trim()[0] || '?').toUpperCase();
  /* Re-checked here as well as on the server: it goes into a style attribute,
     where escaping HTML would not save us. */
  const accentOf = p => /^#[0-9a-f]{6}$/i.test(p.theme?.accent || '') ? p.theme.accent : '#a9762f';

  function show(box, message) {
    if (!box) return;
    box.textContent = message || '';
    box.hidden = !message;
  }

  const ICONS = {
    overview: '<path d="M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-4H4zM14 8h6V4h-6z"/>',
    menu: '<path d="M12 6.6C10.6 5.6 8.9 5.1 7 5a.8.8 0 0 0-.8.8v10.4c0 .4.4.8.8.8 1.9.1 3.6.6 5 1.6 1.4-1 3.1-1.5 5-1.6a.8.8 0 0 0 .8-.8V5.8A.8.8 0 0 0 17 5c-1.9.1-3.6.6-5 1.6z"/><path d="M12 6.6v12"/>',
    qr: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3h-3zM20 14v3M14 20h6"/>',
    order: '<path d="M4 6h16l-1.4 10.3A2 2 0 0 1 16.6 18H7.4a2 2 0 0 1-2-1.7L4 6z"/><path d="M9 10v4M15 10v4"/>',
    settings: '<circle cx="12" cy="12" r="3.1"/><path d="M19.4 14.6a1.6 1.6 0 0 0 .33 1.77 1.9 1.9 0 1 1-2.7 2.7 1.6 1.6 0 0 0-2.77 1.14 1.9 1.9 0 0 1-3.8 0 1.6 1.6 0 0 0-2.77-1.14 1.9 1.9 0 1 1-2.7-2.7A1.6 1.6 0 0 0 3.85 11.8a1.9 1.9 0 0 1 0-3.8 1.6 1.6 0 0 0 1.14-2.77 1.9 1.9 0 1 1 2.7-2.7A1.6 1.6 0 0 0 10.46 3.6a1.9 1.9 0 0 1 3.8 0 1.6 1.6 0 0 0 2.77 1.14 1.9 1.9 0 1 1 2.7 2.7 1.6 1.6 0 0 0 1.14 2.77 1.9 1.9 0 0 1 0 3.8 1.6 1.6 0 0 0-1.47 1z"/>',
  };

  const SECTIONS = [
    { key: 'overview', label: 'Overview' },
    { key: 'menu', label: 'Digital Menu' },
    { key: 'qr', label: 'QR Code' },
    { key: 'order', label: 'Ordering', soon: true },
    { key: 'settings', label: 'Settings' },
  ];

  /* ── boot ────────────────────────────────────────────────────────────── */

  async function boot() {
    let s;
    try {
      s = await api('/state');
    } catch {
      document.body.innerHTML =
        '<p style="padding:40px;text-align:center;color:#8fa094">' +
        'The server is not responding. Is <code>node serve.js</code> still running?</p>';
      return;
    }

    state.toolchain = s.toolchain;
    state.server = s.server;

    if (!s.authed) return openGate(s.setUp);

    state.user = s.user;
    $('#gate').hidden = true;
    $('#app').hidden = false;
    $('#who').textContent = s.user;
    $('#whoBox').title = 'Signed in as ' + s.user;
    $('#avatar').textContent = initial(s.user);

    if (!s.toolchain.ok) {
      show($('#toolWarn'), 'PDF conversion is unavailable. ' + s.toolchain.detail);
    }

    await refresh();
    window.addEventListener('hashchange', route);
    route();
  }

  /* ── sign in / first-run setup ───────────────────────────────────────── */

  function openGate(isSetUp) {
    $('#gate').hidden = false;
    $('#app').hidden = true;

    const setup = !isSetUp;
    $('#gateTitle').textContent = setup ? 'Create the superadmin' : 'Sign in';
    $('#gateLead').textContent = setup
      ? 'Nobody administers this server yet. Pick the account you will use.'
      : 'The menu platform administrator.';
    $('#gateSubmit').textContent = setup ? 'Create account' : 'Sign in';
    $('#gateConfirmWrap').hidden = !setup;
    $('#gateFoot').hidden = !setup;
    $('#gatePass').autocomplete = setup ? 'new-password' : 'current-password';
    /* The length floor belongs to creating a password, not to typing one you
       already have. Applying it to the sign-in box locked out every account
       made before the rule existed. */
    if (setup) $('#gatePass').setAttribute('minlength', '10');
    else $('#gatePass').removeAttribute('minlength');
    if (setup) $('#gateUser').value = 'superadmin';
    $('#gateUser').focus();

    $('#gateForm').onsubmit = async e => {
      e.preventDefault();
      const btn = $('#gateSubmit');
      const user = $('#gateUser').value.trim();
      const password = $('#gatePass').value;
      show($('#gateError'), '');

      if (setup && password !== $('#gateConfirm').value) {
        return show($('#gateError'), 'The two passwords do not match.');
      }

      btn.disabled = true;
      try {
        await api(setup ? '/setup' : '/login', { method: 'POST', body: { user, password } });
        location.reload();
      } catch (err) {
        show($('#gateError'), err.message);
        btn.disabled = false;
      }
    };
  }

  /* ── routing ─────────────────────────────────────────────────────────── */

  async function refresh() {
    const { projects } = await api('/projects');
    state.projects = projects;
    $('#railCount').textContent = projects.length || '';
  }

  const VIEWS = ['viewList', 'viewOne', 'viewSettings'];
  function showView(id) {
    VIEWS.forEach(v => { $('#' + v).hidden = v !== id; });
    $('#main').scrollTop = 0;
  }

  function setTab(tab) {
    $$('.rail__item[data-tab]').forEach(b =>
      b.classList.toggle('is-on', b.dataset.tab === tab));
  }

  /* The rail gives up its labels only while a project is open — that is when
     the tray needs the width, and by then the two icons are familiar. */
  function setCompact(on) {
    $('#app').classList.toggle('is-compact', on);
    if (!on) { $('#app').classList.remove('tray-open'); closeSwitcher(); }
  }

  function route() {
    clearInterval(poll);
    poll = null;
    closeSwitcher();

    const hash = location.hash || '#/projects';
    const m = hash.match(/^#\/p\/([a-z0-9-]+)(?:\/([a-z]+))?/i);

    if (m) {
      const project = state.projects.find(p => p.slug === m[1].toLowerCase());
      if (project) {
        const section = SECTIONS.some(x => x.key === m[2]) ? m[2] : 'overview';
        setTab('projects');
        setCompact(true);
        buildSwitcher(project);
        buildNav(project, section);
        showView('viewOne');
        return renderOne(project, section);
      }
      location.hash = '#/projects';
      return;
    }

    if (/^#\/settings/.test(hash)) {
      setTab('settings');
      setCompact(false);
      showView('viewSettings');
      return renderSettings();
    }

    setTab('projects');
    setCompact(false);
    showView('viewList');
    renderList();
  }

  /* ── the switcher ────────────────────────────────────────────────────── */

  const thumbOf = p => p.cover
    ? `<span class="switch__thumb"><img src="${escapeHtml(p.cover)}" alt="" loading="lazy"></span>`
    : `<span class="switch__thumb">${escapeHtml(initial(p.name))}</span>`;

  function buildSwitcher(project) {
    $('#switchThumb').outerHTML = thumbOf(project).replace('class="switch__thumb"', 'id="switchThumb" class="switch__thumb"');
    $('#switchName').textContent = project.name;
    $('#switchSlug').textContent = '/' + project.slug + '/';
    fillSwitchList(project.slug, '');
  }

  /* Matches on both the name and the address, and marks what matched, so a
     search for "jug" shows why each row is there. */
  function fillSwitchList(currentSlug, query) {
    const list = $('#switchList');
    const q = String(query || '').trim().toLowerCase();

    const hits = state.projects.filter(p =>
      !q || p.name.toLowerCase().includes(q) || p.slug.includes(q));

    if (!hits.length) {
      list.innerHTML = `<p class="switch__none">Nothing matched &ldquo;${escapeHtml(query)}&rdquo;.</p>`;
      return;
    }

    list.innerHTML = '';
    hits.forEach(p => {
      const b = document.createElement('button');
      b.className = 'switch__item' + (p.slug === currentSlug ? ' is-on' : '');
      b.type = 'button';
      b.setAttribute('role', 'option');
      b.innerHTML =
        thumbOf(p) +
        `<span class="tray__text">` +
          `<span class="tray__name">${mark(p.name, q)}</span>` +
          `<span class="tray__slug">/${mark(p.slug, q)}/</span>` +
        `</span>` +
        `<i class="tray__dot" style="background:${escapeHtml(dotColour(p))}"></i>`;
      b.addEventListener('click', () => {
        closeSwitcher();
        location.hash = '#/p/' + p.slug;
        $('#app').classList.remove('tray-open');
      });
      list.appendChild(b);
    });
  }

  function mark(text, q) {
    const safe = escapeHtml(text);
    if (!q) return safe;
    const at = text.toLowerCase().indexOf(q);
    if (at < 0) return safe;
    // escape each slice separately so the <mark> is the only markup added
    return escapeHtml(text.slice(0, at)) +
      '<mark>' + escapeHtml(text.slice(at, at + q.length)) + '</mark>' +
      escapeHtml(text.slice(at + q.length));
  }

  const dotColour = p =>
    p.published === false ? '#5c6a60'
    : p.book?.status === 'ready' ? '#4aa259'
    : p.book?.status === 'failed' ? '#d6533f'
    : p.book?.status === 'building' ? '#d8a13a'
    : '#5c6a60';

  function openSwitcher() {
    const menu = $('#switchMenu');
    if (!menu.hidden) return closeSwitcher();
    const slug = (location.hash.match(/^#\/p\/([a-z0-9-]+)/i) || [])[1] || '';
    fillSwitchList(slug.toLowerCase(), '');
    menu.hidden = false;
    $('#switchBtn').setAttribute('aria-expanded', 'true');
    const box = $('#switchSearch');
    box.value = '';
    box.focus();
  }

  function closeSwitcher() {
    const menu = $('#switchMenu');
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    $('#switchBtn').setAttribute('aria-expanded', 'false');
  }

  /* ── the sections inside a project ───────────────────────────────────── */

  function buildNav(project, current) {
    const nav = $('#pnav');
    nav.innerHTML = '';
    SECTIONS.forEach(sec => {
      const b = document.createElement('button');
      b.className = 'pnav__item' + (sec.key === current ? ' is-on' : '');
      b.type = 'button';
      b.innerHTML =
        `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[sec.key]}</svg>` +
        `<span>${escapeHtml(sec.label)}</span>` +
        (sec.soon ? `<i class="pnav__tag">Soon</i>` : '');
      b.addEventListener('click', () => {
        location.hash = '#/p/' + project.slug + '/' + sec.key;
        $('#app').classList.remove('tray-open');
      });
      nav.appendChild(b);
    });
  }

  /* ── the project list ────────────────────────────────────────────────── */

  function renderList() {
    const n = state.projects.length;
    $('#listSub').textContent = n
      ? `${n} restaurant${n === 1 ? '' : 's'} on this server.`
      : 'Nothing here yet.';

    const grid = $('#projectGrid');
    if (!n) {
      grid.innerHTML =
        '<div class="empty-state"><strong>No projects yet</strong>' +
        'Create one, upload its menu PDF, and the 3D book builds itself.</div>';
      return;
    }

    grid.innerHTML = '';
    state.projects.forEach(p => {
      const card = document.createElement('button');
      card.className = 'pcard';
      card.type = 'button';

      const cover = p.cover
        ? `<img src="${escapeHtml(p.cover)}" alt="" loading="lazy">`
        : `<span class="pcard__initial">${escapeHtml(initial(p.name))}</span>`;

      card.innerHTML =
        `<div class="pcard__cover">${cover}` +
          `<i class="pcard__accent" style="background:${escapeHtml(accentOf(p))}"></i>` +
        `</div>` +
        `<div class="pcard__body">` +
          `<span class="pcard__name">${escapeHtml(p.name)}</span>` +
          `<span class="pcard__slug">/${escapeHtml(p.slug)}/</span>` +
          `<span class="pcard__meta">${statusPill(p)}${p.type === 'custom'
              ? '<span class="pill pill--custom">Hand-built</span>' : ''}` +
            `${p.published ? '' : '<span class="pill pill--draft">Unpublished</span>'}</span>` +
        `</div>`;

      card.addEventListener('click', () => { location.hash = '#/p/' + p.slug; });
      grid.appendChild(card);
    });
  }

  function statusPill(p) {
    const b = p.book || {};
    if (b.status === 'ready') return `<span class="pill pill--live">${b.totalPages || 0} pages</span>`;
    if (b.status === 'building') return '<span class="pill pill--building">Building…</span>';
    if (b.status === 'failed') return '<span class="pill pill--failed">Build failed</span>';
    return '<span class="pill pill--empty">No PDF yet</span>';
  }

  /* ── one project ─────────────────────────────────────────────────────── */

  const PANES = ['paneOverview', 'paneMenu', 'paneQr', 'paneOrder', 'paneSettings'];
  const PANE_OF = { overview: 'paneOverview', menu: 'paneMenu', qr: 'paneQr', order: 'paneOrder', settings: 'paneSettings' };

  function renderOne(p, section) {
    $('#oneName').textContent = p.name;
    const link = $('#oneUrl');
    link.textContent = location.origin + '/' + p.slug + '/';
    link.href = '/' + p.slug + '/';
    $('#oneState').outerHTML = statusPill(p).replace('class="pill', 'id="oneState" class="pill');

    ensureTrayToggle();
    PANES.forEach(id => { $('#' + id).hidden = ('#' + PANE_OF[section]) !== ('#' + id); });

    if (section === 'overview') return renderOverview(p);
    if (section === 'menu') { renderFeature(p, 'menu', $('#featMenu')); return renderPreview(p); }
    if (section === 'qr') return renderQr(p);
    if (section === 'order') return renderFeature(p, 'order', $('#featOrder'));
    if (section === 'settings') return renderProjectSettings(p);
  }

  /* On a phone the tray is an overlay, so it needs something to open it. */
  function ensureTrayToggle() {
    if ($('#trayToggle')) return;
    const b = document.createElement('button');
    b.id = 'trayToggle';
    b.className = 'traytoggle';
    b.type = 'button';
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/></svg> Menu';
    b.addEventListener('click', () => $('#app').classList.toggle('tray-open'));
    $('#viewOne').prepend(b);
  }

  /* ── overview ────────────────────────────────────────────────────────── */

  async function renderOverview(p) {
    $$('#rangeSeg button').forEach(b =>
      b.classList.toggle('is-on', Number(b.dataset.days) === statsRange));

    $('#kpis').innerHTML = '<div class="kpi"><span class="kpi__k">Loading…</span></div>';

    let s;
    try {
      s = await api(`/projects/${p.slug}/stats?days=${statsRange}`);
    } catch (err) {
      $('#kpis').innerHTML = `<p class="msg msg--bad">${escapeHtml(err.message)}</p>`;
      return;
    }
    // the operator may have navigated away while that was in flight
    if (!location.hash.startsWith('#/p/' + p.slug)) return;

    const t = s.totals, prev = s.previous;
    const spark = key => Charts.sparkline(s.series.map(r => r[key]),
      { w: 92, h: 28, color: Charts.SERIES[key === 'visitors' ? 'visitors' : 'views'].color });

    $('#kpis').innerHTML = [
      tile('Page views', fmt(t.views), delta(t.views, prev.views), spark('views')),
      tile('Visitors', fmt(t.visitors), delta(t.visitors, prev.visitors), spark('visitors')),
      tile('QR scans', fmt(t.qr), t.qr || prev.qr ? delta(t.qr, prev.qr)
        : '<span class="kpi__delta">once codes are printed</span>', spark('qr')),
      /* Not a zero. Zero would be a measurement, and nothing is measuring. */
      tile('Orders', '<span class="kpi__v--muted">Not yet</span>',
        '<span class="kpi__delta">ordering is not built</span>', '', true),
    ].join('');

    $('#chartSub').textContent =
      `Guests who opened this menu, last ${s.days} days.`;
    Charts.trend($('#trendChart'), s.series);

    renderFacts(p, s);
    renderSources(s);
  }

  const tile = (k, v, foot, spark, muted) =>
    `<div class="kpi">` +
      `<span class="kpi__k">${escapeHtml(k)}</span>` +
      `<span class="kpi__v${muted ? ' kpi__v--muted' : ''}">${v}</span>` +
      `<span class="kpi__foot">${foot || ''}${spark || ''}</span>` +
    `</div>`;

  /* A number on its own is not information — "212" could be a triumph or a
     collapse. It is stated against the window before it. */
  function delta(now, before) {
    if (!before) {
      return now
        ? '<span class="kpi__delta">no prior data</span>'
        : '<span class="kpi__delta">nothing yet</span>';
    }
    const pct = Math.round(((now - before) / before) * 100);
    const cls = pct > 0 ? ' kpi__delta--up' : pct < 0 ? ' kpi__delta--down' : '';
    const sign = pct > 0 ? '+' : '';
    return `<span class="kpi__delta${cls}">${sign}${pct}% vs previous</span>`;
  }

  function renderFacts(p, s) {
    const rows = [];
    const age = s.ageDays;
    rows.push(['Age', age === null ? '—'
      : age === 0 ? 'Created today'
      : age === 1 ? '1 day'
      : age < 60 ? `${age} days`
      : `${Math.floor(age / 30)} months`,
      s.createdAt ? 'Created ' + niceDate(s.createdAt) : '']);

    rows.push(['Address', '/' + p.slug + '/', p.published === false ? 'Unpublished — guests get a 404.' : '']);
    rows.push(['Book', s.totalPages ? `${s.totalPages} pages` : 'No PDF yet',
      s.dishes ? `${fmt(s.dishes)} dishes indexed for search` : '']);
    rows.push(['Last built', s.builtAt ? niceDate(s.builtAt) : '—', '']);
    rows.push(['Counting since', niceDate(s.collectingSince),
      'Visits before this were never recorded, so the chart starts here.']);

    $('#projectFacts').innerHTML = rows.map(([k, v, note]) =>
      `<div class="kv__row"><span class="kv__k">${escapeHtml(k)}</span>` +
      `<span class="kv__v">${escapeHtml(v)}` +
      (note ? `<span class="kv__note">${escapeHtml(note)}</span>` : '') +
      `</span></div>`).join('');
  }

  function niceDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  /* Two categories on one axis, direct-labelled — a pie of two slices would
     say the same thing worse. */
  function renderSources(s) {
    const qr = s.totals.qr;
    const direct = Math.max(0, s.totals.views - qr);
    const total = qr + direct;
    const host = $('#sourceSplit');

    if (!total) {
      host.innerHTML = `<p class="chart__empty">No visits yet in this period.</p>`;
      return;
    }

    const bar = (label, value, color) => {
      const pct = total ? (value / total) * 100 : 0;
      return `<div class="share__row">` +
        `<span class="share__k">${escapeHtml(label)}</span>` +
        `<span class="share__track"><span class="share__bar share__bar--end" ` +
          `style="width:${pct.toFixed(1)}%;background:${color}"></span></span>` +
        `<span class="share__v">${fmt(value)}</span></div>`;
    };

    host.innerHTML =
      `<div class="share">` +
        bar('Opened directly', direct, Charts.SERIES.views.color) +
        bar('From a QR code', qr, Charts.SERIES.visitors.color) +
      `</div>` +
      `<p class="share__note">A visit counts as a QR scan when the address ends in ` +
      `<code>?src=qr</code>, which the codes made in the QR Code section carry ` +
      `automatically. Anything else counts as opened directly.</p>`;
  }

  /* ── a feature section ───────────────────────────────────────────────── */

  const FEATURE_BLURB = {
    menu: '3D flipbook built from your PDF',
    qr: 'Printable table codes',
    order: 'Order from the table',
  };

  function renderFeature(p, key, box) {
    const f = (p.features || []).find(x => x.key === key) || { key, label: key, state: 'soon' };
    box.innerHTML = '';

    const card = document.createElement('section');
    card.className = 'card feat' + (f.state === 'soon' ? ' feat--soon' : '');
    card.innerHTML =
      `<div class="feat__top">` +
        `<div class="feat__icon"><svg viewBox="0 0 24 24">${ICONS[key] || ''}</svg></div>` +
        `<div><div class="feat__title">${escapeHtml(f.label)}</div>` +
        `<span class="pill pill--${f.state === 'soon' ? 'soon' : f.state === 'live' ? 'live' : 'empty'}">` +
          `${f.state === 'soon' ? 'Coming soon' : f.state === 'live' ? 'Live' : 'Needs a PDF'}</span></div>` +
      `</div>` +
      `<p class="feat__blurb">${escapeHtml(f.blurb || FEATURE_BLURB[key] || '')}</p>` +
      `<div class="feat__body"></div>`;

    const body = $('.feat__body', card);
    if (key === 'menu') menuFeature(p, body);
    else soonFeature(p, key, body);

    box.appendChild(card);
  }

  /* The Digital Menu section is where the menu is actually managed: upload it,
     replace it, take it down. A hand-built menu can be replaced too — it just
     asks first, and the original folder stays on disk so it can be put back. */
  function menuFeature(p, body) {
    const custom = p.type === 'custom';
    const b = p.book || {};
    const ready = custom || b.status === 'ready';

    body.innerHTML =
      (ready
        ? `<div class="feat__stat">` +
            `<div><b>${b.totalPages || 0}</b><span>Pages</span></div>` +
            (custom ? '' : `<div><b>${fmt(b.dishes || 0)}</b><span>Dishes found</span></div>`) +
          `</div>`
        : '') +

      (custom
        ? `<p class="feat__blurb">Hand-built before the panel existed, with its own tuned ` +
          `viewer and dish index. Uploading a PDF replaces it with a generated book — ` +
          `the original folder stays on disk and can be restored.</p>`
        : '') +

      (p.handBuiltDir
        ? `<p class="feat__blurb">Replaced the hand-built menu in ` +
          `<code>${escapeHtml(p.handBuiltDir)}</code>, which is still on disk.</p>`
        : '') +

      (b.status === 'failed' ? `<p class="msg msg--bad">${escapeHtml(b.error || 'The build failed.')}</p>` : '') +

      `<div class="progress" hidden><span></span></div>` +
      `<p class="feat__blurb prog-label" hidden></p>` +

      `<label class="drop">` +
        `<input type="file" accept="application/pdf,.pdf">` +
        `<b>${ready ? 'Replace the PDF' : 'Upload the menu PDF'}</b>` +
        `${!custom && ready && b.sourceName ? escapeHtml(b.sourceName) : 'Drop it here, or click to choose'}` +
      `</label>` +

      `<div class="feat__actions">` +
        (ready ? `<a class="btn btn--sm" href="/${escapeHtml(p.slug)}/" target="_blank" rel="noopener">Open menu</a>` : '') +
        (p.canDownload
          ? `<a class="btn btn--sm" href="/${escapeHtml(p.slug)}/source.pdf"` +
            ` title="${p.hasSourcePdf ? 'The PDF this menu was built from'
                     : 'Rebuilt from the menu pages — screen quality, not the print file'}">` +
            `Download menu</a>`
          : '') +
        (p.handBuiltDir ? `<button class="btn btn--sm" type="button" data-revert>Restore hand-built menu</button>` : '') +
        (!custom && b.status !== 'empty'
          ? `<button class="btn btn--sm btn--ghost btn--danger" type="button" data-removepdf>Remove menu</button>` : '') +
      `</div>`;

    const drop = $('.drop', body);
    const input = $('input', drop);
    const send = file => {
      if (!file) return;
      if (custom && !confirm(
        `Replace the hand-built menu for "${p.name}"?\n\n` +
        `The generated book will be used from now on. The original folder ` +
        `(${p.dir || 'on disk'}) is not deleted, and you can restore it afterwards.`)) return;
      upload(p, file, body, { convert: custom });
    };

    input.onchange = () => send(input.files[0]);

    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.add('is-over');
    }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.remove('is-over');
    }));
    drop.addEventListener('drop', e => send(e.dataTransfer?.files?.[0]));

    const removeBtn = $('[data-removepdf]', body);
    if (removeBtn) removeBtn.onclick = async () => {
      if (!confirm(
        `Remove the menu for "${p.name}"?\n\n` +
        `The pages and the uploaded PDF are deleted. The project, its address ` +
        `and its settings stay, so any code already printed keeps working — it ` +
        `will say the menu is not published yet.`)) return;
      try {
        await api(`/projects/${p.slug}/pdf`, { method: 'DELETE' });
        await refresh();
        route();
      } catch (err) { alert(err.message); }
    };

    const revertBtn = $('[data-revert]', body);
    if (revertBtn) revertBtn.onclick = async () => {
      if (!confirm(
        `Restore the hand-built menu for "${p.name}"?\n\n` +
        `The generated pages and uploaded PDF are deleted, and the original ` +
        `folder takes over again.`)) return;
      try {
        await api(`/projects/${p.slug}/revert`, { method: 'POST' });
        await refresh();
        route();
      } catch (err) { alert(err.message); }
    };

    if (b.status === 'building') watchBuild(p, body);
  }

  /* ── QR code ─────────────────────────────────────────────────────────────
   *
   * The code is drawn in the browser, live, as the link is typed — nothing is
   * generated on the server and nothing is uploaded to make one.
   *
   * Two things make it work in practice:
   *
   *   The link carries `?src=qr`. That is the whole scan-counting mechanism:
   *   a phone that opens the menu through a printed code arrives with that
   *   marker, the server counts it, and the Overview page can say how many
   *   scans there were. Without it a scan is indistinguishable from someone
   *   typing the address.
   *
   *   A logo means error-correction level H. A logo is deliberate damage to
   *   the code — it covers modules that carry real data — and only the highest
   *   redundancy level reliably survives it.
   */
  let qrState = { code: null, logo: null, project: null };

  /* The address of this project's own menu on whatever domain the panel is
     currently open on. Nothing about it is stored, so it follows the site. */
  const ownMenuLink = p => withQrMarker(location.origin + '/' + p.slug + '/');

  const withQrMarker = link => {
    try {
      const u = new URL(link);
      if (!u.searchParams.has('src')) u.searchParams.set('src', 'qr');
      return u.toString();
    } catch { return link; }
  };

  function renderQr(p) {
    qrState.project = p;
    const q = p.qr || {};
    const fallback = location.origin + '/' + p.slug + '/';

    $('#qrLink').value = q.link || withQrMarker(fallback);
    $('#qrUseLogo').checked = !!q.useLogo;
    $('#qrDark').value = q.dark || '#000000';
    $('#qrLight').value = q.light || '#ffffff';
    $('#qrLogoPct').value = q.logoPct || 22;
    $('#qrLogoPctOut').textContent = (q.logoPct || 22) + '%';
    $('#qrLogoBox').hidden = !q.useLogo;
    $('#qrLogoRemove').hidden = !q.hasLogo;
    show($('#qrError'), '');
    $('#qrOk').hidden = true;

    $('#qrLinkHint').textContent =
      'Scans are only counted when the link ends in ?src=qr — it is added for you.';

    /* A link saved on one domain and opened on another is the trap this whole
       screen has: the code still prints, still scans, and sends every guest to
       a machine they cannot reach. Nothing is changed silently — the mismatch
       is stated and fixing it is one click. */
    let staleHost = '';
    try { if (q.link) staleHost = new URL(q.link).host; } catch { /* unparseable */ }
    const stale = staleHost && staleHost !== location.host;
    $('#qrStale').hidden = !stale;
    if (stale) {
      $('#qrStaleText').textContent =
        `This code points at ${staleHost}, but you are on ${location.host}. ` +
        `Printed as it is, it would send guests to the old address.`;
    }

    // the stored logo, if there is one, before the first draw
    qrState.logo = null;
    if (q.hasLogo) {
      const img = new Image();
      img.onload = () => { qrState.logo = img; drawQr(); };
      img.src = `/api/projects/${p.slug}/logo?t=${Date.now()}`;
      $('#qrLogoImg').src = img.src;
      $('#qrLogoImg').hidden = false;
      $('#qrLogoEmpty').hidden = true;
    } else {
      $('#qrLogoImg').hidden = true;
      $('#qrLogoEmpty').hidden = false;
    }

    drawQr();
  }

  function drawQr() {
    const host = $('#qrCanvas');
    const link = withQrMarker($('#qrLink').value.trim());
    const useLogo = $('#qrUseLogo').checked;
    const dark = $('#qrDark').value;
    const light = $('#qrLight').value;

    if (!link) {
      host.innerHTML = '<p class="qrnote">Enter a link to draw the code.</p>';
      return;
    }

    let code;
    try {
      // H whenever a logo will sit on top of it; M is plenty otherwise
      code = QR.build(link, useLogo ? 'H' : 'M');
    } catch (err) {
      host.innerHTML = '';
      show($('#qrError'), err.message);
      return;
    }
    show($('#qrError'), '');
    qrState.code = code;

    const canvas = document.createElement('canvas');
    QR.toCanvas(canvas, code, { scale: 10, margin: 4, dark, light });

    if (useLogo && qrState.logo) drawLogoOn(canvas, code, Number($('#qrLogoPct').value) || 22, light);

    host.innerHTML = '';
    canvas.className = 'qrcanvas__img';
    host.appendChild(canvas);

    $('#qrMeta').textContent =
      `Version ${code.version} · error correction ${code.level} · ${code.size}×${code.size} modules`;
    $('#qrNote').textContent = useLogo
      ? 'Highest error correction is on, so the logo can cover the middle and the code still reads. Test it with a phone before printing a batch.'
      : 'Test it with a phone before printing a batch.';
  }

  /* The logo sits on a pad of the background colour. Without the pad the code's
     own dark modules run right up to the artwork and scanners lose the edge. */
  function drawLogoOn(canvas, code, pct, light) {
    const ctx = canvas.getContext('2d');
    const side = canvas.width * (pct / 100);
    const pad = side * 0.12;
    const x = (canvas.width - side) / 2;
    const y = (canvas.height - side) / 2;
    const r = side * 0.18;

    ctx.fillStyle = light;
    roundRect(ctx, x - pad, y - pad, side + pad * 2, side + pad * 2, r + pad);
    ctx.fill();
    ctx.save();
    roundRect(ctx, x, y, side, side, r);
    ctx.clip();
    ctx.drawImage(qrState.logo, x, y, side, side);
    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function wireQr() {
    const redraw = () => drawQr();
    ['#qrLink', '#qrDark', '#qrLight'].forEach(sel => $(sel).addEventListener('input', redraw));

    $('#qrUseLogo').addEventListener('change', e => {
      $('#qrLogoBox').hidden = !e.target.checked;
      drawQr();
    });
    $('#qrLogoPct').addEventListener('input', e => {
      $('#qrLogoPctOut').textContent = e.target.value + '%';
      drawQr();
    });

    const drop = $('#qrLogoDrop');
    const file = $('input', drop);
    file.onchange = () => file.files[0] && uploadLogo(file.files[0]);
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.add('is-over');
    }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.remove('is-over');
    }));
    drop.addEventListener('drop', e => {
      const f = e.dataTransfer?.files?.[0];
      if (f) uploadLogo(f);
    });

    $('#qrLogoRemove').onclick = async () => {
      try {
        await api(`/projects/${qrState.project.slug}/logo`, { method: 'DELETE' });
        await refresh();
        route();
      } catch (err) { show($('#qrError'), err.message); }
    };

    $('#qrStaleFix').onclick = () => {
      $('#qrLink').value = ownMenuLink(qrState.project);
      $('#qrStale').hidden = true;
      drawQr();
    };

    $('#qrSave').onclick = async () => {
      show($('#qrError'), '');
      $('#qrOk').hidden = true;
      try {
        await api('/projects/' + qrState.project.slug, {
          method: 'PATCH',
          body: {
            qr: {
              /* An empty link means "this project's own menu", which is
                 resolved against the current origin every time it is drawn.
                 Storing the absolute URL instead would freeze the domain the
                 code was made on — so a QR generated on localhost would keep
                 pointing at localhost after the site went live. Only a link
                 the operator deliberately aimed elsewhere is stored whole. */
              link: (() => {
                const typed = withQrMarker($('#qrLink').value.trim());
                return typed === ownMenuLink(qrState.project) ? '' : typed;
              })(),
              useLogo: $('#qrUseLogo').checked,
              dark: $('#qrDark').value,
              light: $('#qrLight').value,
              logoPct: Number($('#qrLogoPct').value),
            },
          },
        });
        await refresh();
        $('#qrOk').hidden = false;
      } catch (err) { show($('#qrError'), err.message); }
    };

    $('#qrPng').onclick = () => {
      const canvas = $('.qrcanvas__img');
      if (!canvas) return;
      // printed at 4x the preview so it survives being scaled up on a sheet
      const big = document.createElement('canvas');
      QR.toCanvas(big, qrState.code, {
        scale: 40, margin: 4, dark: $('#qrDark').value, light: $('#qrLight').value,
      });
      if ($('#qrUseLogo').checked && qrState.logo) {
        drawLogoOn(big, qrState.code, Number($('#qrLogoPct').value) || 22, $('#qrLight').value);
      }
      big.toBlob(b => saveBlob(b, qrState.project.slug + '-qr.png'), 'image/png');
    };

    $('#qrSvg').onclick = () => {
      if (!qrState.code) return;
      /* Vector, so it prints at any size — but a logo is a raster overlay and
         cannot go in it, so the SVG is the plain code and says so. */
      const svg = QR.toSvg(qrState.code, {
        margin: 4, dark: $('#qrDark').value, light: $('#qrLight').value,
      });
      saveBlob(new Blob([svg], { type: 'image/svg+xml' }), qrState.project.slug + '-qr.svg');
      if ($('#qrUseLogo').checked) {
        show($('#qrError'), 'The SVG is the plain code — a logo is an image and cannot go inside it. Use the PNG for the version with your logo.');
      }
    };

    $('#qrPrint').onclick = () => printQr();
  }

  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  /* A sheet with the code large and the restaurant's name under it, ready to
     cut out and stand on a table. */
  function printQr() {
    const canvas = $('.qrcanvas__img');
    if (!canvas || !qrState.project) return;
    const p = qrState.project;
    const w = window.open('', '_blank');
    if (!w) return alert('Your browser blocked the print window.');

    /* No inline <script> in here. A blank window inherits this page's
       Content-Security-Policy, which allows scripts from this origin only, so
       an inline onload would simply be refused. Printing is triggered from
       this side once the image has decoded instead. */
    w.document.write(
      `<!DOCTYPE html><title>${escapeHtml(p.name)} — QR</title>` +
      `<style>body{margin:0;display:grid;place-items:center;min-height:100vh;` +
      `font:600 14px/1.5 system-ui,sans-serif;color:#111;text-align:center}` +
      `img{width:78mm;height:78mm;image-rendering:pixelated}` +
      `h1{font-size:20px;margin:14px 0 4px}p{margin:0;opacity:.65;font-weight:400}` +
      `@media print{@page{margin:14mm}}</style>` +
      `<div><img id="q" src="${canvas.toDataURL('image/png')}" alt="">` +
      `<h1>${escapeHtml(p.name)}</h1>` +
      `<p>Scan for the menu</p></div>`);
    w.document.close();

    const img = w.document.getElementById('q');
    const go = () => { try { w.focus(); w.print(); } catch { /* window closed */ } };
    if (img && !img.complete) img.onload = go;
    else setTimeout(go, 120);
  }

  async function uploadLogo(file) {
    show($('#qrError'), '');
    try {
      const res = await fetch(`/api/projects/${qrState.project.slug}/logo`, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'The logo could not be saved.');
      await refresh();
      route();
    } catch (err) { show($('#qrError'), err.message); }
  }

  /* The menu itself, in the space beside the controls. Same origin, so the
     panel's Content-Security-Policy allows the frame; and it is the real page,
     not a screenshot, so a replaced PDF is visible the moment it finishes. */
  function renderPreview(p) {
    const host = $('#previewFrame');
    const open = $('#previewOpen');
    const live = p.type === 'custom' || p.book?.status === 'ready';

    open.href = '/' + p.slug + '/';
    open.style.visibility = live ? '' : 'hidden';
    $('#previewSub').textContent = live
      ? 'Exactly what a guest sees at ' + location.origin + '/' + p.slug + '/'
      : 'Nothing to show yet.';

    if (!live) {
      host.innerHTML =
        `<div class="preview__empty"><strong>No menu yet</strong>` +
        `<span>Upload a PDF and the book appears here.</span></div>`;
      return;
    }

    // ?v= busts the frame's own cache after a rebuild writes new artwork
    const stamp = p.book?.builtAt ? '?v=' + encodeURIComponent(p.book.builtAt) : '';
    host.innerHTML =
      `<iframe src="/${escapeHtml(p.slug)}/${stamp}" title="Preview of ${escapeHtml(p.name)}" ` +
      `loading="lazy" referrerpolicy="no-referrer"></iframe>`;

    $('#previewReload').onclick = () => {
      const f = $('iframe', host);
      if (f) f.src = '/' + p.slug + '/?r=' + Date.now();
    };
  }

  function soonFeature(p, key, body) {
    body.innerHTML =
      `<div class="feat__actions">` +
        `<a class="btn btn--sm" href="/${escapeHtml(p.slug)}/${escapeHtml(key)}" target="_blank" rel="noopener">` +
        `Preview the placeholder</a></div>`;
  }

  /* ── project settings ────────────────────────────────────────────────── */

  function renderProjectSettings(p) {
    $('#setName').value = p.name;
    $('#setSlug').value = p.slug;
    $('#setTagline').value = p.tagline || '';
    $('#setAccent').value = accentOf(p);
    $('#setPublished').checked = p.published !== false;
    show($('#settingsError'), '');
    $('#settingsOk').hidden = true;

    $('#settingsForm').onsubmit = async e => {
      e.preventDefault();
      show($('#settingsError'), '');
      $('#settingsOk').hidden = true;
      try {
        const { project } = await api('/projects/' + p.slug, {
          method: 'PATCH',
          body: {
            name: $('#setName').value,
            slug: $('#setSlug').value,
            tagline: $('#setTagline').value,
            accent: $('#setAccent').value,
            published: $('#setPublished').checked,
          },
        });
        await refresh();
        $('#settingsOk').hidden = false;
        location.hash = '#/p/' + project.slug + '/settings';
        route();
      } catch (err) {
        show($('#settingsError'), err.message);
      }
    };

    $('#btnDelete').onclick = async () => {
      const kept = p.type === 'custom'
        ? '\n\nIts folder on disk is kept — only the listing is removed.'
        : '\n\nIts pages and the uploaded PDF are deleted from disk.';
      if (!confirm(`Delete "${p.name}"?${kept}\n\nThis cannot be undone.`)) return;
      try {
        await api('/projects/' + p.slug, { method: 'DELETE' });
        await refresh();
        location.hash = '#/projects';
      } catch (err) {
        show($('#settingsError'), err.message);
      }
    };
  }

  /* ── account & server settings ───────────────────────────────────────── */

  function renderSettings() {
    $('#setUser').textContent = state.user || '—';

    const s = state.server || {};
    const rows = [];

    const reach = s.adminFrom === 'local' ? ['This PC only', 'good']
      : s.adminFrom === 'any' ? ['Anywhere on the internet', 'warn']
      : ['This PC and the local network', 'good'];
    rows.push(['Admin panel reachable from', reach[0], reach[1],
      'Set with MENU_ADMIN_FROM. The menus themselves stay public either way.']);

    rows.push(['Encryption', s.secure ? 'On — this page is over https' : 'Off — plain http',
      s.secure ? 'good' : 'warn',
      s.secure ? '' :
        'Anyone on the same network can read the admin password as it is typed. ' +
        'Restart with --https, or put the server behind a proxy that has a certificate.']);

    rows.push(['Trusted reverse proxy', s.trustProxy || 'None — using the socket address',
      s.trustProxy ? 'good' : '',
      s.trustProxy ? '' :
        'Only needed on a live domain. Without it, behind a proxy every visitor ' +
        'looks like 127.0.0.1 and the address-based checks stop working.']);

    rows.push(['Answers for host', (s.hosts && s.hosts.length) ? s.hosts.join(', ') : 'Any host for menus; only a local name for the panel',
      '', (s.hosts && s.hosts.length) ? '' :
        'On a domain, set MENU_HOSTS. Until then the panel refuses any DNS name ' +
        'it does not recognise, which is what stops a rebinding attack.']);

    rows.push(['Force https', s.forceHttps ? 'On' : 'Off', '', '']);
    rows.push(['Sign-in protection', 'Locks out after 5 wrong tries', 'good',
      'Then 1 minute, 5, 25, up to 2 hours. Counted per visitor address.']);

    $('#serverInfo').innerHTML = rows.map(([k, v, tone, note]) =>
      `<div class="kv__row"><span class="kv__k">${escapeHtml(k)}</span>` +
      `<span class="kv__v${tone ? ' kv__v--' + tone : ''}">${escapeHtml(v)}` +
      (note ? `<span class="kv__note">${escapeHtml(note)}</span>` : '') +
      `</span></div>`).join('');

    const t = state.toolchain || {};
    $('#toolInfo').innerHTML =
      `<div class="kv__row"><span class="kv__k">Status</span>` +
      `<span class="kv__v${t.ok ? ' kv__v--good' : ' kv__v--warn'}">` +
      `${t.ok ? 'Ready' : 'Not available'}` +
      (t.ok ? '' : `<span class="kv__note">Install it with: pip install pymupdf pillow</span>`) +
      `</span></div>` +
      (t.detail ? `<div class="kv__row"><span class="kv__k">Interpreter</span>` +
        `<span class="kv__v"><code>${escapeHtml(t.detail)}</code></span></div>` : '');
  }

  /* ── upload and build ────────────────────────────────────────────────── */

  function upload(p, file, body, { convert = false } = {}) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      return alert('Please choose a PDF.');
    }
    if (!state.toolchain.ok) {
      return alert('PDF conversion is unavailable.\n\n' + state.toolchain.detail);
    }

    const bar = $('.progress', body);
    const fill = $('.progress span', body);
    const label = $('.prog-label', body);
    const drop = $('.drop', body);
    bar.hidden = false;
    label.hidden = false;
    drop.style.display = 'none';

    /* fetch() cannot report upload progress, and a 30 MB PDF over Wi-Fi is
       long enough that a silent wait reads as a hang. XHR still can. */
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/projects/${p.slug}/pdf?name=${encodeURIComponent(file.name)}` +
      (convert ? '&convert=1' : ''));
    xhr.setRequestHeader('Content-Type', 'application/pdf');

    xhr.upload.onprogress = e => {
      if (!e.lengthComputable) return;
      const pct = Math.round((e.loaded / e.total) * 100);
      fill.style.width = pct + '%';
      label.textContent = `Uploading ${file.name} — ${pct}%`;
    };

    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 400) {
        bar.hidden = true;
        label.hidden = true;
        drop.style.display = '';
        return alert(data.error || `Upload failed (${xhr.status}).`);
      }
      fill.style.width = '0%';
      label.textContent = 'Building the book…';
      watchBuild(p, body);
    };

    xhr.onerror = () => {
      bar.hidden = true; label.hidden = true; drop.style.display = '';
      alert('The upload did not reach the server.');
    };

    xhr.send(file);
  }

  function watchBuild(p, body) {
    const fill = $('.progress span', body);
    const bar = $('.progress', body);
    const label = $('.prog-label', body);
    if (bar) bar.hidden = false;
    if (label) label.hidden = false;

    clearInterval(poll);
    poll = setInterval(async () => {
      let job, book;
      try { ({ job, book } = await api(`/projects/${p.slug}/build`)); }
      catch { return; }

      const status = job?.status || book?.status;

      if (status === 'building') {
        const total = job?.total || 0;
        const done = job?.done || 0;
        const pct = total ? Math.round((done / total) * 100) : 8;
        if (fill) fill.style.width = pct + '%';
        if (label) label.textContent = total
          ? `Rendering page ${done} of ${total}…`
          : 'Reading the PDF…';
        return;
      }

      clearInterval(poll);
      poll = null;

      if (status === 'failed') {
        if (label) label.textContent = '';
        alert('The book could not be built.\n\n' + (job?.error || book?.error || 'Unknown error.'));
      } else if (fill) {
        fill.style.width = '100%';
        if (label) label.textContent = 'Done.';
      }

      await refresh();
      const fresh = state.projects.find(x => x.id === p.id);
      if (fresh && location.hash.startsWith('#/p/' + fresh.slug)) route();
    }, 700);
  }

  /* ── new project ─────────────────────────────────────────────────────── */

  function wireNew() {
    const modal = $('#newModal');
    const name = $('#newName');
    const slug = $('#newSlug');
    let slugTouched = false;

    name.addEventListener('input', () => {
      if (!slugTouched) slug.value = slugify(name.value);
    });
    slug.addEventListener('input', () => { slugTouched = true; });
    slug.addEventListener('blur', () => { slug.value = slugify(slug.value); });

    const open = () => {
      closeSwitcher();
      $('#newForm').reset();
      $('#newAccent').value = '#a9762f';
      slugTouched = false;
      show($('#newError'), '');
      modal.showModal();
      name.focus();
    };
    // four ways in: the grid header, the switcher, the floating button
    ['#btnNew', '#btnNewSwitch', '#btnNewFab'].forEach(sel => {
      const el = $(sel); if (el) el.onclick = open;
    });

    $$('[data-cancel]', modal).forEach(b => b.onclick = () => modal.close());

    $('#newForm').onsubmit = async e => {
      e.preventDefault();
      const btn = $('#newSubmit');
      show($('#newError'), '');
      btn.disabled = true;

      try {
        const { project } = await api('/projects', {
          method: 'POST',
          body: {
            name: name.value,
            slug: slug.value,
            tagline: $('#newTagline').value,
            accent: $('#newAccent').value,
          },
        });

        const file = $('#newPdf').files[0];
        await refresh();
        modal.close();
        // a new project with a PDF goes straight to the section that shows it
        location.hash = '#/p/' + project.slug + (file ? '/menu' : '');
        route();

        if (file) {
          const body = $('#featMenu .feat__body');
          if (body) upload(project, file, body);
        }
      } catch (err) {
        show($('#newError'), err.message);
      } finally {
        btn.disabled = false;
      }
    };
  }

  /* ── chrome ──────────────────────────────────────────────────────────── */

  function wireChrome() {
    $$('.rail__item[data-tab]').forEach(b => {
      b.onclick = () => { location.hash = '#/' + b.dataset.tab; };
    });

    $('#switchBtn').onclick = e => { e.stopPropagation(); openSwitcher(); };
    $('#switchSearch').addEventListener('input', e => {
      const slug = (location.hash.match(/^#\/p\/([a-z0-9-]+)/i) || [])[1] || '';
      fillSwitchList(slug.toLowerCase(), e.target.value);
    });
    $('#switchSearch').addEventListener('keydown', e => {
      if (e.key === 'Escape') { closeSwitcher(); $('#switchBtn').focus(); }
      if (e.key === 'Enter') {
        const first = $('#switchList .switch__item');
        if (first) first.click();
      }
    });
    // a click anywhere else closes it, but not a click inside it
    document.addEventListener('click', e => {
      if (!e.target.closest('#switch')) closeSwitcher();
    });

    $$('#rangeSeg button').forEach(b => {
      b.onclick = () => {
        statsRange = Number(b.dataset.days) || 30;
        const slug = (location.hash.match(/^#\/p\/([a-z0-9-]+)/i) || [])[1];
        const p = state.projects.find(x => x.slug === slug);
        if (p) renderOverview(p);
      };
    });

    $('#btnLogout').onclick = async () => {
      await api('/logout', { method: 'POST' });
      location.reload();
    };

    const modal = $('#passModal');
    $('#btnPassword').onclick = () => {
      $('#passForm').reset();
      show($('#passError'), '');
      modal.showModal();
    };
    $$('[data-cancel]', modal).forEach(b => b.onclick = () => modal.close());

    $('#passForm').onsubmit = async e => {
      e.preventDefault();
      show($('#passError'), '');
      try {
        await api('/password', {
          method: 'POST',
          body: { current: $('#passCurrent').value, next: $('#passNext').value },
        });
        alert('Password changed. Please sign in again.');
        location.reload();
      } catch (err) {
        show($('#passError'), err.message);
      }
    };

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { $('#app').classList.remove('tray-open'); closeSwitcher(); }
    });
  }

  wireNew();
  wireChrome();
  wireQr();
  boot();
})();
