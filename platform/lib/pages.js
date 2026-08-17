/* Server-rendered public pages that are not the flipbook itself.
 *
 * QR codes and table ordering are the next two features. Until they land, the
 * address answers with an honest placeholder rather than a 404 — a guest who
 * scans an early sticker should see the restaurant's name and a sentence, not
 * a browser error.
 */
const escapeHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const FEATURES = {
  qr: {
    title: 'QR Code',
    line: 'Printable table codes are on the way.',
    body: 'Soon you will be able to print a code for every table here, and have it open this menu the moment a guest scans it.',
    icon: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3h-3zM20 14v3M14 20h6"/>',
  },
  order: {
    title: 'Ordering',
    line: 'Ordering from the table is on the way.',
    body: 'Soon a guest will be able to tap a dish in this menu, send the order straight to your kitchen, and pay without waiting to catch anyone’s eye.',
    icon: '<path d="M4 6h16l-1.4 10.3A2 2 0 0 1 16.6 18H7.4a2 2 0 0 1-2-1.7L4 6z"/><path d="M9 10v4M15 10v4M4 6l-.7-2.2A1 1 0 0 0 2.35 3H2"/>',
  },
};

function comingSoon(project, key) {
  const f = FEATURES[key];
  if (!f) return null;

  /* Re-validated here even though it is validated on save: this value is
     interpolated straight into a stylesheet, where HTML escaping would not
     help, so it has to be provably a colour and nothing else. */
  const accent = /^#[0-9a-f]{6}$/i.test(project.theme?.accent || '') ? project.theme.accent : '#a9762f';
  const name = escapeHtml(project.name);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escapeHtml(f.title)} &middot; ${name}</title>
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0f1a15">
<style>
  :root { --accent: ${accent}; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: grid; place-items: center; padding: 28px;
    background: radial-gradient(120% 90% at 50% 0%, #16261e 0%, #0b1511 62%);
    color: #ece7dd;
    font: 400 16px/1.6 system-ui, -apple-system, 'Segoe UI', sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    width: min(520px, 100%); text-align: center;
    padding: 44px 30px 36px;
    border: 1px solid rgba(233,228,219,.12);
    border-radius: 20px;
    background: rgba(233,228,219,.045);
  }
  .badge {
    width: 62px; height: 62px; margin: 0 auto 22px;
    display: grid; place-items: center;
    border-radius: 17px;
    border: 1px solid color-mix(in srgb, var(--accent) 42%, transparent);
    background: color-mix(in srgb, var(--accent) 13%, transparent);
    color: var(--accent);
  }
  .badge svg { width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .eyebrow { margin: 0 0 6px; font-size: 12px; letter-spacing: .16em; text-transform: uppercase; color: var(--accent); }
  h1 { margin: 0 0 12px; font-size: clamp(24px, 5vw, 31px); line-height: 1.2; font-weight: 600; }
  .lead { margin: 0 0 8px; color: #cfd6cd; }
  p.body { margin: 0 auto; max-width: 40ch; color: #9aa79d; font-size: 14.5px; }
  .rule { height: 1px; margin: 26px 0 22px; background: linear-gradient(90deg, transparent, rgba(233,228,219,.18), transparent); }
  a.back {
    display: inline-flex; align-items: center; gap: 9px;
    padding: 11px 20px; border-radius: 999px;
    border: 1px solid color-mix(in srgb, var(--accent) 50%, transparent);
    color: var(--accent); text-decoration: none; font-size: 14.5px; font-weight: 500;
    transition: background .2s ease;
  }
  a.back:hover { background: color-mix(in srgb, var(--accent) 12%, transparent); }
  a.back svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
</style>
</head>
<body>
  <main class="card">
    <div class="badge"><svg viewBox="0 0 24 24" aria-hidden="true">${f.icon}</svg></div>
    <p class="eyebrow">Coming soon</p>
    <h1>${escapeHtml(f.title)} for ${name}</h1>
    <p class="lead">${escapeHtml(f.line)}</p>
    <p class="body">${escapeHtml(f.body)}</p>
    <div class="rule"></div>
    <a class="back" href="/${escapeHtml(project.slug)}/">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>
      View the menu
    </a>
  </main>
</body>
</html>`;
}

module.exports = { comingSoon, escapeHtml, FEATURES };
