"""
Turn an uploaded PDF into a flipbook.

    python pdf2book.py <source.pdf> <out-dir>

Writes into <out-dir>:

    pages/p01.webp, p01.jpg ...   page artwork, plus JPEG fallbacks for the
                                  handful of browsers still without WebP
    pages/thumbs/p01.webp ...     contents-drawer thumbnails
    book.json                     page count, aspect ratio, contents and the
                                  searchable text pulled out of the PDF

Progress is printed to stdout, one JSON object per line, so the Node side can
show a real progress bar instead of a spinner:

    {"phase": "render", "done": 3, "total": 12}
    {"phase": "done", "totalPages": 12, ...}

Anything that goes wrong is printed as {"error": "..."} and exits non-zero.

Needs: pymupdf, pillow  (pip install pymupdf pillow)

This is the generic builder. The three hand-built menus in the repo root have
their own build scripts with per-restaurant column logic; this one has to work
on a PDF it has never seen, so it reads conservatively and never guesses hard.
"""
import json
import os
import re
import shutil
import sys

TARGET_W = 1240          # ~150 DPI on A4 — the size the existing menus use
MAX_W = 1600             # a poster-size PDF is not worth more pixels than this
THUMB_W = 220
WEBP_Q = 82
JPEG_Q = 86

# A PDF can declare a page of almost any size, and a very long or very wide one
# would turn into a bitmap large enough to exhaust memory before anything else
# noticed. Roughly 40 megapixels is far beyond any menu and well inside what a
# desktop can hold.
MAX_H = 2400             # the tall axis needs its own ceiling, not just width
MAX_PIXELS = 12_000_000  # ~3000x4000; a menu page never comes close

# book.json is fetched by every guest on every page load, so it is capped.
# A 200-page PDF of dense text could otherwise produce megabytes of index and
# push it onto every phone that opens the menu.
MAX_ITEMS_PER_PAGE = 200
MAX_ITEMS_TOTAL = 2500
MAX_TEXT_PER_PAGE = 4000

# A price is the strongest signal that a line of text is a dish. Accepts
# "1.500", "12", "0.3 OMR", "AED 25", "₹250", "$12.50", "Rs. 90/-".
CURRENCY = r"(?:OMR|AED|SAR|QAR|KWD|BHD|INR|USD|EUR|GBP|RS\.?|₹|\$|€|£|﷼|R\.O\.?)"
PRICE_RE = re.compile(
    rf"^\s*(?:{CURRENCY}\s*)?\d{{1,5}}(?:[.,]\d{{1,3}})?\s*(?:{CURRENCY})?\s*(?:/-)?\s*$",
    re.I,
)
# Lines that are page furniture rather than content.
NOISE_RE = re.compile(
    r"^\s*(?:page\s*\d+|\d+|[-–—•·.\s]*|www\..*|https?://.*)\s*$", re.I
)


def emit(**kw):
    sys.stdout.write(json.dumps(kw) + "\n")
    sys.stdout.flush()


def fail(msg):
    emit(error=str(msg))
    sys.exit(1)


# ───────────────────────── text ─────────────────────────

def lines_of(page):
    """Every visible line, with its font size and box, in reading order."""
    out = []
    try:
        blocks = page.get_text("dict")["blocks"]
    except Exception:
        return out
    for b in blocks:
        if b.get("type") != 0:
            continue
        for ln in b.get("lines", []):
            spans = ln.get("spans", [])
            txt = re.sub(r"\s+", " ", "".join(s.get("text", "") for s in spans)).strip()
            if not txt:
                continue
            size = max((s.get("size", 0) for s in spans), default=0)
            bold = any("bold" in str(s.get("font", "")).lower() for s in spans)
            out.append({"t": txt, "size": round(size, 2), "bbox": ln.get("bbox"), "bold": bold})
    return out


def page_title(lines, height):
    """
    The heading a guest would call the page: the largest piece of text in the
    upper part of the page. Falls back to nothing rather than to a bad guess —
    an empty title just means the contents drawer says "Page 4".

    Only one line is taken. Stitching the two or three biggest together read
    well on a poster-style page and badly everywhere else, producing titles
    like "ROOTS IN INDIA · A Healthier Culinary · Approach" for what a guest
    would simply call "Our Story".
    """
    if not lines:
        return ""
    top = [l for l in lines if l["bbox"] and l["bbox"][1] < height * 0.55]
    pool = top or lines

    def usable(l):
        t = l["t"].strip(" .·–—-")
        return (2 < len(t) <= 60
                and not NOISE_RE.match(t)
                and not PRICE_RE.match(t)
                # prose runs long even in a large face; a heading does not
                and len(t.split()) <= 8)

    picks = [l for l in pool if usable(l)]
    if not picks:
        return ""
    # biggest wins; ties go to whichever sits higher on the page
    best = max(picks, key=lambda l: (l["size"], -(l["bbox"][1] if l["bbox"] else 0)))
    return best["t"].strip(" .,:;·–—-")[:60]


