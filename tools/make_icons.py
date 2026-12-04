"""Regenerate icons/icon{16,32,48,128}.png  —  run: python3 tools/make_icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
BLUE, WHITE, RED = (42, 111, 219, 255), (255, 255, 255, 255), (214, 64, 52, 255)

def draw(size):
    S = 512  # draw big, then downscale for smooth edges
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((16, 16, S - 16, S - 16), radius=110, fill=BLUE)
    # page with folded corner
    x0, y0, x1, y1, fold = 128, 78, 384, 434, 78
    d.polygon([(x0, y0), (x1 - fold, y0), (x1, y0 + fold), (x1, y1), (x0, y1)], fill=WHITE)
    d.polygon([(x1 - fold, y0), (x1 - fold, y0 + fold), (x1, y0 + fold)], fill=(190, 208, 240, 255))
    # download arrow
    cx = S // 2
    d.rectangle((cx - 30, 150, cx + 30, 280), fill=RED)
    d.polygon([(cx - 85, 270), (cx + 85, 270), (cx, 360)], fill=RED)
    d.rectangle((cx - 95, 378, cx + 95, 400), fill=RED)
    return im.resize((size, size), Image.LANCZOS)

OUT.mkdir(exist_ok=True)
for s in (16, 32, 48, 128):
    draw(s).save(OUT / f"icon{s}.png")
print("icons written to", OUT)
