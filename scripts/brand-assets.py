"""Builds every logo asset in public/img from brand/logo-approved.png (the approved artwork).
Run: python3 scripts/brand-assets.py   (needs Pillow and numpy)"""
import numpy as np
from PIL import Image, ImageDraw, ImageFont

SRC = "brand/logo-approved.png"
BG = np.array([1, 18, 16], float)      # the artwork's flat background
APP_BG = (17, 24, 22)                   # --bg in styles.css
OUT = "public/img/"

def to_alpha(rgb):
    """Colour-to-alpha against the artwork background: soft glows stay soft."""
    a = np.zeros(rgb.shape[:2])
    for ch in range(3):
        c, b = rgb[..., ch], BG[ch]
        up = np.where(c > b, (c - b) / (255 - b), 0)
        a = np.maximum(a, up)   # darker-than-background pixels are background noise
    a = np.clip((a - 0.04) / 0.96, 0, 1)   # drop the background's faint noise
    safe = np.where(a > 0, a, 1)[..., None]
    col = np.clip((np.maximum(rgb, BG) - BG) / safe + BG, 0, 255)
    return np.dstack([col, a * 255]).astype(np.uint8)

src = np.asarray(Image.open(SRC).convert("RGB"), float)
full = Image.fromarray(to_alpha(src), "RGBA")

# Home logo: the whole ticket, trimmed to its outline.
logo = full.crop((44, 48, 1492, 976))
logo.resize((820, round(820 * logo.height / logo.width)), Image.LANCZOS).save(OUT + "logo.webp", quality=84, alpha_quality=100, method=6)

# The symbol (spotlight, green, film-strip flag): no wordmark, no ticket.
sym_px = np.asarray(full).copy()
sym_px[330:, :160, 3] = 0               # the ticket's left notch, not part of the symbol
sym = Image.fromarray(sym_px, "RGBA").crop((86, 66, 1160, 700))
def square(img, size, pad, bg=None):
    side = round(max(img.width, img.height) * (1 + pad))
    canvas = Image.new("RGBA", (side, side), bg + (255,) if bg else (0, 0, 0, 0))
    canvas.alpha_composite(img, ((side - img.width) // 2, (side - img.height) // 2))
    return canvas.resize((size, size), Image.LANCZOS)
# Tight symbol for tiny sizes (flag, pin and hole; the spotlight cone would turn to mush).
tight = full.crop((350, 120, 1160, 700))

square(sym, 512, 0.06, APP_BG).convert("RGB").save(OUT + "icon-512.png", optimize=True)
square(sym, 192, 0.10, APP_BG).convert("RGB").save(OUT + "icon-192.png", optimize=True)
square(sym, 180, 0.10, APP_BG).convert("RGB").save(OUT + "apple-touch-icon.png", optimize=True)
# Maskable: the symbol inside the central safe zone.
square(sym, 512, 0.45, APP_BG).convert("RGB").save(OUT + "icon-maskable-512.png", optimize=True)
square(tight, 48, 0.04, APP_BG).convert("RGB").save(OUT + "favicon-48.png", optimize=True)
square(tight, 160, 0.02).save(OUT + "mark.webp", quality=90, method=6)   # header mark and share cards

# Link preview (1200x630): the ticket on the app background.
og = Image.new("RGBA", (1200, 630), APP_BG + (255,))
w = 900; h = round(w * logo.height / logo.width)
og.alpha_composite(logo.resize((w, h), Image.LANCZOS), ((1200 - w) // 2, (630 - h) // 2))
og.convert("RGB").save(OUT + "og.jpg", quality=84, optimize=True, progressive=True)
# Wordmark alone (share-card header).
word = full.crop((190, 690, 1346, 905))
word.resize((560, round(560 * word.height / word.width)), Image.LANCZOS).save(OUT + "wordmark.webp", quality=88, alpha_quality=80, method=6)
print("done")
