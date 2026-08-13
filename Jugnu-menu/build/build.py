"""
Regenerate the Jugnu digital menu assets from the source PDF.

    pip install pymupdf pillow
    python build/build.py

Reads  : Jugnu Menu.pdf            (project root, or pass a path as argv[1])
Writes : assets/pages/*.webp|jpg   page artwork + JPEG fallbacks
         assets/pages/thumbs/*     contents-drawer thumbnails
         assets/img/logo.png       keyed-out wordmark
         assets/img/favicon.png    firefly roundel
         data/menu.json            searchable dish index

The Jugnu artwork is 1860x2631pt, so DPI 48 lands on 1240x1754 - the same
pixel size the Scorpio booklet uses, which keeps one stylesheet valid for both.

Dietary marks are little raster icons dropped beside each dish name. Every page
embeds its own copy of them, so the xrefs differ page to page and cannot be
compared directly. Instead the five icons on the legend page are fingerprinted
(decoded, flattened onto white, resized to 16x16) and every icon in the book is
matched against those - an exact 0.0 distance in practice, with the next-best
candidate 30+ away.
"""
import io
import json
import os
import re
import sys

import fitz
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "Jugnu Menu.pdf")

PAGES = os.path.join(ROOT, "assets", "pages")
THUMBS = os.path.join(PAGES, "thumbs")
IMG = os.path.join(ROOT, "assets", "img")
DATA = os.path.join(ROOT, "data")

DPI = 48             # 1860x2631pt -> 1240x1754
THUMB_W = 220

LEGEND_PAGE = 3      # 0-based; "FIRST LIGHT / ENTREES" carries the full legend
FP = 16              # icon fingerprint grid
ICON_MAX = 90        # pt; anything larger is food photography, not a marker
MARKS = ("veg", "nonveg", "gf", "nf", "df")
LABEL_KEY = {"Vegetarian": "veg", "Non - Vegetarian": "nonveg",
             "Non-Vegetarian": "nonveg", "Gluten-Free": "gf",
             "Nut-Free": "nf", "Dairy-Free": "df"}

NAME_MIN, NAME_MAX = 25, 60     # pt; dish names sit at 31-45
HEAD_MIN = 60                   # pt; TYSerif-D section titles


# ───────────────────────── span helpers ─────────────────────────