def _row_pairs(lines):
    """
    Pair each price with the dish it sits beside.

    Reading order is not enough. A two-column menu emits a whole column of
    names and then a whole column of prices, so "the next line" is another
    dish rather than the price. What actually holds across layouts is
    geometry: the price shares a row with its dish and sits to the right of
    it. So rows are matched on vertical overlap, and among the candidates on
    that row the nearest one to the left wins.
    """
    prices, names = [], []
    for l in lines:
        if not l["bbox"]:
            continue
        t = l["t"].strip()
        if PRICE_RE.match(t):
            prices.append(l)
        elif t and not NOISE_RE.match(t):
            names.append(l)

    used = set()
    pairs = []
    for p in prices:
        px0, py0, _, py1 = p["bbox"]
        pmid = (py0 + py1) / 2
        best, best_dx = None, None
        for i, n in enumerate(names):
            if i in used:
                continue
            nx0, ny0, nx1, ny1 = n["bbox"]
            # same row: the price's centre falls within the name's line box
            if not (ny0 - 2 <= pmid <= ny1 + 2):
                continue
            if nx1 > px0 + 2:          # the name must start left of the price
                continue
            dx = px0 - nx1
            if best is None or dx < best_dx:
                best, best_dx, best_i = n, dx, i
        if best is not None:
            used.add(best_i)
            pairs.append((best, p))
    return pairs


def page_items(lines):
    """
    Best-effort dish list: a name and the price that belongs to it.

    A line with no price is not accepted as a dish. Earlier this was lenient,
    and every sentence of the restaurant's story came through as a nameless
    zero-price "dish". Search is better served by a short accurate list plus
    the page's full text than by a long list of prose fragments.
    """
    found = []
    seen = set()

    def at(line):
        """(top, left) — so the list can be put back into menu order."""
        b = line["bbox"] or (0, 0, 0, 0)
        return (round(b[1], 1), round(b[0], 1))

    def add(name, price, line):
        name = name.strip(" .·–—-")
        if not (2 <= len(name) <= 70) or NOISE_RE.match(name):
            return
        key = name.lower()
        if key in seen:
            return
        seen.add(key)
        found.append((at(line), {"name": name, "desc": "", "price": price.strip()}))

    # "Masala Tea ........ 0.300" — name and price on one line
    for l in lines:
        m = re.match(
            rf"^(.{{2,70}}?)[\s.·–—-]{{2,}}((?:{CURRENCY}\s*)?\d[\d.,]*\s*(?:{CURRENCY})?(?:/-)?)$",
            l["t"].strip(), re.I)
        if m:
            add(m.group(1), m.group(2), l)

    # price in its own column, matched by row
    for name_line, price_line in _row_pairs(lines):
        add(name_line["t"], price_line["t"], name_line)

    # a page that produced one or two stray matches is noise, not a dish list
    if len(found) < 3:
        return []
    found.sort(key=lambda f: f[0])
    # book.json is downloaded by every guest on every page load, so the index
    # has a ceiling. A page with hundreds of priced lines is a price list, not
    # a menu, and the page text still backs search for whatever is cut.
    return [it for _, it in found[:MAX_ITEMS_PER_PAGE]]


# ───────────────────────── render ─────────────────────────

def render(doc, out_dir, total):
    import pymupdf
    from PIL import Image

    # Rendered to one side and swapped in at the end by the caller. Deleting the
    # live artwork first and rendering over it meant a build that failed on
    # page one left the restaurant with no menu at all — the pages gone, and
    # book.json still on disk saying everything was fine.
    pages_dir = os.path.join(out_dir, "pages.new")
    thumbs_dir = os.path.join(pages_dir, "thumbs")
    if os.path.isdir(pages_dir):
        shutil.rmtree(pages_dir, ignore_errors=True)
    os.makedirs(thumbs_dir, exist_ok=True)

    meta = []
    for n in range(total):
        page = doc[n]
        rect = page.rect
        if rect.width <= 0 or rect.height <= 0:
            fail(f"Page {n + 1} has an unusable page size.")

        # Fit inside the ceiling on BOTH axes. Scaling only by width and then
        # clamping the zoom let a very wide page slip past: the clamp won, the
        # width cap was silently discarded, and a 34 KB file could ask for a
        # bitmap of hundreds of megapixels.
        zoom = min(MAX_W / rect.width, MAX_H / rect.height, 4.0)
        if rect.width <= TARGET_W:
            zoom = min(zoom, max(TARGET_W / rect.width, 1.0))

        w, h = rect.width * zoom, rect.height * zoom
        if w * h > MAX_PIXELS:
            zoom *= (MAX_PIXELS / (w * h)) ** 0.5
        if not (zoom > 0) or zoom != zoom:          # zero, negative or NaN
            fail(f"Page {n + 1} has an unusable page size.")

        pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
        img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)

        stem = f"p{n + 1:02d}"
        img.save(os.path.join(pages_dir, stem + ".webp"), "WEBP", quality=WEBP_Q, method=4)
        img.save(os.path.join(pages_dir, stem + ".jpg"), "JPEG", quality=JPEG_Q, optimize=True)

        th = img.copy()
        th.thumbnail((THUMB_W, THUMB_W * 4), Image.LANCZOS)
        th.save(os.path.join(thumbs_dir, stem + ".webp"), "WEBP", quality=72, method=4)

        lines = lines_of(page)
        meta.append({
            "page": n + 1,
            "title": page_title(lines, rect.height),
            "items": page_items(lines),
            "text": " ".join(l["t"] for l in lines)[:MAX_TEXT_PER_PAGE],
            "w": pix.width,
            "h": pix.height,
        })

        emit(phase="render", done=n + 1, total=total)

    return meta


