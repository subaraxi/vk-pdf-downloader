#!/usr/bin/env python3
"""Turn raw screen captures into Chrome Web Store screenshots.

Output: 1280x800 (or 640x400) RGB PNG, no alpha. The capture is scaled to fit
(aspect ratio kept, never stretched) and centred on a padded canvas, with an
optional caption bar on top.

Usage
  python3 tools/make_screenshots.py RAW.png [RAW2.png ...] [options]

Per-image options go in a small JSON file instead (--spec), see below.

Quick examples
  # one image, caption, blur the top-right avatar (x,y,w,h in RAW pixels)
  python3 tools/make_screenshots.py ~/Desktop/scan.png \
      --caption "Scan a topic" --blur 1700,0,220,60

  # several images described in a spec file
  python3 tools/make_screenshots.py --spec store-assets/shots.json

Spec file (JSON list; every key except "src" is optional):
  [
    {"src": "raw/1.png", "caption": "Scan a topic",
     "crop": [0, 80, 1920, 1000],          # x, y, w, h: cut away tab strip/bookmarks
     "blur": [[1700, 0, 220, 60]],         # boxes to blur (avatar, names...)
     "box":  [[300, 400, 500, 30]],        # boxes to cover with solid grey
     "highlight": [[1491, 6, 130, 38]]},  # red frame around a button
    {"src": "raw/2.png", "caption": "Pick files"}
  ]
Coordinates are always in the RAW capture's pixels and are applied before
cropping. Tip: open the raw capture in any image viewer that shows the cursor
position, or run with --grid to get a copy with a 100 px coordinate grid.

Promo tile
  python3 tools/make_screenshots.py --promo   # writes small-promo-440x280.png
"""
import argparse
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "store-assets" / "screenshots"
BRAND = (42, 111, 219)          # same blue as the icon
BG = (237, 240, 245)            # light grey padding
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def font(size, bold=True):
    candidates = [FONT_BOLD if bold else FONT_BOLD.replace("-Bold", ""),
                  "/Library/Fonts/Arial Bold.ttf", "C:/Windows/Fonts/arialbd.ttf",
                  "DejaVuSans-Bold.ttf", "Arial.ttf"]
    for c in candidates:
        try:
            return ImageFont.truetype(c, size)
        except OSError:
            pass
    return ImageFont.load_default(size)


def to_rgb(im):
    """Flatten any transparency onto white: the store rejects alpha channels."""
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        flat = Image.new("RGB", im.size, (255, 255, 255))
        flat.paste(im, mask=im.getchannel("A"))
        return flat
    return im.convert("RGB")


def parse_box(s):
    v = [int(float(p)) for p in str(s).replace(" ", "").split(",")]
    if len(v) != 4:
        raise argparse.ArgumentTypeError("box must be x,y,w,h")
    return v


