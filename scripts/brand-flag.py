"""Makes brand/logo-symbol-film.png from the approved symbol: the 6° comes off the flag,
which becomes a plain piece of gold film: its sprocket holes stay, the middle is one even gold finish.
Run before scripts/brand-assets.py: python3 scripts/brand-flag.py"""
import numpy as np
from PIL import Image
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
        # Clean gold anywhere in the band (including round the glyph), away from any edge.
        if p[0] > 150 and src[y - 4:y + 5, x - 4:x + 5, 0].min() > 150:
            P.append((x, y)); C.append(p)
P = np.array(P, float); C = np.array(C)
def basis(x, y):
    u, v = (x - 1180) / 150, (y - 110) / 90
    return np.stack([np.ones_like(u), u, v, u*u, u*v, v*v, u**3, u*u*v, u*v*v, v**3], -1)
coef = np.linalg.lstsq(basis(P[:, 0], P[:, 1]), C, rcond=None)[0]
out = src.copy()
# Replace only the glyph (pixels darker than the gold around them, plus a small halo), clear of
# the hole rows. The fill is the fitted shading corrected by the smoothed difference between the
# fit and the clean gold nearby, so it meets the surrounding metal without a visible patch.
from PIL import ImageFilter
H_, W_ = src.shape[:2]  # full size; blurs below run on the flag crop only
fit = np.zeros_like(src); band = np.zeros((H_, W_), bool)
for x in xs:
    if 1100 <= x <= 1315:
        ys = np.arange(top[x] + 31, bot[x] - 29)
        fit[ys, x] = np.clip(basis(np.full(len(ys), x, float), ys.astype(float)) @ coef, 0, 255)
        band[ys, x] = True
glyph = band & (src.mean(2) < fit.mean(2) - 12)
grow = lambda m, k: np.asarray(Image.fromarray(m.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(k)), float) > 0
glyph = grow(glyph, 7) & band
clean = band & ~grow(glyph, 5)
def blur(a, r):
    """Separable Gaussian blur (sigma r) of a float array."""
    t = np.arange(-3 * int(r), 3 * int(r) + 1); g = np.exp(-t * t / (2 * r * r)); g /= g.sum()
    a = np.apply_along_axis(lambda v: np.convolve(v, g, "same"), 0, a)
    return np.apply_along_axis(lambda v: np.convolve(v, g, "same"), 1, a)
res = np.zeros_like(src)
Y, X = slice(0, 240), slice(1060, 1340)
den = blur(clean[Y, X].astype(float), 14)
for ch in range(3):
    num = blur(np.where(clean[Y, X], src[Y, X, ch] - fit[Y, X, ch], 0), 14)
    res[Y, X, ch] = np.where(den > 1e-3, num / np.maximum(den, 1e-3), 0)
fill = np.clip(fit + res, 0, 255)
k = np.zeros(glyph.shape); k[Y, X] = blur(glyph[Y, X].astype(float), 1.2)
k = (k * band)[..., None]
out = src * (1 - k) + fill * k
Image.fromarray(out.astype(np.uint8)).save("brand/logo-symbol-film.png")
