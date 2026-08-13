"""
Regenerate the digital menu assets from the source PDF.

    pip install pymupdf pillow
    python build/build.py

Reads  : Menu design - FINAL.pdf   (project root, or pass a path as argv[1])
Writes : assets/pages/*.webp|jpg   page artwork + JPEG fallbacks
         assets/pages/thumbs/*     contents-drawer thumbnails
         assets/img/logo.png       keyed-out wordmark
         assets/img/favicon.png    scorpion mark
         data/menu.json            searchable dish index

Run this whenever the printed menu changes; index.html needs no edits unless
the page count changes (update TOTAL in assets/js/app.js).
"""
import json
import os
import re
import sys

import fitz
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "Menu design - FINAL.pdf")

PAGES = os.path.join(ROOT, "assets", "pages")
THUMBS = os.path.join(PAGES, "thumbs")
IMG = os.path.join(ROOT, "assets", "img")
DATA = os.path.join(ROOT, "data")

DPI = 150            # A4 -> 1241x1754, comfortable for pinch-zoom
THUMB_W = 220
S = DPI / 72.0

# dietary marker swatches, sampled from the artwork
VEG = (87, 181, 71)
NONVEG = (225, 30, 37)
CHEF = (137, 95, 37)

PRICE_RE = re.compile(r"^(?:₹\s?[\d,]+|MRP)$")


def near(c, ref, tol=48):
    return all(abs(a - b) <= tol for a, b in zip(c, ref))


def markers(img, x1, y0, y1):
    """Scan the gap right of an item name for its dietary / chef icons."""
    found = {"veg": False, "nonveg": False, "chef": False}
    for dx in range(0, 52, 2):
        px0, px1 = int((x1 + dx) * S), int((x1 + dx + 2) * S)
        py0, py1 = int((y0 - 1) * S), int((y1 + 1) * S)
        if px1 >= img.width:
            break
        for _, c in (img.crop((px0, py0, px1, py1)).getcolors(maxcolors=100000) or []):
            if max(c) - min(c) < 60:
                continue
            if near(c, VEG):
                found["veg"] = True
            elif near(c, NONVEG):
                found["nonveg"] = True
            elif near(c, CHEF):
                found["chef"] = True
    return found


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
    """Key the cream paper out from behind the wordmark on the welcome page."""
    pix = doc[2].get_pixmap(dpi=300, alpha=False)
    full = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    w, h = full.size
    logo = full.crop((int(w * .28), int(h * .06), int(w * .72), int(h * .29))).convert("RGBA")

    px = logo.load()
    lw, lh = logo.size
    bg = px[2, 2][:3]
    for y in range(lh):
        for x in range(lw):
            r, g, b, _ = px[x, y]
            if all(abs(v - k) < 14 for v, k in zip((r, g, b), bg)):
                px[x, y] = (r, g, b, 0)

    box = logo.getchannel("A").getbbox()
    if box:
        logo = logo.crop(box)
    logo.thumbnail((520, 520), Image.LANCZOS)
    logo.save(os.path.join(IMG, "logo.png"), "PNG", optimize=True)

    mark = logo.crop((0, 0, logo.size[0], int(logo.size[1] * .55)))
    mb = mark.getchannel("A").getbbox()
    if mb:
        mark = mark.crop(mb)
    sq = Image.new("RGBA", (max(mark.size),) * 2, (0, 0, 0, 0))
    sq.paste(mark, ((sq.size[0] - mark.size[0]) // 2, (sq.size[1] - mark.size[1]) // 2))
    sq.resize((180, 180), Image.LANCZOS).save(os.path.join(IMG, "favicon.png"), "PNG", optimize=True)


def index(doc):
    """Pair dish names with prices and read their dietary markers."""
    sections, pages_meta = [], []
    last_divider = None

    for pno in range(doc.page_count):
        page = doc[pno]
        spans = []
        for b in page.get_text("dict")["blocks"]:
            if b["type"] != 0:
                continue
            for l in b["lines"]:
                for s in l["spans"]:
                    if s["text"].strip():
                        spans.append({"t": s["text"].strip(), "bbox": s["bbox"],
                                      "size": s["size"], "font": s["font"]})

        if not spans:
            pages_meta.append({"page": pno + 1, "kind": "art", "title": ""})
            continue

        heads = [s for s in spans if "Nicholas" in s["font"] and s["size"] > 18
                 and not PRICE_RE.match(s["t"])]
        body = [s for s in spans if s not in heads]
        names = [s for s in body if not PRICE_RE.match(s["t"])
                 and 11 < s["size"] < 17 and "Poppins" in s["font"]]
        prices = [s for s in body if PRICE_RE.match(s["t"])]

        if not (names and prices):
            joined = " ".join(s["t"] for s in heads) or " ".join(s["t"] for s in spans[:2])
            kind = "divider" if heads else "info"
            if kind == "divider":
                last_divider = joined.strip()
            pages_meta.append({"page": pno + 1, "kind": kind, "title": joined.strip()})
            continue

        pix = page.get_pixmap(dpi=DPI, alpha=False)
        img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)

        used, rows = set(), []
        for n in names:
            nx0, ny0, nx1, ny1 = n["bbox"]
            nmid = (ny0 + ny1) / 2
            best, bd = None, 99
            for i, p in enumerate(prices):
                if i in used:
                    continue
                px0, py0, px1, py1 = p["bbox"]
                if px0 < nx1 - 4:                       # price sits right of the name
                    continue
                dist = abs((py0 + py1) / 2 - nmid)
                if dist < bd and dist < 6:
                    bd, best = dist, i
            price = None
            if best is not None:
                used.add(best)
                price = prices[best]["t"].replace("₹", "").strip()
            mk = markers(img, nx1, ny0, ny1)
            rows.append({"name": n["t"], "price": price, **mk, "y": ny0, "x": nx0})

        rows.sort(key=lambda r: (round(r["x"] / 250), r["y"]))
        heads_sorted = sorted(heads, key=lambda s: (round(s["bbox"][0] / 250), s["bbox"][1]))

        cur = None
        for r in rows:
            owner = None
            for hsp in heads_sorted:
                hx0, hy0, hx1, hy1 = hsp["bbox"]
                if hy1 <= r["y"] + 2 and abs(round(hx0 / 250) - round(r["x"] / 250)) <= 1:
                    owner = hsp["t"]
            title = (owner or (heads_sorted[0]["t"] if heads_sorted else None)
                     or last_divider or "MENU")
            if cur is None or cur["title"] != title:
                cur = {"title": title, "page": pno + 1, "items": []}
                sections.append(cur)
            cur["items"].append({k: r[k] for k in ("name", "price", "veg", "nonveg", "chef")})

        pages_meta.append({
            "page": pno + 1, "kind": "menu",
            "title": (" / ".join(dict.fromkeys(h["t"] for h in heads))
                      or last_divider or "Menu"),
        })

    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(DATA, "menu.json"), "w", encoding="utf-8") as f:
        json.dump({"totalPages": len(pages_meta), "pages": pages_meta,
                   "sections": sections}, f, ensure_ascii=False, indent=1)

    n = sum(len(s["items"]) for s in sections)
    missing = [it["name"] for s in sections for it in s["items"] if not it["price"]]
    print(f"  {len(sections)} sections, {n} dishes")
    if missing:
        print("  WARNING - no price matched for:", ", ".join(missing))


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
    print(f"Note: assets/js/app.js sets TOTAL — keep it at {n_pages}.")


if __name__ == "__main__":
    main()