def main():
    # Dish names carry accents, rupee signs and the like. Node reads this pipe
    # as UTF-8, so say so here rather than inheriting the console's codepage.
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

    if len(sys.argv) < 3:
        fail("usage: pdf2book.py <source.pdf> <out-dir>")

    src, out_dir = sys.argv[1], sys.argv[2]
    if not os.path.isfile(src):
        fail("The uploaded file is no longer on disk.")

    try:
        import pymupdf
    except ImportError:
        try:
            import fitz as pymupdf  # older installs
        except ImportError:
            fail("PyMuPDF is not installed. Run:  pip install pymupdf pillow")
    try:
        from PIL import Image  # noqa: F401
    except ImportError:
        fail("Pillow is not installed. Run:  pip install pymupdf pillow")

    try:
        doc = pymupdf.open(src)
    except Exception as e:
        fail(f"That file could not be opened as a PDF ({e}).")

    if doc.needs_pass:
        fail("That PDF is password protected. Save an unlocked copy and upload again.")

    total = doc.page_count
    if total < 1:
        fail("That PDF has no pages.")
    if total > 200:
        fail(f"That PDF has {total} pages. The flipbook is capped at 200.")

    emit(phase="start", total=total)
    os.makedirs(out_dir, exist_ok=True)
    meta = render(doc, out_dir, total)

    first = doc[0].rect
    ratio = round(first.width / first.height, 5) if first.height else 0.7072

    sections = []
    budget = MAX_ITEMS_TOTAL
    for m in meta:
        if m["title"] or m["items"]:
            items = m["items"][:max(0, budget)]
            budget -= len(items)
            sections.append({"title": m["title"] or f"Page {m['page']}",
                             "page": m["page"],
                             "items": items})

    book = {
        "totalPages": total,
        "ratio": ratio,
        "builtAt": None,          # stamped by the Node side, which owns the clock
        "pages": [{"page": m["page"], "title": m["title"], "text": m["text"]} for m in meta],
        "sections": sections,
    }

    # Everything rendered and every page read: only now is the live artwork
    # touched. Up to this point a failure leaves the previous book serving.
    swap_in(out_dir)

    tmp = os.path.join(out_dir, "book.json.new")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(book, f, ensure_ascii=False, indent=1)
    os.replace(tmp, os.path.join(out_dir, "book.json"))

    dishes = sum(len(s["items"]) for s in sections)
    emit(phase="done", totalPages=total, ratio=ratio, dishes=dishes)


def swap_in(out_dir):
    """
    Move pages.new/ over pages/, keeping the old copy until the new one is in
    place so the window where neither exists is as short as a rename.

    Windows will not rename onto an existing directory, so the live folder is
    stepped aside first. If the second rename fails the old folder is put back,
    which is the one case where doing nothing is better than doing half.
    """
    live = os.path.join(out_dir, "pages")
    fresh = os.path.join(out_dir, "pages.new")
    old = os.path.join(out_dir, "pages.old")

    if not os.path.isdir(fresh):
        fail("The renderer produced no pages.")

    shutil.rmtree(old, ignore_errors=True)
    stepped_aside = False
    if os.path.isdir(live):
        os.rename(live, old)
        stepped_aside = True
    try:
        os.rename(fresh, live)
    except OSError as e:
        if stepped_aside:
            os.rename(old, live)
        fail(f"The new pages could not be put in place ({e}).")

    shutil.rmtree(old, ignore_errors=True)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:  # never let a traceback be the only thing Node sees
        fail(e)
