"""Overlay a rendered page on a reference export: reference = red, render = cyan, agreement = dark.
usage: python3 -I overlay.py <render.png> <reference.png> <out.png> [crop x0 y0 x1 y1 in 1x px]"""
import sys
from PIL import Image, ImageChops, ImageStat
a = Image.open(sys.argv[1]).convert("L"); b = Image.open(sys.argv[2]).convert("L")
if a.size != b.size: a = a.resize(b.size)
out = Image.merge("RGB", (a, b, b))  # where only the reference has ink -> red; only render -> cyan
if len(sys.argv) > 4:
    x0, y0, x1, y1 = (int(float(v) * 2) for v in sys.argv[4:8]); out = out.crop((x0, y0, x1, y1))
out.save(sys.argv[3])
print("mean abs diff", round(ImageStat.Stat(ImageChops.difference(a, b)).mean[0], 2))
