"""
Normalise an uploaded logo for the middle of a QR code.

    python logo.py <in-image> <out.png>

Whatever the operator uploaded — a JPEG from a phone, a WebP export, a huge
PNG — comes out as a square RGBA PNG no larger than 512px, transparency kept.
The panel draws this onto a canvas at a fixed size, and normalising here means
the drawing code never has to care what it was given.

Needs: pillow
"""
import json
import os
import sys

MAX = 512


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
        fail("usage: logo.py <in-image> <out.png>")
    src, out = sys.argv[1], sys.argv[2]

    try:
        from PIL import Image
    except ImportError:
        fail("Pillow is not installed. Run:  pip install pillow")

    try:
        im = Image.open(src)
        im.load()
    except Exception as e:
        fail(f"That image could not be read ({e}).")

    if max(im.size) > 8000:
        fail("That image is too large.")

    im = im.convert("RGBA")
    im.thumbnail((MAX, MAX), Image.LANCZOS)

    # square it, centred, on transparency — the QR overlay is a square well
    side = max(im.size)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(im, ((side - im.width) // 2, (side - im.height) // 2), im)

    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    tmp = out + ".tmp"
    try:
        canvas.save(tmp, "PNG", optimize=True)
        os.replace(tmp, out)
    except Exception as e:
        try:
            os.remove(tmp)
        except OSError:
            pass
        fail(f"The logo could not be written ({e}).")

    emit(phase="done", size=side, bytes=os.path.getsize(out))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:
        fail(e)
