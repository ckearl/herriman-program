"""Compare text-line positions (ink tops) between a render and a reference, per column.
usage: python3 -I lines.py <render.png> <reference.png> <x0> <x1> [ymin ymax]   (1x px)"""
import sys
from PIL import Image
def lines(path, x0, x1, ymin, ymax):
    im = Image.open(path).convert("L"); px = im.load(); out = []; start = None
    for y in range(int(ymin * 2), int(ymax * 2)):
        has = any(px[x, y] < 150 for x in range(int(x0 * 2), int(x1 * 2)))
        if has and start is None: start = y
        if not has and start is not None: out.append((start / 2, y / 2)); start = None
    return out
x0, x1 = float(sys.argv[3]), float(sys.argv[4]); ymin, ymax = (float(sys.argv[5]), float(sys.argv[6])) if len(sys.argv) > 6 else (30, 800)
a = lines(sys.argv[1], x0, x1, ymin, ymax); b = lines(sys.argv[2], x0, x1, ymin, ymax)
print(f"render {len(a)} lines, reference {len(b)} lines")
for i in range(max(len(a), len(b))):
    ra = a[i] if i < len(a) else None; rb = b[i] if i < len(b) else None
    d = f"{ra[0] - rb[0]:+.1f}" if ra and rb else ""
    print(f"{i:2d} render {str(ra):16s} ref {str(rb):16s} dTop {d}")
