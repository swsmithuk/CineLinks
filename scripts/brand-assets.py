"""Builds every logo asset in public/img from brand/logo-symbol.png (the approved
infinity film-strip symbol) and the Outfit font for the wordmark.
Run: python3 scripts/brand-assets.py   (needs Pillow, numpy, fonttools, brotli)"""
import io
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont

SRC = "brand/logo-symbol-film.png"   # made by scripts/brand-flag.py
BG = np.array([0, 11, 13], float)       # the artwork's flat background
APP_BG = (22, 31, 27)                   # --bg in styles.css
GOLD, MINT = (230, 194, 122), (111, 211, 163)   # --brand-gold (wordmark), --brand-green (tagline)
OUT = "public/img/"

def to_alpha(rgb):
    """Colour-to-alpha against the artwork background, dropping its faint noise."""
    a = np.zeros(rgb.shape[:2])
    for ch in range(3):
        c, b = rgb[..., ch], BG[ch]
        a = np.maximum(a, np.where(c > b, (c - b) / (255 - b), 0))
    a = np.clip((a - 0.04) / 0.96, 0, 1)
    safe = np.where(a > 0, a, 1)[..., None]
    col = np.clip((np.maximum(rgb, BG) - BG) / safe + BG, 0, 255)
    return np.dstack([col, a * 255]).astype(np.uint8)

src = np.asarray(Image.open(SRC).convert("RGB"), float)
sym = Image.fromarray(to_alpha(src), "RGBA").crop((232, 6, 1404, 864))   # symbol plus a small margin

def fit(img, w):
    return img.resize((w, round(w * img.height / img.width)), Image.LANCZOS)
def square(img, size, pad, bg=None):
    side = round(max(img.width, img.height) * (1 + pad))
    canvas = Image.new("RGBA", (side, side), bg + (255,) if bg else (0, 0, 0, 0))
    canvas.alpha_composite(img, ((side - img.width) // 2, (side - img.height) // 2))
    return canvas.resize((size, size), Image.LANCZOS)

# Home symbol (drawn at up to ~300 CSS px wide).
fit(sym, 640).save(OUT + "logo.webp", quality=86, alpha_quality=100, method=6)
# App icons, favicon, header mark: the symbol alone.
square(sym, 512, 0.10, APP_BG).convert("RGB").save(OUT + "icon-512.png", optimize=True)
square(sym, 192, 0.10, APP_BG).convert("RGB").save(OUT + "icon-192.png", optimize=True)
square(sym, 180, 0.10, APP_BG).convert("RGB").save(OUT + "apple-touch-icon.png", optimize=True)
square(sym, 512, 0.45, APP_BG).convert("RGB").save(OUT + "icon-maskable-512.png", optimize=True)
square(sym, 48, 0.02, APP_BG).convert("RGB").save(OUT + "favicon-48.png", optimize=True)
# Header mark: a touch less bright and saturated, to sit with the app's muted palette.
def muted(img, sat=0.82, val=0.9):
    a = np.asarray(img, float); rgb = a[..., :3]
    grey = rgb.mean(-1, keepdims=True)
    rgb = (grey + (rgb - grey) * sat) * val
    return Image.fromarray(np.dstack([np.clip(rgb, 0, 255), a[..., 3:]]).astype(np.uint8), "RGBA")
muted(square(sym, 160, 0.02)).save(OUT + "mark.webp", quality=90, method=6)

# Wordmark in Outfit, all champagne gold, the 6° a little larger.
f = TTFont("public/fonts/outfit-latin.woff2"); f.flavor = None
ttf = io.BytesIO(); f.save(ttf)
def font(size, weight):
    ttf.seek(0); ft = ImageFont.truetype(io.BytesIO(ttf.getvalue()), size)
    ft.set_variation_by_axes([weight]); return ft
def runs(parts, size, weight=600):
    """Text runs on one baseline; a part may carry a size scale: (text, colour[, scale])."""
    fts = [font(round(size * (p[2] if len(p) > 2 else 1)), weight) for p in parts]
    asc = max(f.getmetrics()[0] for f in fts); desc = max(f.getmetrics()[1] for f in fts)
    w = sum(f.getlength(p[0]) for f, p in zip(fts, parts))
    im = Image.new("RGBA", (int(w) + 4, asc + desc), (0, 0, 0, 0)); d = ImageDraw.Draw(im); x = 2
    for f, p in zip(fts, parts):
        d.text((x, asc), p[0], font=f, fill=p[1], anchor="ls"); x += f.getlength(p[0])
    return im.crop(im.getbbox())
WORD = [("6°", GOLD, 1.16), (" TO THE PIN", GOLD)]   # as on the home screen
runs(WORD, 160).save(OUT + "wordmark.webp", quality=90, alpha_quality=100, method=6)

# Link preview (1200x630): symbol, wordmark, tagline.
og = Image.new("RGBA", (1200, 630), APP_BG + (255,))
s, wm = fit(sym, 400), runs(WORD, 84)
tg = runs([("Connect the stars. Beat the par.", MINT)], 40, 600)
y = (630 - (s.height + 26 + wm.height + 24 + tg.height)) // 2
for im, gap in ((s, 26), (wm, 24), (tg, 0)):
    og.alpha_composite(im, ((1200 - im.width) // 2, y)); y += im.height + gap
og.convert("RGB").save(OUT + "og.jpg", quality=86, optimize=True, progressive=True)
print("done")
