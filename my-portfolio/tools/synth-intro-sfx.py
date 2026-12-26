"""
The three sounds of the entry animation (src/Experience/Intro), synthesised.

    python3 tools/synth-intro-sfx.py        # numpy + scipy; writes audio-source/sfx/intro/*.wav
    node tools/transcode-sfx.mjs            # and from there to static/sounds/intro

  fly    the disc going once around the name: mostly air, a breath of a
         whistle in it, fluttering with the spin and panned with the picture
  catch  the same whistle coming in, and the dog's jaws closing on it 0.5 s
         later; then the vine's leaves shivering
  throw  a swell while the disc grows to fill the screen, and a soft airy
         opening as the rings run out

The times are introScene.js's own. If they change there, change them here.
"""
import os
import numpy as np
from scipy.signal import butter, sosfilt, sosfiltfilt, fftconvolve
from scipy.io import wavfile

SR = 48000
OUT = os.path.join(os.path.dirname(__file__), '..', 'audio-source', 'sfx', 'intro')
FLY_FROM, FLY_TO, OUT_OF_FRAME = 0.30, 1.72, 0.34
INBOUND = 0.50
COVERED, OPENED = 0.46, 1.14
rng = np.random.default_rng(11)
TAU = 2 * np.pi


def time(seconds): return np.arange(int(seconds * SR)) / SR
def smooth(a, b, x):
    x = np.clip((x - a) / (b - a), 0, 1)
    return x * x * (3 - 2 * x)
def band(x, lo, hi, order=2): return sosfiltfilt(butter(order, [lo, hi], 'band', fs=SR, output='sos'), x)
def low(x, f, order=2): return sosfilt(butter(order, f, 'low', fs=SR, output='sos'), x)
def high(x, f, order=2): return sosfilt(butter(order, f, 'high', fs=SR, output='sos'), x)
def db(x): return 10 ** (x / 20)


def air_at(freq, width, n):
    """Noise in a narrow band that follows `freq`: slow noise, moved up to it."""
    a, b = (low(rng.standard_normal(n), width, 3) for _ in range(2))
    phase = TAU * np.cumsum(freq) / SR
    x = a * np.cos(phase) + b * np.sin(phase)
    return x / np.sqrt(np.mean(x ** 2))


def whistle(freq, spin):
    """A thrown disc. Air first; the tone only gives it a pitch to follow."""
    n = len(freq)
    t = np.arange(n) / SR
    flutter = 0.5 + 0.5 * np.sin(TAU * np.cumsum(spin) / SR)
    tone = np.sin(TAU * np.cumsum(freq * (1 + 0.006 * np.sin(TAU * 5.3 * t))) / SR)
    breath = air_at(freq, 90, n)
    body = air_at(freq * 0.42, 260, n)          # the whoosh under it
    hiss = air_at(freq * 2.6, 900, n)
    return (tone * 0.14 + breath * 0.17) * (0.62 + 0.38 * flutter) \
        + body * 0.17 * (0.45 + 0.55 * flutter) + hiss * 0.022


def pan(x, p):
    """Equal power, p = -1..1."""
    a = (np.clip(p, -1, 1) + 1) * np.pi / 4
    return np.stack([x * np.cos(a), x * np.sin(a)], 1)


def room(x, seconds=0.34, wet=0.16):
    """A small soft room, so the three sit in the same place."""
    t = time(seconds)
    ir = np.stack([low(rng.standard_normal(len(t)), 3600) * np.exp(-t * 6.9 / seconds) for _ in range(2)], 1)
    ir[: int(0.007 * SR)] = 0
    ir /= np.sqrt(np.sum(ir ** 2, 0))
    x = np.vstack([x, np.zeros((len(t), 2))])
    return x + wet * np.stack([fftconvolve(x[:, c], ir[:, c])[: len(x)] for c in range(2)], 1)


def save(name, x, peak):
    n = int(0.03 * SR)
    x[-n:] *= np.linspace(1, 0, n)[:, None]
    x = x / np.max(np.abs(x)) * db(peak)
    os.makedirs(OUT, exist_ok=True)
    wavfile.write(os.path.join(OUT, f'{name}.wav'), SR, (x * 32767).astype(np.int16))
    print(f'{name}: {len(x) / SR:.2f} s, pico {peak} dB, RMS {20 * np.log10(np.sqrt(np.mean(x ** 2))):.1f} dB')


