# Jugnu Indian Cuisine — Digital 3D Menu

An interactive 3D booklet of the Jugnu food menu, built on the same engine as
the Scorpio Club card next door. Pages turn under the cursor (or finger) with a
real page-curl — the artwork is the original print design, not a re-typeset
copy.

Built from `Jugnu Menu.pdf` (30 pages, A4 portrait).

---

## Run it

Both menus are served together from the parent folder:

```bash
cd ..
node serve.js            # http://localhost/Jugnu-menu
```

| URL                            | Opens                 |
| ------------------------------ | --------------------- |
| `http://localhost/`            | the picker            |
| `http://localhost/scorpio-club`| The Scorpio Club      |
| `http://localhost/Jugnu-menu`  | this menu             |

Deep links work too — `…/Jugnu-menu/#p=11` opens on the vegetarian curries.

## What it does

**Reading**
- Realistic page-curl with soft shadows; drag a corner, click a page, or swipe
- Two-page spread on desktop, single page on phones (switches automatically)
- Spreads follow the print: cover alone, then `[2,3] [4,5] … [28,29]`, back
  cover alone — so every dark section divider faces its own dish list
- Deliberately minimal chrome: one arrow either side of the book

**Finding a dish**
- Search across all **111 dishes** — name, section, price *and the printed
  blurb*, so "coconut" or "cashew" find the curries that mention them
- Filter by veg / non-veg / gluten-free / nut-free / dairy-free
- Tapping a result flips the book to that page
- Contents drawer with the section list and thumbnails of all 30 pages

**Everything else**
- Zoom lightbox, synthesised page-turn sound, installable to a home screen
- Keyboard: `←` `→` turn, `Home` `End` jump, `/` search, `Z` zoom, `F`
  fullscreen, `M` mute, `Esc` close

---

## Layout

```
index.html                 the app shell
manifest.webmanifest       add-to-home-screen metadata

assets/
  css/style.css            design system — midnight black / firefly gold / cream
  css/fonts.css            generated @font-face block
  fonts/                   Playfair Display + Poppins, latin subset
  js/app.js                flipbook, search, contents, zoom, audio
  js/page-flip.browser.js  StPageFlip 2.0.7 (MIT), vendored
  img/                     logo, favicon (both cut from the cover artwork)
  pages/                   p01–p30 .webp + .jpg fallback
  pages/thumbs/            contents-drawer thumbnails

data/menu.json             searchable dish index
build/build.py             regenerates everything above from the PDF
```

Page artwork is rendered at DPI 48 — the source pages are 1860×2631pt, so that
lands on 1241×1754, the same pixel size the Scorpio booklet uses, which keeps
one stylesheet valid for both.

---

## Updating the menu

```bash
pip install pymupdf pillow
python build/build.py                       # uses "Jugnu Menu.pdf"
python build/build.py path/to/other.pdf     # or point it somewhere else
```

It re-renders every page, re-cuts the logo and favicon off the cover, and
rebuilds `data/menu.json`. It prints a warning if any dish ends up without a
price.

**If the page count changes**, update one line in `assets/js/app.js`:

```js
const TOTAL = 30;
```

### How the index is read off the artwork

Nothing is hand-typed, so the digital menu cannot drift out of sync with print:

- **Dish names** are the `TimesNRMTPro-Bold` runs, **prices** the
  `TimesNewRomanPSMT` runs containing `$`, **blurbs** the `Poppins-Medium`
  lines between one name and the next.
- **Section titles** are letter-spaced in the artwork (`C U R R I E S`) and the
  PDF separates letters and words with the same single space, so the words are
  recovered from the *glyph gaps* — within a word the gap is the tracking
  value, between words roughly double.
- **Dietary marks** are little raster icons beside each name. Every page embeds
  its own copy, so the xrefs differ page to page and cannot be compared. The
  five icons on the legend page are fingerprinted instead (decoded, flattened
  onto white, resized to 16×16) and every icon in the book is matched against
  those — an exact match in practice, with the next-best candidate far behind.

---

## Notes

- `data/menu.json` drives **search and contents only**. The booklet renders
  from the page images, so a stale or missing index never breaks it.
- The page-turn sound is generated with the Web Audio API — no audio asset.
- Fonts are self-hosted; the page makes **no third-party requests** at all.
- **The source PDF is not in the repository** — at 184 MB it is past GitHub's
  100 MB per-file limit. The rendered pages and `data/menu.json` are what the
  app needs at runtime; the PDF is only needed to re-render.

Third-party: [StPageFlip](https://github.com/Nodlik/StPageFlip) (MIT).
Fonts: Playfair Display and Poppins (SIL Open Font License).