def redact(im, blurs, boxes):
    for x, y, w, h in blurs:
        region = im.crop((x, y, x + w, y + h))
        # pixelate then blur: unreadable even for large text
        small = region.resize((max(1, w // 12), max(1, h // 12)), Image.BILINEAR)
        region = small.resize((w, h), Image.NEAREST).filter(ImageFilter.GaussianBlur(6))
        im.paste(region, (x, y))
    d = ImageDraw.Draw(im)
    for x, y, w, h in boxes:
        d.rectangle((x, y, x + w - 1, y + h - 1), fill=(200, 200, 200))
    return im


def highlight(im, boxes, size):
    if not boxes:
        return im
    d = ImageDraw.Draw(im)
    # scale the stroke so it stays ~4 px thick in the final 1280x800 image
    w = max(3, round(4 * max(im.width / size[0], im.height / size[1]) * 0.8))
    for x, y, bw, bh in boxes:
        d.rounded_rectangle((x, y, x + bw - 1, y + bh - 1), radius=w * 2,
                            outline=(230, 30, 30), width=w)
    return im


def compose(src, caption=None, crop=None, blurs=(), boxes=(), size=(1280, 800), marks=()):
    W, H = size
    im = to_rgb(Image.open(src))
    im = redact(im, blurs, boxes)
    im = highlight(im, marks, size)
    if crop:
        x, y, w, h = crop
        im = im.crop((x, y, x + w, y + h))

    canvas = Image.new("RGB", (W, H), BG)
    top = 0
    if caption:
        bar = round(H * 0.11)
        d = ImageDraw.Draw(canvas)
        d.rectangle((0, 0, W, bar), fill=BRAND)
        f = font(round(bar * 0.45))
        tw = d.textlength(caption, font=f)
        d.text(((W - tw) / 2, bar / 2), caption, font=f, fill="white", anchor="lm")
        top = bar

    margin = round(W * 0.025) if caption else 0
    aw, ah = W - 2 * margin, H - top - 2 * margin
    scale = min(aw / im.width, ah / im.height)
    if scale > 1:
        print(f"  note: {Path(src).name} is upscaled x{scale:.2f}; a larger capture looks sharper",
              file=sys.stderr)
    nw, nh = round(im.width * scale), round(im.height * scale)
    im = im.resize((nw, nh), Image.LANCZOS)
    x, y = (W - nw) // 2, top + margin + (ah - nh) // 2
    if margin:  # subtle shadow so the capture stands out from the padding
        sh = Image.new("RGB", (nw, nh), (205, 210, 220))
        canvas.paste(sh, (x + 3, y + 3))
    canvas.paste(im, (x, y))
    return canvas


def grid(src, out):
    im = to_rgb(Image.open(src))
    d = ImageDraw.Draw(im)
    f = font(14, bold=False)
    for gx in range(0, im.width, 100):
        d.line((gx, 0, gx, im.height), fill=(255, 0, 0), width=1)
        d.text((gx + 2, 2), str(gx), font=f, fill=(255, 0, 0))
    for gy in range(0, im.height, 100):
        d.line((0, gy, im.width, gy), fill=(255, 0, 0), width=1)
        d.text((2, gy + 2), str(gy), font=f, fill=(255, 0, 0))
    im.save(out)
    print("grid copy:", out)


def promo(out):
    W, H = 440, 280
    im = Image.new("RGB", (W, H), BRAND)
    icon = Image.open(ROOT / "icons" / "icon128.png").convert("RGBA")
    d = ImageDraw.Draw(im)
    d.rounded_rectangle(((W - 152) // 2, 22, (W + 152) // 2, 174), radius=32, fill=(255, 255, 255))
    im.paste(icon, ((W - 128) // 2, 34), icon)
    for text, size, y in (("PDF Downloader", 30, 196), ("for VK Topics", 20, 236)):
        f = font(size)
        d.text(((W - d.textlength(text, font=f)) / 2, y), text, font=f, fill="white", anchor="lm")
    im.save(out, optimize=True)
    return out


def check(path, size):
    im = Image.open(path)
    ok = im.size == size and im.mode == "RGB"
    print(f"  {'OK ' if ok else 'BAD'} {path.relative_to(ROOT) if path.is_relative_to(ROOT) else path}"
          f"  {im.size[0]}x{im.size[1]} {im.mode}")
    return ok


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("images", nargs="*", help="raw captures")
    ap.add_argument("--spec", help="JSON file with per-image settings")
    ap.add_argument("--caption", action="append", default=[], help="caption, once per image, in order")
    ap.add_argument("--blur", action="append", type=parse_box, default=[], help="x,y,w,h (all images)")
    ap.add_argument("--box", action="append", type=parse_box, default=[], help="x,y,w,h solid cover")
    ap.add_argument("--highlight", action="append", type=parse_box, default=[],
                    help="x,y,w,h red frame (all images)")
    ap.add_argument("--crop", type=parse_box, help="x,y,w,h (all images)")
    ap.add_argument("--small", action="store_true", help="640x400 instead of 1280x800")
    ap.add_argument("--jpeg", action="store_true", help="write JPEG instead of PNG")
    ap.add_argument("--out", default=str(OUT_DIR), help="output folder")
    ap.add_argument("--grid", action="store_true", help="only write a coordinate-grid copy of each image")
    ap.add_argument("--promo", action="store_true", help="also write the 440x280 small promo tile")
    a = ap.parse_args()

    out = Path(a.out).expanduser()
    out.mkdir(parents=True, exist_ok=True)
    size = (640, 400) if a.small else (1280, 800)

    if a.grid:
        for p in a.images:
            grid(p, out / f"{Path(p).stem}-grid.png")
        return

    jobs = []
    if a.spec:
        base = Path(a.spec).resolve().parent
        for e in json.loads(Path(a.spec).read_text()):
            src = Path(e["src"]).expanduser()
            jobs.append(dict(src=src if src.is_absolute() else base / src, caption=e.get("caption"),
                             crop=e.get("crop"), blurs=e.get("blur", []), boxes=e.get("box", []),
                             marks=e.get("highlight", [])))
    for i, p in enumerate(a.images):
        jobs.append(dict(src=Path(p).expanduser(), caption=a.caption[i] if i < len(a.caption) else None,
                         crop=a.crop, blurs=a.blur, boxes=a.box, marks=a.highlight))
    if len(jobs) > 5:
        sys.exit("The store accepts at most 5 screenshots.")
    if not jobs and not a.promo:
        ap.print_help()
        return

    ok = True
    ext = "jpg" if a.jpeg else "png"
    for n, j in enumerate(jobs, 1):
        img = compose(j["src"], j["caption"], j["crop"], j["blurs"], j["boxes"], size, j["marks"])
        dest = out / f"screenshot-{n}.{ext}"
        img.save(dest, quality=92) if a.jpeg else img.save(dest, optimize=True)
        ok &= check(dest, size)
    if a.promo:
        ok &= check(promo(out.parent / "small-promo-440x280.png"), (440, 280))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