def fly():
    t = time(FLY_TO + OUT_OF_FRAME + 0.12)
    k = np.clip((t - FLY_FROM) / (FLY_TO - FLY_FROM), 0, 1)
    k = np.clip(k + 0.05 * np.sin(k * TAU), 0, 1)
    angle = np.pi - 0.34 + k * TAU * 1.07
    x = np.where(t < FLY_FROM, -1.3 + 0.35 * t / FLY_FROM, np.cos(angle))
    # Rises coming towards the middle, falls going away; higher over the top.
    freq = 1130 + 150 * -np.sin(angle) * smooth(0.1, 0.5, t) + 90 * np.sin(angle * 2)
    freq = freq - 190 * smooth(FLY_TO - 0.1, FLY_TO + OUT_OF_FRAME, t)
    level = smooth(0, 0.34, t) * (1 - smooth(FLY_TO - 0.12, FLY_TO + OUT_OF_FRAME, t))
    level = level * (0.82 + 0.18 * -np.sin(angle))
    save('fly', room(pan(low(whistle(freq, 11 + 1.5 * k) * level, 5200), x * 0.55)), -7)


def catch():
    t = time(INBOUND + 0.62)
    u = t - INBOUND
    # In: fast, from the right, rising until it is cut dead by the jaws.
    k = np.clip(t / INBOUND, 0, 1)
    level = k ** 1.7 * (1 - smooth(-0.012, 0.006, u))
    out = pan(low(whistle(980 + 420 * k ** 1.4, np.full(len(t), 13.0)) * level, 5200), 0.75 - 0.6 * k) * 0.72

    def knock(at, gain, pitch, bright):
        """Something small, hard and hollow, with the edge taken off."""
        v = np.maximum(u - at, 0)
        on = (u >= at) * (1 - np.exp(-v / 0.0007))
        x = np.zeros(len(t))
        for f, a, decay in ((560, 1.0, .030), (1130, .62, .021), (1870, .30 * bright, .012), (2960, .13 * bright, .007)):
            x += a * np.sin(TAU * f * pitch * v) * np.exp(-v / decay)
        x += 0.75 * np.sin(TAU * (128 + 70 * np.exp(-v / 0.012)) * v) * np.exp(-v / 0.038)
        x += band(rng.standard_normal(len(t)), 1400, 5200) * np.exp(-v / 0.0035) * 0.30 * bright
        return x * on * gain
    clack = knock(-0.021, 0.30, 1.28, 0.7) + knock(0, 1.0, 1.0, 1.0)
    out += pan(low(clack, 6500), np.full(len(t), 0.10)) * 0.95

    # Leaves: a few dozen tiny brushes, not one hiss.
    rustle = np.zeros(len(t))
    for _ in range(46):
        at = INBOUND + 0.03 + rng.gamma(1.7, 0.075)
        v = np.maximum(t - at, 0)
        rustle += (t >= at) * (v / 0.004) * np.exp(1 - v / 0.004) * rng.uniform(.3, 1) * np.exp(-(at - INBOUND) * 5)
    leaves = [band(rng.standard_normal(len(t)), 2600, 7600) * rustle for _ in range(2)]
    out += np.stack(leaves, 1) * 0.030
    save('catch', room(out, wet=0.15), -4)


def throw():
    t = time(OPENED + 0.55)
    k = np.clip(t / COVERED, 0, 1)
    swell = k ** 1.6 * (1 - smooth(COVERED - 0.03, COVERED + 0.24, t)) + 0.10 * np.exp(-((t - 0.03) / 0.03) ** 2)
    swell = swell * smooth(0, 0.02, t)
    n = len(t)
    freq = 760 + 330 * k ** 1.5
    out = pan(low(whistle(freq, 13 - 5 * k), 4200) * swell, 0.12 * (1 - k)) * 0.8
    rush = air_at(210 + 300 * k ** 2, 170, n) * swell * 0.24
    # It fills the screen: a soft push of air, no drum.
    v = np.maximum(t - COVERED + 0.03, 0)
    push = np.sin(TAU * (62 * v + 34 * 0.05 * (1 - np.exp(-v / 0.05)))) * (1 - np.exp(-v / 0.012)) * np.exp(-v / 0.12) * 0.42
    # And opens: air spreading to both sides, getting lighter.
    opening = smooth(COVERED - 0.04, COVERED + 0.22, t) * (1 - smooth(COVERED + 0.22, OPENED + 0.45, t))
    q = np.clip((t - COVERED) / (OPENED - COVERED), 0, 1)
    sides = [air_at(520 + 1500 * q, 420, n) * opening * 0.085 for _ in range(2)]
    out += pan(rush + push, np.zeros(n)) + np.stack(sides, 1)
    save('throw', room(out, 0.5, 0.2), -6)


fly()
catch()
throw()
