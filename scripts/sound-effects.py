"""Builds public/sfx/*.mp3: short, original cinematic cues synthesised from scratch (no samples,
no third-party audio). Run: python3 scripts/sound-effects.py   (needs numpy and ffmpeg)."""
import os, subprocess, tempfile, wave
import numpy as np

SR = 44100
rng = np.random.default_rng(6)

def t(d): return np.arange(int(SR * d)) / SR
def env(d, a=0.005, r=None, curve=4.0):
    x = t(d); e = np.minimum(1, x / a) if a else np.ones_like(x)
    return e * np.exp(-curve * x / (r or d))
def tone(f, d, a=0.005, curve=4.0, harm=((1, 1),), vib=0.0):
    x = t(d); ph = 2 * np.pi * f * x + (vib * np.sin(2 * np.pi * 5.5 * x) if vib else 0)
    return sum(g * np.sin(k * ph) for k, g in harm) * env(d, a, curve=curve)
def noise(d, curve=30.0, hp=0.0):
    n = rng.standard_normal(int(SR * d))
    if hp: n = n - np.convolve(n, np.ones(int(hp)) / int(hp), "same")
    return n * env(d, 0.0005, curve=curve)
def at(buf, sig, sec, g=1.0):
    i = int(sec * SR); end = min(len(buf), i + len(sig)); buf[i:end] += g * sig[: end - i]; return buf
def lowpass(x, k): return np.convolve(x, np.ones(k) / k, "same")
def reverb(x, mix=0.25, length=0.9):
    ir = rng.standard_normal(int(SR * length)) * np.exp(-6 * t(length) / length)
    ir = lowpass(ir, 6); wet = np.convolve(x, ir)[: len(x)]
    wet /= (np.abs(wet).max() or 1)
    return (1 - mix) * x + mix * wet * np.abs(x).max()
BRASS = ((1, 1), (2, .55), (3, .35), (4, .2), (5, .1))
BELL = ((1, 1), (2.76, .4), (5.4, .2), (8.9, .08))
def brass(f, d, g=1): 
    x = tone(f, d, a=0.06, curve=2.2, harm=BRASS, vib=0.004 * f / 100); return lowpass(x, 3) * g

def connect():   # projector-gate click and a bright pluck: a link snaps into place
    b = np.zeros(int(SR * .32)); at(b, noise(.03, 120, 4), 0, .35)
    at(b, tone(1318.5, .25, curve=7, harm=((1, 1), (2, .25))), .008, .5); at(b, tone(1975.5, .18, curve=9), .03, .22)
    return b
def target():    # clapperboard clack, then a rising shimmer
    b = np.zeros(int(SR * .9)); at(b, noise(.05, 70, 3), 0, .7); at(b, noise(.04, 90, 3), .045, .45)
    for i, f in enumerate([784, 988, 1175, 1568]): at(b, tone(f, .5, curve=5, harm=BELL), .07 + i * .055, .28)
    return reverb(b, .3)
def under():     # brass swell on a bright major arpeggio
    b = np.zeros(int(SR * 1.5))
    for i, f in enumerate([392, 494, 587, 784]): at(b, brass(f, 1.1 - i * .1), i * .09, .3)
    at(b, tone(1568, .8, a=.02, curve=3, harm=BELL), .36, .18)
    return reverb(b, .3, 1.2)
def par():       # a warm, settled two-chord nod
    b = np.zeros(int(SR * 1.0))
    for f in (330, 415, 494): at(b, brass(f, .4, .26), 0)
    for f in (370, 440, 554): at(b, brass(f, .6, .26), .2)
    return reverb(b, .25)
def over():      # a soft, low descending sigh: no buzzer
    b = np.zeros(int(SR * 1.0))
    at(b, tone(311, .45, a=.02, curve=3, harm=((1, 1), (2, .3))), 0, .4); at(b, tone(262, .6, a=.02, curve=3, harm=((1, 1), (2, .3))), .22, .4)
    return reverb(lowpass(b, 4), .25)
def round_():    # timpani hit and a short cinematic fanfare
    b = np.zeros(int(SR * 2.1))
    x = t(.9); timp = np.sin(2 * np.pi * (98 - 18 * x) * x) * np.exp(-4 * x)
    at(b, timp, 0, .7); at(b, noise(.08, 40, 2), 0, .18)
    for i, f in enumerate([392, 523, 659]): at(b, brass(f, .28), .12 + i * .14, .28)
    for f in (523, 659, 784, 1047): at(b, brass(f, 1.4), .56, .2)
    at(b, timp, .56, .45)
    return reverb(b, .3, 1.4)
def achievement(): # bright chime cascade with a sparkle tail
    b = np.zeros(int(SR * 1.3))
    for i, f in enumerate([1047, 1319, 1568, 2093]): at(b, tone(f, .9, curve=4, harm=BELL), i * .07, .28)
    for i in range(10): at(b, tone(float(rng.uniform(2600, 4200)), .2, curve=8), .3 + i * .05, .05)
    return reverb(b, .35, 1.2)

out = os.path.join(os.path.dirname(__file__), "..", "public", "sfx")
os.makedirs(out, exist_ok=True)
for name, fn in dict(connect=connect, target=target, under=under, par=par, over=over, round=round_, achievement=achievement).items():
    x = fn(); fade = int(.02 * SR); x[-fade:] *= np.linspace(1, 0, fade)
    x = x / np.abs(x).max() * 0.7
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        w = wave.open(f.name, "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((x * 32767).astype("<i2").tobytes()); w.close()
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f.name, "-ac", "1", "-ar", "44100", "-b:a", "64k", os.path.join(out, name + ".mp3")], check=True)
        os.unlink(f.name)
print("ok")
