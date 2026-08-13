"""
Regenerate the Sonam's Kitchen digital menu assets from the source PDF.

    pip install pymupdf pillow
    python build/build.py

Reads  : Sonams-Kitchen-Food-Menu.pdf  (project root, or pass a path as argv[1])
Writes : assets/pages/*.webp|jpg       page artwork + JPEG fallbacks
         assets/pages/thumbs/*         contents-drawer thumbnails
         assets/img/logo.png           keyed-out wordmark
         assets/img/favicon.png        SK roundel
         data/menu.json                searchable dish index

The artwork is plain A4, so DPI 150 lands on 1241x1754 - the same pixel size
the other two booklets use, which keeps one stylesheet valid for all of them.

This is a pure-veg menu with no dietary icons at all, so unlike the Jugnu build
there is nothing to fingerprint; the index is text only.
"""
import json
import os
import re
import sys

import fitz
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = (sys.argv[1] if len(sys.argv) > 1
       else os.path.join(ROOT, "Sonams-Kitchen-Food-Menu.pdf"))

PAGES = os.path.join(ROOT, "assets", "pages")
THUMBS = os.path.join(PAGES, "thumbs")
IMG = os.path.join(ROOT, "assets", "img")
DATA = os.path.join(ROOT, "data")

DPI = 150            # A4 -> 1241x1754
THUMB_W = 220

COL_SPLIT = 300      # pt; left column runs to ~278, right starts at ~316
PRICE_RE = re.compile(r"^\s*\d+(?:\.\d+)?\s*OMR\s*$", re.I)
CONNECTIVE = re.compile(r"^(with|and|&|or|without|in|on|\()", re.I)


# ───────────────────────── spans ─────────────────────────

def spans_of(page):
    out = []
    for b in page.get_text("dict")["blocks"]:
        if b["type"] != 0:
            continue
        for l in b["lines"]:
            for s in l["spans"]:
                t = re.sub(r"\s+", " ", s["text"]).strip()
                if t:
                    out.append({"t": t, "bbox": s["bbox"],
                                "size": s["size"], "font": s["font"]})
    return out


def is_price(s):
    return "Cinzel" in s["font"] and bool(PRICE_RE.match(s["t"]))


def is_name(s):
    return "Cormorant-Medium" in s["font"] and 11 < s["size"] < 20


def is_head(s):
    return "Cormorant-Bold" in s["font"] and s["size"] >= 30


def is_feature(s):
    return "Cormorant-SemiBold" in s["font"] and s["size"] >= 24


def is_blurb(s):
    return "Cormorant-Regular" in s["font"] and s["size"] < 14


def col_of(s):
    return 0 if s["bbox"][0] < COL_SPLIT else 1


# ───────────────────────── item segmentation ─────────────────────────

def merge_score(prev, cur):
    """How strongly `cur` reads as the tail of `prev` rather than a new dish.

    The price column is its own text frame with its own leading, so on some
    pages a price sits beside the first line of a two-line dish and on others
    beside the second. Position therefore cannot say where one dish ends and
    the next begins — 'PANEER CHUTNEY / SANDWICH' and 'VANILLA MILK SHAKE /
    WITH ICE CREAM' are geometrically identical yet break the opposite way.
    The wording is what separates them, so the lines are scored and only the
    best (lines - prices) joins are made, which keeps the item count honest.
    """
    score = 0
    if CONNECTIVE.match(cur):
        score += 8            # 'WITH ICE CREAM' is never a dish of its own
    if prev.rstrip().upper().endswith((",", "&", "-", "WITH")):
        score += 6            # the line above was left hanging
    if cur.strip().upper() == prev.strip().upper():
        score -= 8            # 'VANILLA MILK SHAKE' twice is two dishes
    words = len(cur.split())
    if words <= 2:
        score += 1
    if words == 1:
        score += 1            # a bare 'SANDWICH' completes the line above
    return score


