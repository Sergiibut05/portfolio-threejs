"""
The three sounds of the entry animation (src/Experience/Intro).

    python3 tools/synth-intro-sfx.py [A|B|C] [folder]   # numpy + scipy; A into audio-source/sfx/intro
    node tools/transcode-sfx.mjs                        # and from there to static/sounds/intro

  fly    the disc going once around the name while the vine grows behind it
  catch  the disc coming in, and the dog's jaws closing on it 0.5 s later
  throw  the disc leaving for the camera, and the world opening behind it

There are three takes on them:

  A  only recordings: the frisbee and the beach ball the minigames use (the one in use)
  B  the same, quieter, under a few soft kalimba notes
  C  a toy: a gliding tone, wood block and notes, no air at all

Filtered noise was tried first and sounded like wind. Here air is only ever the
real throw (freesby/throw.wav), a tenth of a second at a time, with silence
between. The notes are F# major pentatonic, the key of the score jingles
(freesby/good.wav), so the intro belongs with the rest.

The times are introScene.js's own. If they change there, change them here.
"""
import os
import sys
import warnings
import numpy as np
from scipy.signal import butter, sosfilt, fftconvolve
from scipy.io import wavfile

SR = 48000
HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'audio-source', 'sfx')
TAKE = sys.argv[1].upper() if len(sys.argv) > 1 else 'A'
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, 'intro')
FLY_FROM, FLY_TO = 0.30, 1.72
INBOUND = 0.50
COVERED, OPENED = 0.46, 1.14
TAU = 2 * np.pi
# F# pentatonic, from the C# a fourth under the middle one.
CS5, DS5, FS5, GS5, AS5, CS6, DS6, FS6 = (440 * 2 ** (n / 12) for n in (4, 6, 9, 11, 13, 16, 18, 21))
rng = np.random.default_rng(11)


def seconds(s): return np.arange(int(s * SR)) / SR
def smooth(a, b, x):
    x = np.clip((x - a) / (b - a), 0, 1)
    return x * x * (3 - 2 * x)
def low(x, f, order=2): return sosfilt(butter(order, f, 'low', fs=SR, output='sos'), x, axis=0)
def high(x, f, order=2): return sosfilt(butter(order, f, 'high', fs=SR, output='sos'), x, axis=0)
def db(x): return 10 ** (x / 20)


def recording(name):
    with warnings.catch_warnings():
        warnings.simplefilter('ignore')
        rate, x = wavfile.read(os.path.join(HERE, name))
    x = x.astype(float) / 32768
    x = x.mean(1) if x.ndim > 1 else x
    return x / np.abs(x).max(), rate


class Track:
    def __init__(self, length):
        self.x = np.zeros((int(length * SR), 2))

    def add(self, mono, at, gain, pan=0.0):
        """`pan` -1..1, equal power; a pair moves from one side to the other."""
        i = int(round(at * SR))
        mono = mono[max(0, -i): len(self.x) - i]
        i = max(i, 0)
        p = np.linspace(*pan, len(mono)) if isinstance(pan, tuple) else np.full(len(mono), pan)
        a = (p + 1) * np.pi / 4
        self.x[i:i + len(mono)] += np.stack([mono * np.cos(a), mono * np.sin(a)], 1) * gain * 2 ** .5

    def fwip(self, peak, gain, pan, pitch=1.0, dark=5200):
        """The real disc going by, loudest at `peak`."""
        x, rate = recording('freesby/throw.wav')
        x = x[: int(0.30 * rate)]
        step = rate / SR * pitch
        x = np.interp(np.arange(0, len(x) - 1, step), np.arange(len(x)), x)
        t = np.arange(len(x)) / len(x)
        x = high(low(x * smooth(0, .04, t) * (1 - smooth(.62, 1, t)), dark), 180)
        self.add(x, peak - 0.066 / pitch, gain, pan)

    def note(self, freq, at, gain, pan=0.0, ring=0.30):
        """A kalimba, near enough: a soft thumb, a tine, and its one high partial."""
        t = seconds(ring * 5)
        x = np.sin(TAU * freq * t) * np.exp(-t / ring)
        x += .20 * np.sin(TAU * freq * 2 * t) * np.exp(-t / (ring * .45))
        x += .09 * np.sin(TAU * freq * 5.4 * t) * np.exp(-t / .022)
        x += .16 * np.sin(TAU * 230 * t) * np.exp(-t / .014)
        x *= (1 - np.exp(-t / .0022)) * (1 - smooth(ring * 4, ring * 5, t))
        self.add(x, at, gain, pan)

    def clack(self, at, gain, wood):
        """The jaws. The beach ball's own knock, sped up until it is small;
        `wood` adds a damped hollow tone, which is what makes it a clack."""
        x, rate = recording('beach/ball-sound.wav')
        x = x[: int(0.30 * rate)]
        x = np.interp(np.arange(0, len(x) - 1, rate / SR * 1.55), np.arange(len(x)), x)
        x = x * (1 - smooth(.10, .19, np.arange(len(x)) / SR))
        hit = np.argmax(np.abs(x) > .25)
        x = low(x, 5200)
        if wood < 1.5:
            self.add(x, at - hit / SR, gain * .85, .08)
        t = seconds(.2)
        y = sum(a * np.sin(TAU * f * t) * np.exp(-t / d) for f, a, d in
                ((590, 1, .026), (1190, .55, .016), (1960, .20, .009), (180, .7, .030)))
        self.add(low(y * (1 - np.exp(-t / .0008)), 5200), at, gain * wood * .5, .08)

    def glide(self, at, length, freq, gain, pan):
        """A slide whistle, played very softly. `freq` of 0..1."""
        t = seconds(length)
        k = t / length
        f = freq(k) * (1 + .009 * np.sin(TAU * 6.2 * t) * smooth(.15, .5, k))
        phase = TAU * np.cumsum(f) / SR
        x = np.sin(phase) + .10 * np.sin(2 * phase) + .05 * np.sin(3 * phase)
        self.add(x * smooth(0, .16, k) * (1 - smooth(.72, 1, k)), at, gain, pan)

    def save(self, name, loud, wet=.13):
        """`loud`: RMS of its loudest 0.4 s, in dB."""
        x = self.x
        t = seconds(.38)
        ir = np.stack([low(rng.standard_normal(len(t)), 3000) * np.exp(-t * 18) for _ in range(2)], 1)
        ir[: int(.009 * SR)] = 0
        ir /= np.sqrt(np.sum(ir ** 2, 0))
        x = np.vstack([x, np.zeros_like(ir)])
        x = x + wet * np.stack([fftconvolve(x[:, c], ir[:, c])[: len(x)] for c in range(2)], 1)
        x = high(x, 45)
        n = int(.05 * SR)
        x[-n:] *= (1 - smooth(0, 1, np.linspace(0, 1, n)))[:, None]
        x[:48] *= np.linspace(0, 1, 48)[:, None]
        power = np.cumsum(np.sum(x ** 2, 1))
        w = int(.4 * SR)
        x *= db(loud) / np.sqrt(np.max(power[w:] - power[:-w]) / w)
        # Rounds off what little goes over, instead of clipping it.
        over = .5
        a = np.abs(x)
        x = np.where(a > over, np.sign(x) * (over + (1 - over) * np.tanh((a - over) / (1 - over))), x)
        os.makedirs(OUT, exist_ok=True)
        wavfile.write(os.path.join(OUT, f'{name}.wav'), SR, np.round(x * 32767).astype(np.int16))
        print(f'{TAKE} {name}: {len(x) / SR:.2f} s, pico {20 * np.log10(np.abs(x).max()):.1f} dB, '
              f'RMS {20 * np.log10(np.sqrt(np.mean(x ** 2))):.1f} dB, continua {np.abs(x.mean(0)).max():.5f}')


