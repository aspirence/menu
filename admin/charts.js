/* ==========================================================================
   Charts, drawn as inline SVG.

   No library: the panel's Content-Security-Policy allows scripts from this
   origin only, and a trend line plus a sparkline is not worth 200 KB of
   dependency anyway.

   The specs here are fixed on purpose — 2px lines, an area wash at 10%, an
   8px end marker ringed in the surface colour, hairline recessive gridlines,
   a legend whenever there are two series and a direct label only on the last
   point. The data is the only thing allowed to be loud.

   The two series are page views and unique visitors: both are counts of the
   same kind of thing, so they share one axis. Two scales on one plot would
   invent a relationship that is not in the numbers.
   ========================================================================== */

window.Charts = (() => {
  'use strict';

  /* Re-validated for the Box panel against the white card the chart sits on
     with the dataviz palette checker — lightness band, chroma floor, CVD
     separation (ΔE 29.2 protan / 26.5 tritan), normal-vision separation
     (ΔE 34.5) and contrast all pass. Series one is the Box accent itself;
     series two is a warm amber. Blue against amber rather than blue against
     green: under red-green colour blindness the green pairing collapses. */
  const SERIES = {
    views:    { color: '#0061d5', label: 'Page views' },
    visitors: { color: '#c26a12', label: 'Visitors' },
    qr:       { color: '#0061d5', label: 'QR scans' },
  };

  /* the colour of the card the chart sits on — it rings the end markers so an
     overlapping point still reads as two marks rather than one blob */
  const SURFACE = '#ffffff';
  const GRID = 'rgba(21,31,38,.10)';
  const INK_DIM = '#5b6670';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const fmt = n => Number(n || 0).toLocaleString();

  /* Axis ticks a person would actually say out loud: 0, 5, 10 — never 0, 3.7,
     7.4. Rounds the top up to the next clean step. */
  function niceScale(max, steps = 4) {
    if (max <= 0) return { top: steps, ticks: Array.from({ length: steps + 1 }, (_, i) => i) };
    const raw = max / steps;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) || 10 * mag;
    const top = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = 0; v <= top + 1e-9; v += step) ticks.push(Math.round(v * 1000) / 1000);
    return { top, ticks };
  }

  const shortDate = iso => {
    const [, m, d] = iso.split('-');
    return `${Number(d)} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]}`;
  };

  /* ── sparkline ────────────────────────────────────────────────────────
     Rides inside a stat tile. No axes, no labels — it is there to say
     "rising", "flat" or "spiky", and the number above it says the rest. */
  function sparkline(values, { w = 104, h = 30, color = SERIES.views.color } = {}) {
    const vals = (values || []).map(v => Number(v) || 0);
    if (vals.length < 2) return '';
    const max = Math.max(...vals, 1);
    const x = i => (i / (vals.length - 1)) * (w - 2) + 1;
    const y = v => h - 3 - (v / max) * (h - 6);

    const line = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const area = `${line}L${x(vals.length - 1).toFixed(1)},${h}L${x(0).toFixed(1)},${h}Z`;
    const lastX = x(vals.length - 1).toFixed(1);
    const lastY = y(vals[vals.length - 1]).toFixed(1);

    return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">` +
      `<path d="${area}" fill="${color}" fill-opacity=".10"/>` +
      `<path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<circle cx="${lastX}" cy="${lastY}" r="2.5" fill="${color}" stroke="${SURFACE}" stroke-width="2"/>` +
      `</svg>`;
  }

  /* ── trend chart ──────────────────────────────────────────────────────
     Area for views, line over it for visitors, one shared axis, a crosshair
     that follows the pointer and a tooltip naming the day. */
  function trend(host, rows, { keys = ['views', 'visitors'], height = 240 } = {}) {
    if (!host) return;
    const data = rows || [];

    /* Redraw when the column changes width. The chart is built at the exact
       pixel size it will occupy — see the note on W below — so it has to be
       rebuilt rather than rescaled. */
    if (host._ro) host._ro.disconnect();
    host._ro = new ResizeObserver(() => {
      const w = Math.round(host.clientWidth);
      if (w && Math.abs(w - (host._w || 0)) > 8) trend(host, rows, { keys, height });
    });
    host._ro.observe(host);
    const total = data.reduce((a, r) => a + keys.reduce((s, k) => s + (r[k] || 0), 0), 0);

    if (!data.length || total === 0) {
      host.innerHTML = `<p class="chart__empty">No visits recorded in this period yet.<br>` +
        `<span>Counting starts when a guest opens the menu.</span></p>`;
      return;
    }

    /* The plot is built at the width it will actually be drawn at, and the
       viewBox matches it one-to-one.
     *
       It used to be a fixed 720-wide viewBox stretched to fit with
       preserveAspectRatio="none". That scales *everything* horizontally,
       including the glyphs: on a wide column the axis numbers came out
       visibly widened and heavy, like condensed type run through a mangle.
       Geometry can be stretched; letterforms cannot. */
    const W = Math.max(320, Math.round(host.clientWidth) || 720);
    const H = height;
    host._w = W;
    const pad = { t: 14, r: 18, b: 28, l: 46 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;

    const max = Math.max(...data.flatMap(r => keys.map(k => r[k] || 0)), 1);
    const { top, ticks } = niceScale(max);

    const x = i => pad.l + (data.length === 1 ? iw / 2 : (i / (data.length - 1)) * iw);
    const y = v => pad.t + ih - (v / top) * ih;

    const pathFor = key => data.map((r, i) =>
      `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(r[key] || 0).toFixed(1)}`).join('');

    let svg = `<svg class="chart__svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" ` +
      `aria-label="Daily ${keys.map(k => SERIES[k].label).join(' and ')}">`;

    // gridlines — hairline, solid, one step off the surface, never in front
    svg += ticks.map(t =>
      `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" ` +
      `stroke="${GRID}" stroke-width="1"/>`).join('');
    svg += ticks.map(t =>
      `<text class="chart__tick chart__tick--y" x="${pad.l - 10}" y="${(y(t) + 4).toFixed(1)}" ` +
      `text-anchor="end">${fmt(t)}</text>`).join('');

    // the first series as a wash under its own line
    svg += `<path d="${pathFor(keys[0])}L${x(data.length - 1).toFixed(1)},${pad.t + ih}` +
           `L${x(0).toFixed(1)},${pad.t + ih}Z" fill="${SERIES[keys[0]].color}" fill-opacity=".10"/>`;

    keys.forEach(k => {
      svg += `<path d="${pathFor(k)}" fill="none" stroke="${SERIES[k].color}" stroke-width="2" ` +
             `stroke-linecap="round" stroke-linejoin="round"/>`;
    });

    // only the last point is marked and labelled; a number on every point is
    // noise, and the tooltip carries the rest
    keys.forEach(k => {
      const last = data[data.length - 1][k] || 0;
      svg += `<circle cx="${x(data.length - 1).toFixed(1)}" cy="${y(last).toFixed(1)}" r="4" ` +
             `fill="${SERIES[k].color}" stroke="${SURFACE}" stroke-width="2"/>`;
    });

    // date ticks at the ends and the middle — enough to orient, never a wall
    const marks = data.length > 2 ? [0, Math.floor((data.length - 1) / 2), data.length - 1] : [0, data.length - 1];
    svg += [...new Set(marks)].map(i =>
      `<text class="chart__tick" x="${x(i).toFixed(1)}" y="${H - 7}" ` +
      `text-anchor="${i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'}">` +
      `${esc(shortDate(data[i].date))}</text>`).join('');

    svg += `<line class="chart__cross" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" ` +
           `stroke="rgba(233,228,219,.28)" stroke-width="1" style="display:none"/>`;
    keys.forEach(k =>
      svg += `<circle class="chart__dot" data-key="${k}" r="4.5" fill="${SERIES[k].color}" ` +
             `stroke="${SURFACE}" stroke-width="2" style="display:none"/>`);
    svg += `</svg>`;

    const legend = keys.length > 1
      ? `<div class="chart__legend">` + keys.map(k =>
          `<span class="chart__key"><i style="background:${SERIES[k].color}"></i>${esc(SERIES[k].label)}</span>`
        ).join('') + `</div>`
      : '';

    host.innerHTML = legend +
      `<div class="chart__plot">${svg}<div class="chart__tip" hidden></div></div>`;

    wireHover(host, data, keys, { W, H, x, y, pad, ih });
  }

  /* An HTML chart is interactive by nature; a static one throws away the only
     place the per-day numbers can live without cluttering the plot. */
  function wireHover(host, data, keys, geo) {
    const plot = host.querySelector('.chart__plot');
    const svg = host.querySelector('.chart__svg');
    const tip = host.querySelector('.chart__tip');
    const cross = svg.querySelector('.chart__cross');
    const dots = [...svg.querySelectorAll('.chart__dot')];

    const hide = () => {
      tip.hidden = true;
      cross.style.display = 'none';
      dots.forEach(d => { d.style.display = 'none'; });
    };

    const move = ev => {
      const box = plot.getBoundingClientRect();
      const px = ((ev.clientX - box.left) / box.width) * geo.W;
      let idx = 0, best = Infinity;
      data.forEach((_, i) => {
        const d = Math.abs(geo.x(i) - px);
        if (d < best) { best = d; idx = i; }
      });

      const row = data[idx];
      const gx = geo.x(idx);
      cross.setAttribute('x1', gx); cross.setAttribute('x2', gx);
      cross.style.display = '';
      dots.forEach(d => {
        const v = row[d.dataset.key] || 0;
        d.setAttribute('cx', gx);
        d.setAttribute('cy', geo.y(v));
        d.style.display = '';
      });

      tip.innerHTML =
        `<b>${esc(shortDate(row.date))}</b>` +
        keys.map(k =>
          `<span><i style="background:${SERIES[k].color}"></i>${esc(SERIES[k].label)}` +
          `<em>${fmt(row[k] || 0)}</em></span>`).join('');
      tip.hidden = false;

      // keep the tooltip inside the plot rather than letting it hang off an edge
      const rel = (gx / geo.W) * box.width;
      const tw = tip.offsetWidth;
      tip.style.left = Math.max(4, Math.min(box.width - tw - 4, rel - tw / 2)) + 'px';
    };

    plot.addEventListener('pointermove', move);
    plot.addEventListener('pointerleave', hide);
    plot.addEventListener('pointerdown', move);
  }

  return { sparkline, trend, SERIES, fmt };
})();
