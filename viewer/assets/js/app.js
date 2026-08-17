/* ==========================================================================
   The shared 3D menu viewer.
   Builds a page-flip booklet from the artwork the admin panel rendered out of
   the restaurant's PDF, and layers on search, contents, zoom and page-turn
   audio.

   One copy of this file serves every project. Everything that differs between
   restaurants — the page count, the paper's proportions, the name, the accent
   colour and the dish index — arrives in book.json, which sits next to the
   artwork under the project's own address.
   ========================================================================== */

(() => {
  'use strict';

  /* Filled in from book.json before anything is drawn. */
  let TOTAL = 0;
  /* Softening the two lone leaves stops them swinging stiffly, but the engine
     then renders that leaf twice — once turning, once lying flat — which reads
     as a duplicate page. Left off; the gap is closed by the spine filler. */
  const SOFT_COVERS = false;
  /* Stiff "hard" leaves swing rigidly about the spine, and under the engine's
     perspective the free edge projects up to ~1.4x — on a book sized to fill
     the stage that burst outside the window on the cover and back cover.
     Every leaf turns as paper instead, which stays inside its own half. */
  const HARD      = [];
  const PRELOAD   = 6;                // pages gated behind the loader
  let RATIO = 1 / 1.414;              // A4 portrait until the PDF says otherwise

  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const el = {
    loader:    $('#loader'),
    fill:      $('#loaderFill'),
    pct:       $('#loaderPct'),
    stage:     $('#stage'),
    book:      $('#book'),
    bookStage: $('#bookStage'),
    scrim:     $('#scrim'),
    contents:  $('#contentsPanel'),
    search:    $('#searchPanel'),
    tocList:   $('#tocList'),
    input:     $('#searchInput'),
    results:   $('#searchResults'),
    meta:      $('#searchMeta'),
    prev:      $('#btnPrev'),
    next:      $('#btnNext'),
  };

  let flip = null;
  let data = { pages: [], sections: [] };
  let items = [];
  let ext = 'webp';
  let soundOn = true;
  let openPanel = null;
  let curPage = 1;      // single source of truth now the counter chrome is gone
  let zoom = 1;         // 1 | 1.4 | 1.9 — a real layout size, never a scale
  let natural = null;   // the leaf size the window allows at 1x

  /* `?v=` is the build stamp. Re-uploading a PDF writes new artwork to the
     same filenames, so without it a guest who had already opened the menu
     would keep seeing the old pages out of their own cache. */
  const pageSrc = n => `pages/p${String(n).padStart(2, '0')}.${ext}${stamp}`;
  const thumbSrc = n => `pages/thumbs/p${String(n).padStart(2, '0')}.webp${stamp}`;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  let stamp = '';


  /* ───────────────────────── boot ───────────────────────── */

  async function boot() {
    /* Every load starts on the closed cover, centred — however far the guest
       had read before, and whatever is left in the address bar. A stale `#p=`
       from an older visit used to reopen the book half-read and off to one
       side, so it is stripped rather than honoured. */
    if (location.hash) {
      history.replaceState(null, '', location.pathname + location.search);
    }

    ext = (await supportsWebP()) ? 'webp' : 'jpg';

    /* Unlike the hand-built menus, here the index is not optional: it carries
       the page count, so there is no book to draw without it. */
    try {
      const res = await fetch('book.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      data = await res.json();
    } catch (err) {
      return giveUp(err);
    }

    TOTAL = Math.max(0, data.totalPages | 0);
    if (!TOTAL) return giveUp(new Error('This book has no pages yet.'));
    if (data.ratio > 0.2 && data.ratio < 5) RATIO = data.ratio;
    stamp = data.builtAt ? '?v=' + encodeURIComponent(data.builtAt) : '';

    brand();
    items = (data.sections || []).flatMap(s =>
      (s.items || []).map(it => ({ ...it, section: s.title, page: s.page })));

    buildPages();
    await preload();

    el.stage.hidden = false;
    initFlip();
    buildContents();
    wire();

    el.loader.classList.add('is-done');
    setTimeout(() => { el.loader.hidden = true; }, 700);
  }

  /* The shell is one shared file, so the restaurant's own name, tagline and
     accent are painted on at runtime rather than baked into the markup. */
  function brand() {
    const name = data.name || 'Menu';
    document.title = name + ' · Menu';
    const wordmark = $('#brandName');
    const tag = $('#brandTag');
    if (wordmark) wordmark.textContent = name;
    if (tag) tag.textContent = data.tagline || '';
    if (tag && !data.tagline) tag.hidden = true;
    if (/^#[0-9a-f]{6}$/i.test(data.accent || '')) {
      document.documentElement.style.setProperty('--gold', data.accent);
      document.documentElement.style.setProperty('--gold-lt', data.accent);
      const theme = $('meta[name="theme-color"]');
      if (theme) theme.content = data.accent;
    }
  }

  /* A book that cannot load its index is a dead end, so say so on the loader
     the guest is already looking at instead of leaving it spinning. */
  function giveUp(err) {
    console.error('menu:', err);
    const inner = $('.loader__inner');
    if (inner) {
      inner.innerHTML =
        '<p class="loader__tag">This menu is not available yet.</p>' +
        '<p class="loader__tag" style="opacity:.6;font-size:12px">Please check back shortly.</p>';
    }
  }

  function supportsWebP() {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve(img.height === 1);
      img.onerror = () => resolve(false);
      img.src = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
    });
  }

  /* Page markup is generated up front; only the first few images are eager so
     the booklet opens fast and the rest stream in behind it. */
  function buildPages() {
    const frag = document.createDocumentFragment();
    for (let n = 1; n <= TOTAL; n++) {
      const page = document.createElement('div');
      page.className = 'page';
      page.dataset.page = n;
      if (HARD.includes(n)) page.dataset.density = 'hard';

      const img = document.createElement('img');
      img.src = pageSrc(n);
      img.alt = `Menu page ${n}`;
      img.decoding = 'async';
      img.draggable = false;
      if (n > PRELOAD) img.loading = 'lazy';
      img.fetchPriority = n <= 2 ? 'high' : n <= PRELOAD ? 'auto' : 'low';

      page.appendChild(img);
      frag.appendChild(page);
    }
    el.book.appendChild(frag);
  }

  function preload() {
    return new Promise(resolve => {
      let done = 0;
      // a short book has fewer pages than the loader would like to gate on;
      // asking for the ones past the end just 404s in the console
      const need = Math.min(PRELOAD, TOTAL);
      const tick = () => {
        done++;
        const p = Math.round((done / need) * 100);
        el.fill.style.width = p + '%';
        el.pct.textContent = p;
        if (done >= need) setTimeout(resolve, 220);
      };
      for (let n = 1; n <= need; n++) {
        const img = new Image();
        img.onload = img.onerror = tick;
        img.src = pageSrc(n);
      }
      // never let a stalled asset trap the visitor on the loader
      setTimeout(resolve, 9000);
    });
  }


  /* ───────────────────────── flipbook ───────────────────────── */

  /* The engine goes single-page when the stage is narrower than 2 x minWidth,
     so minWidth is really "how eagerly do we split into a spread". On a stage
     taller than it is wide — phones, and tablets held upright — one large page
     reads far better than two cramped ones. */
  function preferredMinWidth() {
    const r = el.bookStage.getBoundingClientRect();
    return r.height > r.width * 1.05 ? 4000 : 260;
  }

  function initFlip() {
    flip = new St.PageFlip(el.book, {
      width:  550,
      height: 550 / RATIO,
      size: 'stretch',
      minWidth: preferredMinWidth(),
      maxWidth: 1600,          // high enough that the window, not this, is the limit
      minHeight: 360,
      maxHeight: 2400,
      /* Keeps the printed pairing: cover alone, then [2,3] [4,5] … so every
         section divider faces its own menu page, exactly as the PDF is laid
         out. (Turning this off pairs [1,2] [3,4] … which splits each divider
         from its dishes.) */
      showCover: true,
      usePortrait: true,
      mobileScrollSupport: false,
      /* a longer turn reads as a heavier, better-made page — the engine
         interpolates over this window, so more time means more frames and a
         visibly smoother sweep */
      flippingTime: 1100,
      /* The engine paints a grey drop-shadow beside the book and along the
         spine. That was built for the old dark backdrop; on a transparent page
         it just reads as a grey slab next to the artwork, so it is off. */
      maxShadowOpacity: 0,
      drawShadow: false,
      swipeDistance: 26,
      showPageCorners: true,
      disableFlipByClick: false,
      useMouseEvents: true,
    });

    flip.loadFromHTML($$('.page', el.book));

    /* loadFromHTML() writes minWidth/minHeight onto the host element as real
       CSS, so raising the threshold would otherwise blow the stage out
       horizontally. The layout already sizes the container; clearing these
       leaves the settings free to drive the portrait/landscape choice alone. */
    el.book.style.minWidth = '0px';
    el.book.style.minHeight = '0px';

    if (SOFT_COVERS) softenLoneLeaves();
    unlagTouch();

    /* The sound belongs to the movement.

       An arrow or a click puts the engine into 'flipping', so that is the cue
       — hanging it off the 'flip' event instead played it a second late, as
       the page landed rather than as it lifted.

       A dragged corner never enters 'flipping': the engine goes straight from
       'user_fold' to 'read' when the page is released. So a drag is caught on
       the page actually changing. A corner peeked at and let go produces no
       page change, and stays silent — which is right. */
    let dragging = false;

    flip.on('flip', e => {
      onPage(e.data + 1);
      if (dragging) { dragging = false; playFlip(); }
    });

    flip.on('changeState', e => {
      if (e.data === 'flipping') playFlip();
      else if (e.data === 'user_fold') dragging = true;
      else if (e.data === 'read') dragging = false;
    });
    flip.on('changeOrientation', () => { shadeGutter(); snugBlock(); });

    onPage(1);
    snugBlock();

    window.addEventListener('resize', debounce(() => {
      try {
        // getSettings() hands back the live object, so the spread/single
        // threshold can follow a rotated or resized window
        const s = flip.getSettings();
        s.minWidth = preferredMinWidth();
        flip.update();
      } catch { /* mid-animation resize */ }
      shadeGutter();
      snugBlock();
    }, 160));
  }

  /* ────────────────────────── touch responsiveness ──────────────────────────
     Why a turn felt sluggish on a phone but fine with a mouse.

     The engine starts a mouse drag on mousedown, immediately. A finger is
     handled differently — onTouchStart only schedules the drag:

       this.touchPoint = { point, time: Date.now() };
       setTimeout(() => this.app.startUserTouch(point), this.swipeTimeout);

     with swipeTimeout fixed at 250ms and not exposed as a setting. That delay
     exists so onTouchEnd can tell a quick flick (a swipe, which auto-turns)
     from a slow drag. The cost is that for the first quarter second the page
     does not follow your finger at all, and when it finally engages it engages
     from where the finger *started* — so the page jumps to catch up. That
     stall-then-snap is what reads as "not smooth", and it happens on every
     touch turn.

     Simply zeroing swipeTimeout would fix the lag and silently kill swiping,
     since onTouchEnd tests the same number as its flick window.

     So only the two handlers that cause the delay are replaced. The drag now
     engages on the first actual finger movement — no timer, and anchored to
     the real starting point so there is nothing to catch up on. A tap still
     folds nothing, because a tap never moves. onTouchEnd is left exactly as
     the library wrote it, so flick-to-swipe still works off the untouched
     touchPoint.time and swipeTimeout.

     Handlers are bound by reference at addEventListener time, so they are
     unregistered before being swapped and re-registered after. */
  function unlagTouch() {
    const ui = flip && flip.ui;
    if (!ui || typeof ui.setHandlers !== 'function' || typeof ui.removeHandlers !== 'function') return;
    if (typeof ui.getMousePos !== 'function' || typeof ui.checkTarget !== 'function') return;

    ui.removeHandlers();

    let engaged = false;

    ui.onTouchStart = e => {
      if (!ui.checkTarget(e.target) || !e.changedTouches.length) return;
      const t = e.changedTouches[0];
      // same record the untouched onTouchEnd reads to detect a flick
      ui.touchPoint = { point: ui.getMousePos(t.clientX, t.clientY), time: Date.now() };
      engaged = false;
      if (!ui.app.getSettings().mobileScrollSupport) e.preventDefault();
    };

    ui.onTouchMove = e => {
      if (!e.changedTouches.length || !ui.touchPoint) return;
      const t = e.changedTouches[0];
      const at = ui.getMousePos(t.clientX, t.clientY);
      if (!engaged) {
        engaged = true;
        // from the original contact point, so the fold lines up under the finger
        ui.app.startUserTouch(ui.touchPoint.point);
      }
      ui.app.userMove(at, true);
    };

    ui.setHandlers();
  }

  const isPortrait = () =>
    !!(flip && flip.getOrientation && flip.getOrientation() === 'portrait');

  /* The closed cover used to be slid to the middle of the stage with a CSS
     transform. It is gone on purpose: that transform animated against the
     engine's own turn, so on the first and last leaf the spread came apart
     down the middle mid-flip. The engine positions the book; nothing else
     touches it. */

  function softenLoneLeaves() {
    try {
      const pages = flip.getPageCollection();
      [0, TOTAL - 1].forEach(i => pages.getPage(i).setDensity('soft'));
    } catch { /* engine internals moved — the book still turns, just stiffly */ }
  }

  /* ── spine filler ──────────────────────────────────────────────────────
     The cover and the back cover stand alone, so half the spread is bare.
     The moment one of them starts to swing open, the engine has not drawn
     anything in that bare half yet and the backdrop showed straight through
     the middle of the book — the "tearing" on the first and last page.

     Rather than a blank sheet (which reads as an extra empty page) or making
     those leaves soft (which makes the engine draw the same leaf twice, once
     turning and once lying flat — the "copy page"), drop in the *real* page
     that is about to land there: page 2 behind the front cover, page 23
     behind the back cover. It sits under the leaves, so the opening cover
     lifts off it exactly as it would off paper. */

  /* ── keep the block exactly as wide as the open spread ────────────────
     The engine draws a stiff leaf with `left: 0` and rotates it about its own
     inner edge, ignoring the spread's offset inside the block. Whenever the
     book is height-limited the spread is narrower than the block, so that
     offset is real — and the cover swung about a hinge sitting well to the
     left of the spine, opening a gap down the middle of the book. Sizing the
     block to the spread makes the offset zero, so the hinge IS the spine and
     the two covers turn flush, exactly like every other page. */
  function snugBlock(retry = 0) {
    if (!flip) return;

    /* Zoomed: pin the box to the natural size times the zoom factor. The
       engine then lays the book out that big for real, so pointer maths and
       geometry stay in step — see the note on .stage.is-zoomed in style.css.
       Never released first: while zoomed the wrapper sizes to its content, so
       a released box would collapse both of them to nothing. */
    if (zoom > 1) {
      if (!natural) return;
      el.book.style.width = Math.round(natural.w * (isPortrait() ? 1 : 2) * zoom) + 'px';
      el.book.style.height = Math.round(natural.h * zoom) + 'px';
      try { flip.update(); } catch { /* mid-animation */ }
      return;
    }

    /* Hand the block back to the layout before measuring. Without this it
       keeps measuring a leaf inside the bounds it was pinned to last time, so
       the book can shrink with the window but never grow back — resize a
       phone-width window out to a desktop one and it stayed phone-sized. */
    if (retry === 0) {
      el.book.style.width = '';
      el.book.style.height = '';
      try { flip.update(); } catch { /* mid-animation */ }
      requestAnimationFrame(() => snugBlock(1));
      return;
    }

    const leaf = $$('.stf__item', el.book).find(e => e.offsetWidth > 2);
    if (!leaf) {
      if (retry < 20) requestAnimationFrame(() => snugBlock(retry + 1));
      return;
    }

    // the box was just released, so this leaf IS the size the window allows
    if (retry === 1) natural = { w: leaf.offsetWidth, h: leaf.offsetHeight };

    if (isPortrait()) {
      /* One page is narrower than the screen is tall, and the engine draws a
         leaf at `top: 0` — it never centres it — so the spare height piled up
         underneath and the book sat against the top of the screen. Sizing the
         block to the leaf lets the flex layout centre it. */
      const wantH = Math.round(leaf.offsetHeight);
      if (Math.abs(el.book.offsetHeight - wantH) <= 1) return sizeEdges();
      el.book.style.height = wantH + 'px';
    } else {
      /* Landscape needs the block snug on both axes.

         Width: or the engine hinges a stiff cover well to the left of the
         spine and the spread tears open down the middle.

         Height: at rest the engine centres a leaf inside the block, but the
         moment it turns one it redraws that leaf at `top: 0`. Wherever the
         window is wide-but-short the leaf is shorter than the block, so the
         page jumped upwards as it started to turn and dropped back at the
         end. With the block the same height as a leaf, `top: 0` IS the
         centred position and nothing moves. */
      const wantW = Math.round(leaf.offsetWidth * 2);
      const wantH = Math.round(leaf.offsetHeight);
      if (Math.abs(el.book.offsetWidth - wantW) <= 1 &&
          Math.abs(el.book.offsetHeight - wantH) <= 1) return sizeEdges();
      el.book.style.width = wantW + 'px';
      el.book.style.height = wantH + 'px';
    }

    try { flip.update(); } catch { /* mid-animation */ }
    if (retry < 8) requestAnimationFrame(() => snugBlock(retry + 1));
  }

  /* The closed cover is left exactly where the engine parks it — in its own
     half of the spread. An earlier build slid it to the middle of the window,
     but that shift had to be released the instant a corner was touched, so the
     cover visibly jumped sideways on hover. Leaving it put means it opens from
     the same place it sits. */


  /* ── page-edge stacks ──────────────────────────────────────────────────
     The visible thickness of the paper either side of the spread. Measured
     off whatever is lying flat right now, so it follows the book at any window
     size, and only ever at rest — a leaf in mid-air is not part of a block. */
  function sizeEdges() {
    const L = $$('.edge--left', el.bookStage)[0];
    const R = $$('.edge--right', el.bookStage)[0];
    if (!L || !R) return;

    const flat = $$('.stf__item.--simple', el.book)
      .filter(e => e.offsetWidth > 2 && getComputedStyle(e).display !== 'none');
    if (!flat.length) return;

    const stage = el.bookStage.getBoundingClientRect();
    const r = flat.map(e => e.getBoundingClientRect());
    const left = Math.min(...r.map(x => x.left)) - stage.left;
    const right = Math.max(...r.map(x => x.right)) - stage.left;
    const top = Math.min(...r.map(x => x.top)) - stage.top;
    const height = Math.max(...r.map(x => x.bottom)) - stage.top - top;

    // how much paper is left on each side, as a share of the whole book
    const room = parseFloat(getComputedStyle(document.documentElement)
      .getPropertyValue('--edge-room')) || 17;
    const max = room - 3;
    const behind = Math.round(max * (curPage - 1) / (TOTAL - 1));
    const ahead = Math.round(max * (TOTAL - curPage) / (TOTAL - 1));

    /* Below a few pixels a stack stops reading as paper and just looks like a
       stray rule down the side of the book — so it is hidden until there is
       enough of it to see. */
    const MIN = 3;

    const place = (el_, w, x) => {
      el_.style.setProperty('--ew', w + 'px');
      el_.style.setProperty('--ex', Math.round(x) + 'px');
      el_.style.setProperty('--ey', Math.round(top) + 'px');
      el_.style.setProperty('--eh', Math.round(height) + 'px');
      el_.classList.toggle('is-on', w >= MIN);
    };
    place(L, behind, left - behind);
    place(R, ahead, right);
  }


  /* Spine shading. showCover pairs [2,3] [4,5] … so even pages sit on the left
     of the gutter and odd pages on the right; the two lone covers get neither. */
  function shadeGutter() {
    const portrait = isPortrait();
    $$('.page', el.book).forEach(p => {
      p.classList.remove('page--left', 'page--right');
      const n = +p.dataset.page;
      if (portrait || n === 1 || n === TOTAL) return;
      p.classList.add(n % 2 === 0 ? 'page--left' : 'page--right');
    });
  }

  function onPage(n) {
    curPage = clamp(n, 1, TOTAL);

    const idx = flip ? flip.getCurrentPageIndex() : curPage - 1;
    el.prev.disabled = idx <= 0;
    el.next.disabled = idx >= TOTAL - 1;

    highlightToc(curPage);
    requestAnimationFrame(sizeEdges);   // the blocks thin as you work through

    /* The page is deliberately NOT written into the URL: a `#p=` left behind
       would reopen the book half-read on the next visit. Every load starts on
       the closed cover instead. */
    document.documentElement.dataset.page = curPage;
    shadeGutter();
  }

  const goNext = () => flip && flip.flipNext();
  const goPrev = () => flip && flip.flipPrev();

  function goTo(n, animate = true) {
    if (!flip) return;
    const idx = clamp(n, 1, TOTAL) - 1;
    animate ? flip.flip(idx) : flip.turnToPage(idx);
    onPage(idx + 1);
  }

  function pageFromHash() {
    const m = location.hash.match(/p=(\d+)/);
    return m ? clamp(+m[1], 1, TOTAL) : 1;
  }


  /* ───────────────────────── page-turn audio ─────────────────────────
     Synthesised rather than shipped as a file — nothing to download, nothing
     to license, and no third-party asset in the project.

     Tuned to the reference flipbook's own turn sound, which was decoded and
     measured rather than guessed at. What that file actually is:

       sounding ~0.30s, a fast attack peaking about a third of the way in,
       then a decay with a little tail
       centroid ~3.7kHz, and by energy: 6% under 200Hz, 6% to 800Hz,
       14% to 2kHz, 55% across 2-6kHz, 18% above

     So it is a short bright rustle, not the low swell this used to be. The
     brightness is what makes paper sound like paper; what grated before was
     a hard click on top of it, which is gone. Each turn varies slightly. */

  let actx = null;

  function audioCtx() {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx && actx.state === 'suspended') actx.resume();
    return actx;
  }

  function playFlip() {
    if (!soundOn) return;
    try {
      const c = audioCtx();
      if (!c) return;

      const t0 = c.currentTime;
      const dur = 0.30 + Math.random() * 0.05;
      const out = c.createGain();
      out.gain.value = 1;
      out.connect(c.destination);

      const n = Math.floor(c.sampleRate * dur);
      const buf = c.createBuffer(1, n, c.sampleRate);
      const ch = buf.getChannelData(0);
      const peakAt = 0.34;                       // where the reference peaks
      for (let i = 0; i < n; i++) {
        const t = i / n;
        // quick rise to the peak, then an exponential fall with a soft tail
        const env = t < peakAt
          ? Math.pow(t / peakAt, 0.8)
          : Math.exp(-(t - peakAt) * 6.5) * 0.92 + 0.08 * (1 - t);
        // gentle fibre texture — enough to read as paper, no hard spikes
        const tex = 0.8 + 0.4 * Math.random();
        ch[i] = (Math.random() * 2 - 1) * env * tex * 0.6;
      }
      const src = c.createBufferSource();
      src.buffer = buf;

      // the body of it sits where the reference does, easing down as it lands
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 0.8;
      bp.frequency.setValueAtTime(2700 + Math.random() * 300, t0);
      bp.frequency.exponentialRampToValueAtTime(1700, t0 + dur);

      // keep the low rumble out; the reference has almost none
      const hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 900;

      // and trim the very top so it is crisp rather than fizzy
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 5200;
      lp.Q.value = 0.5;

      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.075, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      src.connect(bp).connect(hp).connect(lp).connect(g).connect(out);
      src.start(t0);
    } catch { /* audio unavailable — silent is fine */ }
  }


  /* ───────────────────────── contents ───────────────────────── */

  function buildContents() {
    /* The contents come from whatever heading the converter found at the top
       of each page. A page it could not read a heading off — a photo spread,
       a cover — still gets a row, because a guest scrolling the drawer needs
       every page reachable, not only the ones with big type on them. */
    const titles = new Map();
    (data.pages || []).forEach(p => {
      const t = (p.title || '').trim();
      if (t) titles.set(p.page, t);
    });
    (data.sections || []).forEach(s => {
      const t = (s.title || '').trim();
      if (t && !titles.has(s.page)) titles.set(s.page, t);
    });

    const entries = [];
    for (let n = 1; n <= TOTAL; n++) {
      entries.push({
        page: n,
        title: titles.get(n) || (n === 1 ? 'Cover' : `Page ${n}`),
        plain: !titles.has(n),
      });
    }

    el.tocList.innerHTML = '';
    entries.forEach(e => {
      const b = document.createElement('button');
      b.className = 'toc__item' + (e.plain ? ' toc__item--plain' : '');
      b.dataset.page = e.page;
      b.innerHTML =
        `<img class="toc__thumb" src="${thumbSrc(e.page)}" alt="" loading="lazy" decoding="async">` +
        `<span class="toc__name">${titleCaseHtml(e.title)}</span>` +
        `<span class="toc__dots"></span>` +
        `<span class="toc__meta">p.&nbsp;${e.page}</span>`;
      b.addEventListener('click', () => { goTo(e.page); closePanel(); });
      el.tocList.appendChild(b);
    });
  }

  function highlightToc(cur) {
    const btns = $$('.toc__item', el.tocList);
    let active = null;
    btns.forEach(b => {
      b.classList.remove('is-cur');
      if (+b.dataset.page <= cur) active = b;
    });
    if (active) active.classList.add('is-cur');
  }

  /* \b sits either side of an apostrophe or accent in JS, so the plain
     \b([a-z]) form turned "kid's" into "Kid'S". Cased off separators.
   *
   * Returns HTML, and the name says so, because every caller drops the result
   * straight into innerHTML.
   *
   * The escape is not optional here. Page headings and section names are text
   * the converter lifted verbatim out of an uploaded PDF — a file the platform
   * did not write and cannot vouch for. A heading reading
   * `<img src=x onerror=...>` would otherwise become live markup on the
   * restaurant's public menu. The Content-Security-Policy would refuse to run
   * it, but a policy is the net, not the floor: the escape is the floor. */
  function titleCaseHtml(s) {
    const cased = String(s == null ? '' : s)
      .toLowerCase()
      .replace(/(^|[\s(\[/·,&-])(\p{Ll})/gu, (m, pre, c) => pre + c.toUpperCase());
    // &Amp; -> & has to happen before escaping, or it would only ever see &amp;
    return escapeHtml(cased.replace(/&Amp;/gi, '&'));
  }


  /* ───────────────────────── search ───────────────────────── */

  function runSearch() {
    const q = el.input.value.trim().toLowerCase();
    if (!q) return render(items, [], '');

    const terms = q.split(/\s+/).filter(Boolean);

    const dishes = items
      .map(i => {
        const hay = (i.name + ' ' + i.section + ' ' + (i.desc || '')).toLowerCase();
        if (!terms.every(t => hay.includes(t))) return null;
        const at = i.name.toLowerCase().indexOf(terms[0]);
        return { i, score: at === 0 ? 0 : at < 0 ? 60 : 20 + at };
      })
      .filter(Boolean)
      .sort((a, b) => a.score - b.score || a.i.name.localeCompare(b.i.name))
      .map(r => r.i);

    /* The converter only records a dish when it can see a price beside it, so
       on a menu that prices by the section — or one that is mostly pictures —
       the dish list is thin. The full text of every page is kept for exactly
       that case: whatever the dish index misses, the page text still finds,
       and the guest is sent to the right leaf either way. */
    const hitPages = new Set(dishes.map(d => d.page));
    const pages = (data.pages || [])
      .filter(p => !hitPages.has(p.page))
      .map(p => {
        const text = (p.text || '').toLowerCase();
        if (!terms.every(t => text.includes(t))) return null;
        return { page: p.page, title: p.title || '', snippet: snippetAround(p.text, terms[0]) };
      })
      .filter(Boolean);

    render(dishes, pages, q);
  }

  /* A window of the page's text around the first hit, so a text result reads
     as a quotation from the menu rather than as a bare page number. */
  function snippetAround(text, term) {
    const at = (text || '').toLowerCase().indexOf(term);
    if (at < 0) return (text || '').slice(0, 110);
    const from = Math.max(0, at - 45);
    return (from ? '…' : '') + text.slice(from, from + 120).trim() + '…';
  }

  function render(list, pages, q) {
    el.results.innerHTML = '';

    if (!items.length && !(data.pages || []).length) {
      el.meta.textContent = '';
      el.results.innerHTML =
        '<p class="empty">This menu has no searchable text.<br>' +
        'It was built from a scanned PDF, so please browse the pages.</p>';
      return;
    }
    if (!list.length && !pages.length) {
      el.meta.textContent = '';
      el.results.innerHTML =
        `<p class="empty">Nothing matched${q ? ` &ldquo;${escapeHtml(q)}&rdquo;` : ''}.<br>Try another dish or ingredient.</p>`;
      return;
    }

    const bits = [];
    if (list.length) bits.push(`${list.length} ${list.length === 1 ? 'dish' : 'dishes'}`);
    if (pages.length) bits.push(`${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`);
    el.meta.textContent = bits.join(' · ');

    const frag = document.createDocumentFragment();

    list.slice(0, 120).forEach(i => {
      const b = document.createElement('button');
      b.className = 'result';
      b.innerHTML =
        `<span class="result__main">` +
          `<span class="result__name">${mark(i.name, q)}</span>` +
          `<span class="result__sub">${titleCaseHtml(i.section)} &middot; p.&nbsp;${+i.page || 0}</span>` +
          (i.desc ? `<span class="result__desc">${mark(i.desc, q)}</span>` : '') +
        `</span>` +
        `<span class="result__price">${escapeHtml(i.price || '')}</span>`;
      b.addEventListener('click', () => { goTo(i.page); closePanel(); });
      frag.appendChild(b);
    });

    pages.slice(0, 40).forEach(p => {
      const b = document.createElement('button');
      b.className = 'result result--page';
      b.innerHTML =
        `<span class="result__main">` +
          `<span class="result__name">${titleCaseHtml(p.title || `Page ${p.page}`)}</span>` +
          `<span class="result__sub">on this page &middot; p.&nbsp;${p.page}</span>` +
          `<span class="result__desc">${mark(p.snippet, q)}</span>` +
        `</span>`;
      b.addEventListener('click', () => { goTo(p.page); closePanel(); });
      frag.appendChild(b);
    });

    el.results.appendChild(frag);
  }

  function mark(name, q) {
    const safe = escapeHtml(name);
    if (!q) return safe;
    const terms = [...new Set(q.split(/\s+/).filter(t => t.length > 1))];
    if (!terms.length) return safe;
    const re = new RegExp(`(${terms.map(escapeRe).join('|')})`, 'ig');
    return safe.replace(re, '<mark>$1</mark>');
  }

  const escapeHtml = s => s.replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');


  /* ───────────────────────── panels ───────────────────────── */

  function showPanel(p) {
    if (openPanel) closePanel();
    openPanel = p;
    p.hidden = false;
    el.scrim.hidden = false;
    requestAnimationFrame(() => {
      p.classList.add('is-open');
      el.scrim.classList.add('is-on');
    });
    if (p === el.search) setTimeout(() => el.input.focus(), 260);
  }

  function closePanel() {
    if (!openPanel) return;
    const p = openPanel;
    openPanel = null;
    p.classList.remove('is-open');
    el.scrim.classList.remove('is-on');
    setTimeout(() => { p.hidden = true; el.scrim.hidden = true; }, 420);
  }



  /* ───────────────────────── zooming the book ─────────────────────────
     Grows the booklet itself rather than opening a picture of one page. Once
     it is bigger than the window the stage scrolls, and a drag pans it. */

  const ZOOMS = [1, 1.4, 1.9];

  function setZoomLevel(z) {
    /* Coming back to 1x has to release the pinned box and re-measure, which
       only works while the wrapper is still full-size — so drop the class
       first and let snugBlock do its normal released measurement. */
    zoom = z;
    el.stage.classList.toggle('is-zoomed', zoom > 1);
    snugBlock();

    // keep looking at the middle of the book after it changes size
    requestAnimationFrame(() => {
      const s = el.bookStage;
      s.scrollLeft = (s.scrollWidth - s.clientWidth) / 2;
      s.scrollTop = (s.scrollHeight - s.clientHeight) / 2;
      sizeEdges();
    });
  }

  function wireBookZoom() {
    const btn = $('#btnZoom');
    if (btn) btn.addEventListener('click', () =>
      setZoomLevel(ZOOMS[(ZOOMS.indexOf(zoom) + 1) % ZOOMS.length]));

    // drag to pan while zoomed — the leaves ignore pointers then, so this
    // never fights a page turn
    let from = null;
    const s = el.bookStage;

    s.addEventListener('pointerdown', e => {
      if (zoom === 1) return;
      from = { x: e.clientX, y: e.clientY, l: s.scrollLeft, t: s.scrollTop };
      s.classList.add('is-panning');
      s.setPointerCapture(e.pointerId);
    });
    s.addEventListener('pointermove', e => {
      if (!from) return;
      s.scrollLeft = from.l - (e.clientX - from.x);
      s.scrollTop = from.t - (e.clientY - from.y);
    });
    const stop = () => { from = null; s.classList.remove('is-panning'); };
    s.addEventListener('pointerup', stop);
    s.addEventListener('pointercancel', stop);

    s.addEventListener('wheel', e => {
      if (!e.ctrlKey) return;                 // pinch-zoom gesture on a trackpad
      e.preventDefault();
      const i = ZOOMS.indexOf(zoom);
      setZoomLevel(ZOOMS[clamp(i + (e.deltaY < 0 ? 1 : -1), 0, ZOOMS.length - 1)]);
    }, { passive: false });
  }


  /* ───────────────────────── wiring ───────────────────────── */

  function wire() {
    el.prev.addEventListener('click', goPrev);
    el.next.addEventListener('click', goNext);

    wireBookZoom();

    const btnFull = $('#btnFull');
    if (btnFull) btnFull.addEventListener('click', toggleFull);

    /* Menu and Search exist in the markup on every screen but are only shown
       on phones, so guard rather than assume. */
    const btnSearch = $('#btnSearch');
    const btnContents = $('#btnContents');

    if (btnContents) btnContents.addEventListener('click', () =>
      openPanel === el.contents ? closePanel() : showPanel(el.contents));

    if (btnSearch) btnSearch.addEventListener('click', () => {
      if (openPanel === el.search) return closePanel();
      showPanel(el.search);
      if (!el.results.children.length) runSearch();
    });

    $$('[data-close]').forEach(b => b.addEventListener('click', closePanel));
    el.scrim.addEventListener('click', closePanel);

    el.input.addEventListener('input', debounce(runSearch, 110));


    document.addEventListener('fullscreenchange', () => {
      const on = !!document.fullscreenElement;
      el.stage.classList.toggle('is-full', on);
      const b = $('#btnFull');
      if (b) b.setAttribute('aria-pressed', String(on));
    });

    /* the on-screen tool buttons are gone, so these are the way in */
    document.addEventListener('keydown', e => {
      // e.target is the document itself when nothing is focused, and that has
      // no .matches — without the guard every shortcut throws
      if (e.target instanceof Element && e.target.matches('input, textarea')) {
        if (e.key === 'Escape') { el.input.blur(); closePanel(); }
        return;
      }
      switch (e.key) {
        case 'ArrowRight': case 'PageDown': case ' ': e.preventDefault(); goNext(); break;
        case 'ArrowLeft':  case 'PageUp':            e.preventDefault(); goPrev(); break;
        case 'Home': goTo(1); break;
        case 'End':  goTo(TOTAL); break;
        case 'Escape':
          if (zoom > 1) setZoomLevel(1); else closePanel();
          break;
        case 'f': case 'F': toggleFull(); break;
        case 'z': case 'Z':
          setZoomLevel(ZOOMS[(ZOOMS.indexOf(zoom) + 1) % ZOOMS.length]);
          break;
        case 'm': case 'M': soundOn = !soundOn; break;   // mute the page turns
        case 'c': case 'C':
          openPanel === el.contents ? closePanel() : showPanel(el.contents);
          break;
        case '/': case 's': case 'S':
          e.preventDefault();
          if (openPanel === el.search) { closePanel(); break; }
          showPanel(el.search);
          if (!el.results.children.length) runSearch();
          break;
      }
    });

    window.addEventListener('hashchange', () => {
      const n = pageFromHash();
      if (n !== curPage) goTo(n);
    });
  }

  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }

  function debounce(fn, ms) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }


  document.readyState === 'loading'
    ? document.addEventListener('DOMContentLoaded', boot)
    : boot();
})();
