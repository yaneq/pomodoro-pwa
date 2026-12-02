"""Render the app icons: five stadium rings in a red->yellow run scheme."""
import colorsys
from PIL import Image, ImageDraw
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "icons"
REF_H = [3.947, 15.19, 25.30, 34.49, 43.57]
REF_S = [0.8085, 0.8404, 0.8925, 0.9330, 0.9655]
COLS = []
for i in range(5):
    l = 0.54 + (0.73 - 0.54) * i / 4
    r, g, b = colorsys.hls_to_rgb(REF_H[i] / 360, l, REF_S[i])
    COLS.append((round(r * 255), round(g * 255), round(b * 255)))

def render(size, content=0.80, ss=4):
    S = size * ss
    im = Image.new("RGB", (S, S), (0, 0, 0))
    d = ImageDraw.Draw(im)
    H = S * content                      # outer height
    u = H / 12.0                         # outer ring: 10u wide, 12u tall
    stroke = u * 14 / 17
    cx = cy = S / 2
    for i in range(4, -1, -1):
        r = u * (i + 1)
        h = 12 * u - 2 * u * (4 - i)
        box = [cx - r, cy - h / 2, cx + r, cy + h / 2]
        d.rounded_rectangle(box, radius=r, fill=COLS[i])
        if i > 0:
            s = u * 14 / 17
            ir = r - s
            d.rounded_rectangle([cx - ir, cy - h / 2 + s, cx + ir, cy + h / 2 - s], radius=ir, fill=(0, 0, 0))
    return im.resize((size, size), Image.LANCZOS)

# draw order: paint outer ring first, punch its hole, then inner ones on top
render(512, 0.82).save(OUT / "icon-512.png")
render(192, 0.82).save(OUT / "icon-192.png")
render(512, 0.58).save(OUT / "icon-maskable-512.png")
render(180, 0.80).save(OUT / "apple-touch-icon.png")
render(32, 0.90).save(OUT / "favicon-32.png")
print("ok")
