# The Scorpio Club — Digital 3D Menu

An interactive 3D booklet of the *Dyne @ Six* food & beverage menu. Pages turn
under the cursor (or finger) with a real page-curl, exactly as the printed
menu reads — the artwork is the original print design, not a re-typeset copy.

Built from `Menu design - FINAL.pdf` (24 pages, A4 portrait).

---

## Run it

No build step and no dependencies are needed to view it — it is plain HTML,
CSS and JS.

```bash
node serve.js            # http://localhost:8080
node serve.js 3000       # or pick a port
```

Any static server works just as well:

```bash
python -m http.server 8080
npx serve .
```

> Opening `index.html` straight off disk works too, but browsers block
> `fetch()` on `file://`, so **search** will be empty. Serve over `http://`
> for the full experience.

## Embedding it in a page

The booklet paints **no background of its own** — `html` and `body` are
transparent, there is no drop shadow and no gutter shading. The only thing on
screen is the artwork, the logo and the two arrows.

A top-level browser tab always paints its own white canvas behind a transparent
page, so to actually see through to something, embed it:

```html
<iframe src="https://your-menu-url/" title="The Scorpio Club menu"
        style="width:100%; height:100vh; border:0; background:transparent"
        allowtransparency="true" allow="fullscreen"></iframe>
```

Whatever the parent page has behind that iframe — a colour, a photo, a video —
shows through around the book.

## Put it online

Upload the whole folder to any static host — Netlify, Vercel, Cloudflare
Pages, GitHub Pages, Hostinger, or a plain `public_html` directory. There is
no server-side code and **no deploy-time build step**: the rendered pages and
`data/menu.json` are committed, so the site is already built.

> That is why the PDF-rendering script is called `build:pages`, not `build`.
> Vercel and Netlify automatically run a script named `build` if they find one,
> and this one cannot work on a build server — it needs `pymupdf` and the 136 MB
> source PDF, which is git-ignored and never uploaded. `vercel.json` pins the
> build command to empty and serves the repo root, and `.vercelignore` keeps the
> PDF and the local-only tooling out of CLI deploys.

You can leave `Menu design - FINAL.pdf`, `build/`, `serve.js` and
`package.json` out of the upload; only these are needed at runtime:

```
index.html
manifest.webmanifest
assets/
data/
```

That is roughly **10 MB**, and a visitor only downloads the pages they
actually open.

### QR code for the table tents

Point the QR at the deployed URL. Deep links work too:

| Link             | Opens on              |
| ---------------- | --------------------- |
| `…/`             | the cover             |
| `…/#p=9`         | Appetizers            |
| `…/#p=15`        | Main Course           |
| `…/#p=21`        | Breakfast             |

---

## What it does

**Reading**
- Realistic page-curl with soft shadows; drag a corner with the cursor, click a
  page, or swipe. Hovering a corner peels it so you can see where to grab.
- Two-page spread on desktop, single page on phones (switches automatically)
- Spreads follow the print: cover alone, then `[2,3] [4,5] … [22,23]`, back
  cover alone — so every section divider faces its own menu page
- `snugBlock()` sizes the flip container to exactly the width of the open
  spread. The engine draws a stiff leaf at `left: 0` and rotates it about its
  own inner edge, ignoring the spread's offset inside the container — so
  whenever the book was height-limited (the usual case on a laptop) the cover
  and back cover swung about a hinge sitting well left of the spine and tore a
  gap down the middle of the book. With the container snug, that offset is
  zero, the hinge *is* the spine, and both covers turn flush like every other
  page. Measured: offset 0px and 0px between adjacent leaves at every size.
- Deliberately minimal chrome: logo top-left, one arrow either side of the book

**Finding a dish**
- Search across all **163 dishes** — name, price, section and page
- Filter by veg / non-veg / chef's special
- Tapping a result flips the book to that page
- Contents drawer with a section list and thumbnails of all 24 pages

**Everything else**
- Zoom lightbox — scroll wheel, double-click, pinch, drag to pan
- Synthesised page-turn sound (no audio file to download)
- Keyboard: `←` `→` turn, `Home` `End` jump, `/` search, `Z` zoom, `F`
  fullscreen, `M` mute, `Esc` close
- Installable to a phone home screen, deep-linkable pages
- Respects `prefers-reduced-motion`

> There is no bottom toolbar: zoom, sound and fullscreen live on the keyboard
> shortcuts above, and page jumping lives in the contents drawer.

---

## Layout

```
index.html                 the app shell
manifest.webmanifest       add-to-home-screen metadata
serve.js                   zero-dependency local preview server

assets/
  css/style.css            design system — cream / forest green / brass
  css/fonts.css            generated @font-face block
  fonts/                   Playfair Display + Poppins, latin subset (226 KB)
  js/app.js                flipbook, search, contents, zoom, audio
  js/page-flip.browser.js  StPageFlip 2.0.7 (MIT), vendored
  img/                     logo, favicon
  pages/                   p01–p24 .webp + .jpg fallback
  pages/thumbs/            contents-drawer thumbnails

data/menu.json             searchable dish index
build/build.py             regenerates everything above from the PDF
```

Page artwork is rendered at 150 DPI (1241 × 1754) as WebP, with a progressive
JPEG fallback for older browsers — `app.js` picks the format at runtime.

---

## Updating the menu

When the printed menu changes, drop the new PDF in and re-run the build:

```bash
pip install pymupdf pillow
npm run build:pages                         # uses "Menu design - FINAL.pdf"
python build/build.py path/to/other.pdf     # or point it somewhere else
```

This runs on your machine, never on the host — commit the regenerated
`assets/pages/` and `data/menu.json` and deploy those.

> **The source PDF is not in the repository.** At 136 MB it is past GitHub's
> 100 MB per-file limit, so `.gitignore` keeps it out. Nothing above is needed
> to *run* the menu — the rendered pages and `data/menu.json` are committed, so
> a fresh clone serves straight away. You only need the PDF to re-render, and
> then it goes at the project root under that exact name.

It re-renders every page, re-cuts the logo, and rebuilds `data/menu.json` by
pairing each dish with its price and reading the veg / non-veg / chef's-special
marker colours straight off the artwork. It prints a warning if any dish ends
up without a price.

**If the page count changes**, update one line in `assets/js/app.js`:

```js
const TOTAL = 24;
const HARD  = [1, 2, 23, 24];   // leaves rendered as stiff card
```

Prices and dish names live in the PDF — they are never hand-typed here, so the
digital menu cannot drift out of sync with print.

---

## Notes

- `data/menu.json` drives **search and contents only**. The booklet itself
  renders from the page images, so a stale or missing index never breaks it.
- The page-turn sound is generated with the Web Audio API (a filtered noise
  sweep), so there is no audio asset and no extra request.
- Fonts are self-hosted; the page makes **no third-party requests** at all.

Third-party: [StPageFlip](https://github.com/Nodlik/StPageFlip) (MIT).
Fonts: Playfair Display and Poppins (SIL Open Font License).
