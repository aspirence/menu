"""
Rebuild a downloadable PDF from a menu's rendered pages.

    python pages2pdf.py <pages-dir> <out.pdf>

Two of the three hand-built menus never had their print PDF committed — the
files are hundreds of megabytes and are gitignored — so there was nothing for
a Download button to point at. But every menu has its page artwork, because
that is what the flipbook is made of. This stitches those pages back into a
PDF, at the size they were rendered.

It is not the original print file: the artwork was rasterised at screen
resolution, so this is a screen-quality copy, fine for sending to someone or
printing a reference sheet and not for a press. The panel says so next to the
button rather than implying otherwise.

Needs: pillow
"""
import json
import os
import re
import sys


def emit(**kw):
    sys.stdout.write(json.dumps(kw) + "\n")
    sys.stdout.flush()


def fail(msg):
    emit(error=str(msg))
    sys.exit(1)


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    if len(sys.argv) < 3:
        fail("usage: pages2pdf.py <pages-dir> <out.pdf>")

    pages_dir, out = sys.argv[1], sys.argv[2]
    if not os.path.isdir(pages_dir):
        fail("That menu has no rendered pages to build from.")

    try:
        from PIL import Image
    except ImportError:
        fail("Pillow is not installed. Run:  pip install pillow")

    # p01.webp, p02.webp … and the t01/t02 naming the hand-built menus use for
    # thumbnails is excluded by requiring the p-prefix.
    names = sorted(
        n for n in os.listdir(pages_dir)
        if re.fullmatch(r"p\d{2,3}\.(webp|jpe?g|png)", n, re.I)
    )
    # prefer one file per page: webp first, fall back to the jpg twin
    chosen, seen = [], set()
    for n in names:
        stem = os.path.splitext(n)[0].lower()
        if stem in seen:
            continue
        seen.add(stem)
        chosen.append(n)

    if not chosen:
        fail("No page images were found for this menu.")
    if len(chosen) > 400:
        fail("That menu has more pages than this can assemble.")

    frames = []
    try:
        for n in chosen:
            im = Image.open(os.path.join(pages_dir, n))
            # a PDF page cannot carry alpha; flatten onto white rather than black
            if im.mode in ("RGBA", "LA", "P"):
                im = im.convert("RGBA")
                bg = Image.new("RGB", im.size, (255, 255, 255))
                bg.paste(im, mask=im.split()[-1])
                im = bg
            else:
                im = im.convert("RGB")
            frames.append(im)
            emit(phase="page", done=len(frames), total=len(chosen))
    except Exception as e:
        fail(f"A page could not be read ({e}).")

    tmp = out + ".part"
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    try:
        frames[0].save(tmp, "PDF", save_all=True, append_images=frames[1:],
                       resolution=150.0)
        os.replace(tmp, out)
    except Exception as e:
        try:
            os.remove(tmp)
        except OSError:
            pass
        fail(f"The PDF could not be written ({e}).")

    emit(phase="done", pages=len(frames), bytes=os.path.getsize(out))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:
        fail(e)