def glyph_text(chars):
    """Rebuild a span's text from glyph boxes.

    The section titles are letter-spaced in the artwork - 'C U R R I E S' -
    and the PDF text stream separates letters and words with the same single
    space, so word boundaries are unrecoverable from the string alone. The
    glyph gaps still carry them: within a word the gap is the tracking value,
    between words it is roughly double. Split at the midpoint of those two
    clusters, and leave normally-set text untouched.
    """
    gaps = [b["bbox"][0] - a["bbox"][2] for a, b in zip(chars, chars[1:])]
    text = chars[0]["c"]
    if not gaps:
        return text
    ordered = sorted(gaps)
    med = ordered[len(ordered) // 2]
    top = ordered[-1]
    thr = (med + top) / 2 if top > med * 1.45 else float("inf")
    for g, c in zip(gaps, chars[1:]):
        text += (" " if g > thr else "") + c["c"]
    return re.sub(r"\s+", " ", text).strip()


def span_text(raw, chars):
    """Only letter-spaced runs need rebuilding; ordinary text is left alone.

    Kerning inside a normally-set word is uneven enough that gap-splitting it
    would invent word breaks ('Vegetari an'), so it is applied only where the
    text stream itself shows the tell-tale run of single characters.
    """
    parts = raw.split()
    spaced = len(parts) >= 3 and sum(1 for p in parts if len(p) == 1) >= len(parts) * 0.6
    if not spaced:
        return re.sub(r"\s+", " ", raw).strip()
    return glyph_text(chars)


def spans_of(page):
    out = []
    for b in page.get_text("rawdict")["blocks"]:
        if b["type"] != 0:
            continue
        for l in b["lines"]:
            for s in l["spans"]:
                raw = "".join(c["c"] for c in s.get("chars", []))
                chars = [c for c in s.get("chars", []) if c["c"].strip()]
                if not chars:
                    continue
                out.append({"t": span_text(raw, chars), "bbox": s["bbox"],
                            "size": s["size"], "font": s["font"]})
    return out


def is_price(s):
    if "$" not in s["t"]:
        return False
    # the banquet tiers print their rate in Poppins ('$50.00 Per Person'),
    # while a Poppins footnote like 'Goat and Seafood Curry $3 extra' is prose
    if "Poppins" in s["font"]:
        return s["t"].lstrip().startswith("$")
    return True


def is_head(s):
    # section titles are set in caps; a TYSerif run with lowercase in it is
    # body copy that happens to be large (the banquet note on p28)
    return ("TYSerif" in s["font"] and s["size"] >= HEAD_MIN
            and not any(c.islower() for c in s["t"]))


def is_name(s):
    return (not is_price(s) and "TYSerif" not in s["font"]
            and "Poppins" not in s["font"] and NAME_MIN <= s["size"] < NAME_MAX)


def is_desc(s):
    return "Poppins" in s["font"] and s["size"] < NAME_MIN


def parts_of(title):
    return {p.strip() for p in title.split("·") if p.strip()}


def pick_title(own, divider):
    """A menu page's own heading, unless the divider facing it says more.

    p11 is headed just 'CURRIES'; the divider opposite reads 'ROYAL
    VEGETARIAN · CURRIES', which is what distinguishes it from the chicken
    curries on p15. But p17 is headed 'SEAFOOD (I)' under a divider that
    lumps it in with goat and lamb, so there the page's own heading wins.
    """
    if not own:
        return divider or "MENU"
    if divider and parts_of(own) <= parts_of(divider):
        return divider
    return own


# ───────────────────────── dietary icons ─────────────────────────

def fingerprint(doc, xref):
    raw = doc.extract_image(xref)["image"]
    im = Image.open(io.BytesIO(raw)).convert("RGBA")
    flat = Image.alpha_composite(Image.new("RGBA", im.size, (255, 255, 255, 255)), im)
    return list(flat.convert("RGB").resize((FP, FP), Image.LANCZOS).getdata())


def icon_dist(a, b):
    return sum(abs(p[0] - q[0]) + abs(p[1] - q[1]) + abs(p[2] - q[2])
               for p, q in zip(a, b)) / (FP * FP * 3)


def legend_map(doc):
    """Pair each legend icon with the label printed to its right."""
    page = doc[LEGEND_PAGE]
    labels = [(s["bbox"], s["t"]) for s in spans_of(page) if s["size"] < 40]
    out = {}
    for im in page.get_image_info(xrefs=True):
        x0, y0, x1, y1 = im["bbox"]
        if x1 - x0 > ICON_MAX or y1 - y0 > ICON_MAX:
            continue
        best, gap = None, 1e9
        for (lx0, ly0, lx1, ly1), t in labels:
            if lx0 < x1 - 6 or not (ly0 < y1 and ly1 > y0):
                continue
            if lx0 - x1 < gap:
                gap, best = lx0 - x1, t
        key = LABEL_KEY.get(best)
        if key and key not in out:
            out[key] = fingerprint(doc, im["xref"])
    missing = [m for m in MARKS if m not in out]
    if missing:
        print("  WARNING - legend icons not found for:", ", ".join(missing))
    return out


def page_icons(doc, page, legend, cache):
    """Every marker icon on the page as (y_centre, key)."""
    out = []
    for im in page.get_image_info(xrefs=True):
        x0, y0, x1, y1 = im["bbox"]
        w, h = x1 - x0, y1 - y0
        if not (8 < w <= ICON_MAX and 8 < h <= ICON_MAX):
            continue
        xr = im["xref"]
        if xr not in cache:
            try:
                fp = fingerprint(doc, xr)
                d, key = min((icon_dist(fp, v), k) for k, v in legend.items())
                cache[xr] = key if d < 12 else None
            except Exception:
                cache[xr] = None
        if cache[xr]:
            out.append(((y0 + y1) / 2, x0, cache[xr]))
    return out


# ───────────────────────── artwork ─────────────────────────

def render(doc):
    for d in (PAGES, THUMBS, IMG):
        os.makedirs(d, exist_ok=True)

    for i in range(doc.page_count):
        pix = doc[i].get_pixmap(dpi=DPI, alpha=False)
        img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
        n = i + 1

        img.save(os.path.join(PAGES, f"p{n:02d}.webp"), "WEBP", quality=82, method=5)
        img.save(os.path.join(PAGES, f"p{n:02d}.jpg"), "JPEG",
                 quality=80, optimize=True, progressive=True)

        th = img.copy()
        th.thumbnail((THUMB_W, THUMB_W * 2), Image.LANCZOS)
        th.save(os.path.join(THUMBS, f"t{n:02d}.webp"), "WEBP", quality=72, method=5)
        print(f"  page {n:02d}/{doc.page_count}")


def brand(doc):
    """Lift the gold wordmark off the near-black cover."""
    pix = doc[0].get_pixmap(dpi=150, alpha=False)
    full = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    w, h = full.size
    logo = full.crop((int(w * .35), int(h * .12), int(w * .66), int(h * .33))).convert("RGBA")

    # the cover is black behind the mark, so luminance doubles as a matte
    px = logo.load()
    lw, lh = logo.size
    for y in range(lh):
        for x in range(lw):
            r, g, b, _ = px[x, y]
            lum = .299 * r + .587 * g + .114 * b
            a = (lum - 40) / 55
            a = 0 if a < 0 else (1 if a > 1 else a)
            px[x, y] = (r, g, b, int(a * 255))

    box = logo.getchannel("A").getbbox()
    if box:
        logo = logo.crop(box)
    logo.thumbnail((520, 520), Image.LANCZOS)
    logo.save(os.path.join(IMG, "logo.png"), "PNG", optimize=True)

    # the roundel above the wordmark makes the favicon
    mark = logo.crop((0, 0, logo.size[0], int(logo.size[1] * .58)))
    mb = mark.getchannel("A").getbbox()
    if mb:
        mark = mark.crop(mb)
    sq = Image.new("RGBA", (max(mark.size),) * 2, (0, 0, 0, 0))
    sq.paste(mark, ((sq.size[0] - mark.size[0]) // 2, (sq.size[1] - mark.size[1]) // 2))
    sq.resize((180, 180), Image.LANCZOS).save(
        os.path.join(IMG, "favicon.png"), "PNG", optimize=True)


# ───────────────────────── index ─────────────────────────

def index(doc):
    legend = legend_map(doc)
    cache = {}
    sections, pages_meta = [], []
    last_divider = None

    for pno in range(doc.page_count):
        page = doc[pno]
        spans = spans_of(page)

        if not spans:
            pages_meta.append({"page": pno + 1, "kind": "art", "title": ""})
            continue

        heads = [s for s in spans if is_head(s)]
        prices = [s for s in spans if is_price(s)]
        names = [s for s in spans if is_name(s)]

        head_title = " · ".join(dict.fromkeys(
            h["t"] for h in sorted(heads, key=lambda s: s["bbox"][1])))

        # a page with no priced dishes is a divider or a story page
        if not (names and prices):
            kind = "divider" if heads else "info"
            if kind == "divider" and head_title:
                last_divider = head_title
            pages_meta.append({"page": pno + 1, "kind": kind, "title": head_title})
            continue

        icons = page_icons(doc, page, legend, cache)
        descs = [s for s in spans if is_desc(s)]
        names.sort(key=lambda s: s["bbox"][1])

        # Pass one takes the price set level with the name. The banquet tiers
        # on p29 print their rate a line below it instead, so a second, looser
        # pass sweeps up whatever the first left bare - only ever claiming a
        # price no other dish has already taken.
        used, matched = set(), {}
        for tol in (26, 70):
            for idx, n in enumerate(names):
                if idx in matched:
                    continue
                nx0, ny0, nx1, ny1 = n["bbox"]
                nmid = (ny0 + ny1) / 2
                best, bd = None, tol
                for i, p in enumerate(prices):
                    if i in used:
                        continue
                    px0, py0, px1, py1 = p["bbox"]
                    if px0 < nx0:                  # price sits right of the name
                        continue
                    d = abs((py0 + py1) / 2 - nmid)
                    if d < bd:
                        bd, best = d, i
                if best is not None:
                    used.add(best)
                    matched[idx] = prices[best]["t"].strip()

        rows = []
        for idx, n in enumerate(names):
            nx0, ny0, nx1, ny1 = n["bbox"]

            mk = {m: False for m in MARKS}
            for iy, ix, key in icons:
                if ny0 - 10 <= iy <= ny1 + 10:
                    mk[key] = True

            # the Poppins runs between this name and the next one are its blurb
            stop = names[idx + 1]["bbox"][1] - 2 if idx + 1 < len(names) else 1e9
            blurb = " ".join(
                d["t"] for d in descs
                if ny1 - 2 < d["bbox"][1] < min(ny1 + 130, stop)
            ).strip()

            rows.append({"name": n["t"].strip(), "desc": blurb,
                         "price": matched.get(idx), **mk})

        title = pick_title(head_title, last_divider)

        cur = {"title": title, "page": pno + 1, "items": []}
        sections.append(cur)
        for r in rows:
            cur["items"].append({k: r[k] for k in ("name", "desc", "price", *MARKS)})

        pages_meta.append({"page": pno + 1, "kind": "menu", "title": title})

    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(DATA, "menu.json"), "w", encoding="utf-8") as f:
        json.dump({"totalPages": len(pages_meta), "pages": pages_meta,
                   "sections": sections}, f, ensure_ascii=False, indent=1)

    n = sum(len(s["items"]) for s in sections)
    missing = [it["name"] for s in sections for it in s["items"] if not it["price"]]
    tally = {m: sum(1 for s in sections for it in s["items"] if it[m]) for m in MARKS}
    print(f"  {len(sections)} sections, {n} dishes")
    print("  marks:", ", ".join(f"{k}={v}" for k, v in tally.items()))
    if missing:
        print(f"  WARNING - no price matched for {len(missing)}:", ", ".join(missing[:12]))


def main():
    if not os.path.exists(SRC):
        sys.exit(f"Source PDF not found: {SRC}")
    doc = fitz.open(SRC)
    n_pages = doc.page_count
    print(f"Source: {SRC} ({n_pages} pages)")

    print("Rendering pages...")
    render(doc)
    print("Extracting brand marks...")
    brand(doc)
    print("Building menu index...")
    index(doc)
    doc.close()

    total = sum(os.path.getsize(os.path.join(dp, f))
                for dp, _, fs in os.walk(os.path.join(ROOT, "assets")) for f in fs)
    print(f"\nDone. assets/ is {total / 1024 / 1024:.1f} MB")
    print(f"Note: assets/js/app.js sets TOTAL - keep it at {n_pages}.")


if __name__ == "__main__":
    main()
