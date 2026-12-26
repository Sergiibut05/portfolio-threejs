"""
Draws the loose curls (one-line spirals) of the pictorial trees into the leaf
atlas: 6 x 5 cells of 128 px, the 24 brush strokes in the four bottom rows and
6 curls in the top one (cells 24-29 of PictorialTrees.js). Only the top row is
redrawn, so it can be run again after changing CURLS.

  python3 tools/leaf-curls.py static/texture/foliage/hojas-pinceladas-ovillos.webp
"""
import math, sys
from PIL import Image, ImageDraw

CELL, SS = 128, 4
# turns, squash (h/w), lean (rad), tail (how far the outer end runs loose), mirror
CURLS = [
    (2.35, 0.90, -0.15, 0.26, False),
    (2.05, 0.82, 0.25, 0.20, True),
    (2.60, 0.95, 0.60, 0.16, False),
    (1.85, 0.88, -0.45, 0.30, True),
    (2.25, 0.78, 0.05, 0.12, False),
    (2.45, 1.00, 1.10, 0.24, True),
]
WIDTH = 0.088      # of the cell: thin enough to read as a line, thick enough for the mips


def curl(turns, squash, lean, tail, mirror, seed):
    n = CELL * SS
    im = Image.new('L', (n, n), 0)
    d = ImageDraw.Draw(im)
    pts = []
    total = turns * 2 * math.pi
    for i in range(700):
        u = i / 699                                  # 0 centre, 1 outer end
        a = u * total
        r = 0.045 + 0.345 * u ** 0.92
        # a hand never closes the same circle twice: slightly square, wobbly
        r *= 1 + 0.045 * math.cos(4 * a + seed) + 0.035 * math.sin(1.7 * a + seed * 2.1)
        x, y = r * math.cos(a), r * squash * math.sin(a)
        pts.append((x, y))
    # the loose end leaves along the tangent instead of finishing the turn
    (x0, y0), (x1, y1) = pts[-8], pts[-1]
    l = math.hypot(x1 - x0, y1 - y0)
    for i in range(1, 160):
        s = tail * i / 159
        pts.append((x1 + (x1 - x0) / l * s, y1 + (y1 - y0) / l * s))
    out = []
    for x, y in pts:
        x, y = x * math.cos(lean) - y * math.sin(lean), x * math.sin(lean) + y * math.cos(lean)
        out.append((-x if mirror else x, y))
    # fit the cell, with a margin so the neighbours never bleed in
    xs, ys = [p[0] for p in out], [p[1] for p in out]
    k = (0.90 - WIDTH) / max(max(xs) - min(xs), max(ys) - min(ys))
    cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    for i, (x, y) in enumerate(out):
        u = i / (len(out) - 1)
        w = WIDTH * (1 + 0.14 * math.sin(u * 9 + seed)) * (0.72 + 0.28 * min(1, (1 - u) * 9)) / 2
        px, py = (0.5 + (x - cx) * k) * n, (0.5 + (y - cy) * k) * n
        d.ellipse((px - w * n, py - w * n, px + w * n, py + w * n), fill=255)
    return im.resize((CELL, CELL), Image.LANCZOS)


path = sys.argv[1]
atlas = Image.open(path).convert('L')
assert atlas.size == (6 * CELL, 5 * CELL), atlas.size
atlas.paste(0, (0, 0, 6 * CELL, CELL))
for i, c in enumerate(CURLS):
    atlas.paste(curl(*c, seed=i * 1.9 + 0.4), (i * CELL, 0))
# 16 greys are plenty for a coverage mask cut at 0.5, and half the file. Saved
# as RGB: Safari's WebGPU uploads a palette PNG as black.
atlas.quantize(16).convert('RGB').save(path, lossless=True, quality=100, method=6)