def segment(lines, n_items):
    """Group name lines into exactly n_items dishes."""
    if n_items <= 0:
        return []
    if len(lines) <= n_items:
        return [[l] for l in lines]

    joins = sorted(range(1, len(lines)),
                   key=lambda i: (-merge_score(lines[i - 1]["t"], lines[i]["t"]), i))
    chosen = set(joins[:len(lines) - n_items])

    groups, cur = [], [lines[0]]
    for i in range(1, len(lines)):
        if i in chosen:
            cur.append(lines[i])
        else:
            groups.append(cur)
            cur = [lines[i]]
    groups.append(cur)
    return groups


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
    """Key the white paper out from behind the green wordmark on the cover."""
    pix = doc[0].get_pixmap(dpi=300, alpha=False)
    full = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    w, h = full.size
    logo = full.crop((int(w * .30), int(h * .030), int(w * .70), int(h * .180))).convert("RGBA")

    px = logo.load()
    lw, lh = logo.size
    for y in range(lh):
        for x in range(lw):
            r, g, b, _ = px[x, y]
            # white paper -> transparent, green ink -> opaque, soft edges between
            lum = .299 * r + .587 * g + .114 * b
            a = (238 - lum) / 45
            a = 0 if a < 0 else (1 if a > 1 else a)
            px[x, y] = (r, g, b, int(a * 255))

    box = logo.getchannel("A").getbbox()
    if box:
        logo = logo.crop(box)
    logo.thumbnail((520, 520), Image.LANCZOS)
    logo.save(os.path.join(IMG, "logo.png"), "PNG", optimize=True)

    mark = logo.crop((0, 0, logo.size[0], int(logo.size[1] * .52)))
    mb = mark.getchannel("A").getbbox()
    if mb:
        mark = mark.crop(mb)
    sq = Image.new("RGBA", (max(mark.size),) * 2, (0, 0, 0, 0))
    sq.paste(mark, ((sq.size[0] - mark.size[0]) // 2, (sq.size[1] - mark.size[1]) // 2))
    sq.resize((180, 180), Image.LANCZOS).save(
        os.path.join(IMG, "favicon.png"), "PNG", optimize=True)


# ───────────────────────── index ─────────────────────────

def headings(spans):
    """Stacked Cormorant-Bold lines make one title: 'BEVERAGES' + '& TEA'."""
    out = []
    for col in (0, 1):
        runs = sorted((s for s in spans if is_head(s) and col_of(s) == col),
                      key=lambda s: s["bbox"][1])
        cur = None
        for s in runs:
            if cur and s["bbox"][1] - cur["y1"] < 22:
                cur["t"] += " " + s["t"]
                cur["y1"] = s["bbox"][3]
            else:
                cur = {"t": s["t"], "y": s["bbox"][1], "y1": s["bbox"][3], "col": col}
                out.append(cur)
    return out


def index(doc):
    sections, pages_meta = [], []

    for pno in range(doc.page_count):
        spans = spans_of(doc[pno])
        if not spans:
            pages_meta.append({"page": pno + 1, "kind": "art", "title": ""})
            continue

        heads = headings(spans)
        names = [s for s in spans if is_name(s)]
        prices = [s for s in spans if is_price(s)]

        if not (names and prices):
            title = " ".join(h["t"] for h in heads)
            kind = "divider" if heads else "info"
            pages_meta.append({"page": pno + 1, "kind": kind, "title": title})
            continue

        # photo captions carry a blurb worth attaching to the matching dish
        blurbs = {}
        for col in (0, 1):
            caps = sorted((s for s in spans if is_feature(s) and col_of(s) == col),
                          key=lambda s: s["bbox"][1])
            texts = sorted((s for s in spans if is_blurb(s) and col_of(s) == col),
                           key=lambda s: s["bbox"][1])
            for i, cap in enumerate(caps):
                stop = caps[i + 1]["bbox"][1] if i + 1 < len(caps) else 1e9
                body = " ".join(t["t"] for t in texts
                                if cap["bbox"][3] - 4 < t["bbox"][1] < stop)
                if body:
                    key = re.sub(r"[^a-z]", "", cap["t"].lower())
                    blurbs.setdefault(key, body.strip())

        page_titles = []
        for col in (0, 1):
            cnames = sorted((s for s in names if col_of(s) == col),
                            key=lambda s: s["bbox"][1])
            cprices = sorted((s for s in prices if col_of(s) == col),
                             key=lambda s: s["bbox"][1])
            if not (cnames and cprices):
                continue

            groups = segment(cnames, len(cprices))
            chead = sorted((h for h in heads if h["col"] == col), key=lambda h: h["y"])

            cur = None
            for grp, price in zip(groups, cprices):
                y = grp[0]["bbox"][1]
                owner = None
                for h in chead:
                    if h["y"] <= y + 4:
                        owner = h["t"]
                title = owner or (chead[0]["t"] if chead else "MENU")
                if cur is None or cur["title"] != title:
                    cur = {"title": title, "page": pno + 1, "items": []}
                    sections.append(cur)
                    page_titles.append(title)

                name = " ".join(g["t"] for g in grp)
                key = re.sub(r"[^a-z]", "", name.lower())
                cur["items"].append({
                    "name": name,
                    "desc": blurbs.get(key, ""),
                    "price": re.sub(r"\s+", " ", price["t"]).strip().upper(),
                })

        pages_meta.append({"page": pno + 1, "kind": "menu",
                           "title": " · ".join(dict.fromkeys(page_titles)) or "Menu"})

    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(DATA, "menu.json"), "w", encoding="utf-8") as f:
        json.dump({"totalPages": len(pages_meta), "pages": pages_meta,
                   "sections": sections}, f, ensure_ascii=False, indent=1)

    n = sum(len(s["items"]) for s in sections)
    withdesc = sum(1 for s in sections for it in s["items"] if it["desc"])
    print(f"  {len(sections)} sections, {n} dishes ({withdesc} with a blurb)")
    missing = [it["name"] for s in sections for it in s["items"] if not it["price"]]
    if missing:
        print(f"  WARNING - no price for {len(missing)}:", ", ".join(missing[:10]))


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
