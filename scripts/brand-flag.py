"""Makes brand/logo-symbol-film.png from the approved symbol: the 6° comes off the flag,
which becomes a single frame of film (sprocket holes kept, a recessed frame window added).
Run before scripts/brand-assets.py: python3 scripts/brand-flag.py"""
import numpy as np
from PIL import Image, ImageDraw
src = np.asarray(Image.open("brand/logo-symbol.png").convert("RGB")).astype(float)
X0, X1 = 1036, 1326
top = {}; bot = {}
for x in range(X0, X1):
    g = np.where(src[10:215, x, 0] > 110)[0] + 10
    if len(g): top[x], bot[x] = g[0], g[-1]
xs = [x for x in range(X0, X1) if x in top and bot[x] - top[x] > 140]
# Fit the metallic shading from clean interior gold (the band between the hole rows).
P, C = [], []
for x in xs:
    for y in range(top[x] + 31, bot[x] - 30):
        p = src[y, x]
        if p[0] > 150 and not (1120 <= x <= 1300):
            P.append((x, y)); C.append(p)
P = np.array(P, float); C = np.array(C)
def basis(x, y):
    u, v = (x - 1180) / 150, (y - 110) / 90
    return np.stack([np.ones_like(u), u, v, u*u, u*v, v*v, u**3, u*u*v, u*v*v, v**3], -1)
coef = np.linalg.lstsq(basis(P[:, 0], P[:, 1]), C, rcond=None)[0]
out = src.copy()
for x in xs:
    if 1118 <= x <= 1305:
        ys = np.arange(top[x] + 29, bot[x] - 28)
        out[ys, x] = np.clip(basis(np.full(len(ys), x, float), ys.astype(float)) @ coef, 0, 255)
# One film frame: a recessed window between the hole rows, following the flag's wave.
FX0, FX1, M, R, S = 1074, 1294, 38, 12, 4
H = 120
mask = Image.new("L", ((FX1 - FX0) * S, H * S), 0)
d = ImageDraw.Draw(mask)
d.rounded_rectangle((0, 0, (FX1 - FX0) * S - 1, H * S - 1), R * S, fill=255)
inner = Image.new("L", mask.size, 0)
ImageDraw.Draw(inner).rounded_rectangle((3 * S, 3 * S, (FX1 - FX0 - 3) * S - 1, (H - 3) * S - 1), (R - 3) * S, fill=255)
mask = np.asarray(mask.resize((FX1 - FX0, H), Image.LANCZOS), float) / 255
inner = np.asarray(inner.resize((FX1 - FX0, H), Image.LANCZOS), float) / 255
dark = np.array([0, 11, 13], float)
for i, x in enumerate(range(FX0, FX1)):
    y0, y1 = top[x] + M, bot[x] - M
    for yi in range(int(y0) - 1, int(y1) + 2):
        j = (yi - y0) / (y1 - y0) * (H - 1)
        if j < 0 or j > H - 1: continue
        j0 = int(j); f = j - j0; j1 = min(j0 + 1, H - 1)
        m = mask[j0, i] * (1 - f) + mask[j1, i] * f
        n = inner[j0, i] * (1 - f) + inner[j1, i] * f
        base = out[yi, x]
        fill = base * np.array([0.74, 0.70, 0.62])
        out[yi, x] = base * (1 - m) + dark * (m - n) + fill * n
Image.fromarray(out.astype(np.uint8)).save("brand/logo-symbol-film.png")