def fly():
    s = Track(FLY_TO + .55)
    # In from the left; across the front, right to left; and off to the left.
    if TAKE != 'C':
        air = 1.0 if TAKE == 'A' else .85
        s.fwip(FLY_FROM + .02, .55 * air, (-.7, -.4), .92)
        s.fwip(1.33, 1.0 * air, (.45, -.25), 1.0)
        s.fwip(1.88, .50 * air, (-.4, -.8), .84)
    if TAKE == 'B':
        # One note per leafful of vine, going around with it and climbing.
        for i, f in enumerate((CS5, DS5, FS5, GS5, AS5, CS6)):
            k = i / 5
            s.note(f, .42 + 1.22 * k, .30 + .10 * k, -.5 * np.cos(k * TAU), .26)
    if TAKE == 'C':
        s.glide(.22, 1.72, lambda k: 500 * 2 ** (.62 * smooth(0, .8, k) + .10 * np.sin(k * TAU * 1.5)), .30, (-.5, .3))
        for i, f in enumerate((FS5, AS5, CS6, FS6)):
            s.note(f, .52 + .37 * i, .34, (-.4, .1, .4, 0)[i], .16)
    s.save('fly', {'A': -24, 'B': -21.5, 'C': -22.5}[TAKE])


def catch():
    s = Track(INBOUND + (.45 if TAKE == 'A' else .95))
    if TAKE != 'C':
        s.fwip(INBOUND - .17, .42 if TAKE == 'A' else .40, (.7, .15), 1.08)
    else:
        s.glide(.14, .35, lambda k: 620 + 420 * k ** 1.5, .16, (.6, .1))
    s.clack(INBOUND, 1.0, {'A': .45, 'B': .8, 'C': 1.6}[TAKE])
    if TAKE != 'A':
        s.note(FS5, INBOUND + .13, .24, -.1, .20)
        s.note(CS6, INBOUND + .25, .27, .12, .30)
    s.save('catch', {'A': -23, 'B': -22, 'C': -22.5}[TAKE])


def throw():
    s = Track(OPENED + .75)
    if TAKE != 'C':
        air = 1 if TAKE == 'A' else .9
        s.fwip(.05, .85 * air, (.1, 0), .95)
        s.fwip(COVERED - .02, 1.0 * air, 0, .62, 3200)     # the same disc, huge
    if TAKE == 'C':
        s.glide(.0, .50, lambda k: 330 * 2 ** (1.35 * k ** 1.4), .34, 0)
    if TAKE != 'A':
        # A warm chord coming up under it, then the notes letting the light in.
        t = seconds(OPENED + .7)
        swell = smooth(0, COVERED + .06, t) * (1 - smooth(COVERED + .1, OPENED + .68, t))
        for f, p in ((FS5 / 4, 0), (FS5 / 2, -.35), (AS5 / 2, .35), (CS5, 0)):
            tone = sum(np.sin(TAU * f * d * t + d) for d in (.9985, 1.0015)) * .5
            s.add(tone * swell, 0, .075, p)
        for i, f in enumerate((FS5, AS5, CS6, FS6)):
            s.note(f, COVERED + .01 + .115 * i, .30 - .03 * i, (0, -.35, .35, 0)[i], .36)
    s.save('throw', {'A': -23.5, 'B': -21.5, 'C': -21.5}[TAKE])


fly()
catch()
throw()
