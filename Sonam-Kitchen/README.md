# Sonam's Kitchen — Digital 3D Menu

An interactive 3D booklet of the Sonam's Kitchen food menu, built on the same
engine as the Scorpio Club and Jugnu cards. Pages turn under the cursor (or
finger) with a real page-curl — the artwork is the original print design, not a
re-typeset copy.

Built from `Sonams-Kitchen-Food-Menu.pdf` (12 pages, A4 portrait).

---

## Run it

All three menus are served together from the parent folder:

```bash
cd ..
node serve.js            # http://localhost/sonamskitchenfoodmenu
```

| URL                                     | Opens                  |
| --------------------------------------- | ---------------------- |
| `http://localhost/scorpioclubmenu`      | The Scorpio Club       |
| `http://localhost/jugnumenu`            | Jugnu Indian Cuisine   |
| `http://localhost/sonamskitchenfoodmenu`| this menu              |

Deep links work too — `…/sonamskitchenfoodmenu/#p=9` opens on the curries.

## What it does

**Reading**
- Realistic page-curl with soft shadows; drag a corner, click a page, or swipe
- Two-page spread on desktop, single page on phones (switches automatically)
- Spreads follow the print: cover alone, then `[2,3] [4,5] … [10,11]`, back
  page alone
- Deliberately minimal chrome: one arrow either side of the book

**Finding a dish**
- Search across all **189 dishes** — name, section, price and the printed
  blurb where a dish is photographed
- Tapping a result flips the book to that page
- Contents drawer listing all 16 sections plus the cover, story, contact and
  catering pages

> There is **no veg / non-veg filter**. The whole kitchen is pure vegetarian,
> so the control could only ever return everything; the search panel says so
> instead.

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
  css/style.css            design system — forest green / cream / brass
  css/fonts.css            generated @font-face block
  fonts/                   Playfair Display + Poppins, latin subset
  js/app.js                flipbook, search, contents, zoom, audio
  js/page-flip.browser.js  StPageFlip 2.0.7 (MIT), vendored
  img/                     logo, favicon (both cut from the cover artwork)
  pages/                   p01–p12 .webp + .jpg fallback
  pages/thumbs/            contents-drawer thumbnails

data/menu.json             searchable dish index
build/build.py             regenerates everything above from the PDF
```

Page artwork is rendered at 150 DPI (1241 × 1754) — the same pixel size the
other two booklets use, which keeps one stylesheet valid for all of them.

---

## Updating the menu

```bash
pip install pymupdf pillow
python build/build.py                       # uses "Sonams-Kitchen-Food-Menu.pdf"
python build/build.py path/to/other.pdf     # or point it somewhere else
```

**If the page count changes**, update one line in `assets/js/app.js`:

```js
const TOTAL = 12;
```

### How the index is read off the artwork

Nothing is hand-typed, so the digital menu cannot drift out of sync with print:

- **Dish names** are the `Cormorant-Medium` runs, **prices** the
  `Cinzel-Regular` runs matching `<number> OMR`, **section titles** the
  `Cormorant-Bold` runs at 30pt and up (stacked lines are joined, so
  `BEVERAGES` + `& TEA` becomes one title).
- The page is **two columns**, and each column carries its own headings — one
  page can hold three sections — so names, prices and headings are all bucketed
  by column before anything is paired.
- **Multi-line dish names** are the awkward part. The price column is a
  separate text frame with its own leading, so a price can sit beside the first
  line of a two-line dish on one page and beside the second line on another:
  `PANEER CHUTNEY / SANDWICH` and `VANILLA MILK SHAKE / WITH ICE CREAM` are
  geometrically identical yet break the opposite way. Position therefore cannot
  decide where one dish ends. Instead the lines are **scored on wording** — a
  line opening with `WITH`/`AND`/`(`, or following a line left hanging on a
  comma, or a bare one-word tail like `SANDWICH` — and only the best
  *(lines − prices)* joins are made, so the dish count always matches the price
  count and each dish takes its price in order.
- **Photo captions** (`Cormorant-SemiBold` 25pt) and their blurbs are matched
  back to the dish of the same name, which is where the nine descriptions in
  the index come from.

---

## Notes

- `data/menu.json` drives **search and contents only**. The booklet renders
  from the page images, so a stale or missing index never breaks it.
- The page-turn sound is generated with the Web Audio API — no audio asset.
- Fonts are self-hosted; the page makes **no third-party requests** at all.

Third-party: [StPageFlip](https://github.com/Nodlik/StPageFlip) (MIT).
Fonts: Playfair Display and Poppins (SIL Open Font License).
