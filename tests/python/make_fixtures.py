"""Run the ORIGINAL flyover-scrub on a set of signals and save everything it did:
input, the exact noise it drew, the noise floor, ridge mask, replaced bins, output.

The reference code in reference/flyover-scrub is unmodified; this script only
wraps its functions to record their results.
"""
import json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "reference/flyover-scrub/src"))
import numpy as np
from scipy.signal import resample_poly
import soundfile as sf
import flyover_scrub.scrub as ref
from flyover_scrub.physics import make_track, synthesize_flyover

OUT = ROOT / "tests/fixtures"
OUT.mkdir(parents=True, exist_ok=True)


def flyover(n, sr, rng, level_db, bg, f0=90.0):
    trk = make_track(0.0, 260.0, start_xy=(-9000.0, -400.0), altitude=700.0, speed=70.0, heading_deg=5.0,
                     turn_rate_deg_s=-1.0, turn_start=100.0, turn_duration=25.0)
    p = synthesize_flyover(trk, np.zeros(3), 100.0, n, sr, f0=f0, rng=rng)
    return p * 10 ** (level_db / 20) * bg.std() / p[p != 0].std()


def syllables(n, sr):
    t = np.arange(n) / sr
    env = (np.sin(2 * np.pi * 2.5 * t) > 0.3).astype(float)
    f0 = 180 + 40 * np.sin(2 * np.pi * 3.0 * t)
    ph = 2 * np.pi * np.cumsum(f0) / sr
    return env * sum(0.2 / k * np.sin(k * ph) for k in range(1, 8))


def pink(n, rng):
    s = np.fft.rfft(rng.normal(size=n)); s[1:] /= np.sqrt(np.arange(1, len(s))); s[0] = 0
    x = np.fft.irfft(s, n); return x / x.std()


def speech(sr):
    """Real recorded-style speech from macOS `say`, if make_speech has produced it."""
    p = OUT / "speech.wav"
    if not p.exists():
        return None
    x, s = sf.read(p)
    from math import gcd
    g = gcd(sr, s)
    return resample_poly(x, sr // g, s // g)


def cases():
    for sr, secs in ((48000, 24), (44100, 24), (32000, 12), (22050, 12), (16000, 30), (11025, 12), (8000, 30), (96000, 5), (4000, 20)):
        rng = np.random.default_rng(sr)
        n = sr * secs
        bg = 0.02 * rng.normal(size=n)
        f0 = 90.0
        yield f"flyover-{sr}", sr, bg + flyover(n, sr, rng, -12, bg, f0) + 0.5 * syllables(n, sr), {}
    sr = 48000
    rng = np.random.default_rng(1)
    n = sr * 20
    t = np.arange(n) / sr
    bg = 0.01 * pink(n, rng)
    yield "noise-only", sr, bg, {}
    yield "flyover-quiet", sr, bg + flyover(n, sr, rng, -30, bg), {}
    yield "flyover-loud", sr, bg + flyover(n, sr, rng, 6, bg), {}
    hum = 0.01 * np.sin(2 * np.pi * 60.01 * t) + 0.02 * np.sin(2 * np.pi * 120.02 * t)
    yield "hum", sr, bg + hum, {}
    yield "hum-kept", sr, bg + hum, {"keep_stationary_tones": True}
    yield "wide-band", sr, bg + hum, {"band": (50.0, 5000.0)}
    yield "silence", sr, np.zeros(sr * 4), {}
    q = bg[: sr * 8].copy(); q[sr * 4 :] *= 1e-6
    yield "fades-to-near-silence", sr, q, {}
    yield "clicks", sr, bg[: sr * 6] + (rng.random(sr * 6) > 0.9999) * 0.8, {}
    yield "short-0.26s", sr, bg[: int(sr * 0.26)], {}
    yield "odd-length", sr, bg[: 100003], {}
    yield "clipping", sr, np.clip(60 * bg[: sr * 5], -1, 1), {}
    yield "int16", sr, np.round((bg + syllables(n, sr))[: sr * 8] * 32767) / 32768, {}
    for r in (48000, 44100):
        s = speech(r)
        if s is not None:
            rng = np.random.default_rng(7)
            room = 0.004 * pink(len(s), rng)
            yield f"speech-{r}", r, s + room + flyover(len(s), r, rng, -6, room), {}


def record(name, sr, x, over, seed=1234):
    x = np.asarray(x, np.float32).astype(np.float64)  # what the browser gets after decoding
    got = {}
    f0, r0, s0 = ref._floor, ref._ridges, ref.stft
    def floor(*a): got["floor"] = f0(*a); return got["floor"]
    def ridges(*a): got["ridge"], n = r0(*a); return got["ridge"], n
    def stft(*a, **k): got["f"], got["t"], got["Z"] = s0(*a, **k); return got["f"], got["t"], got["Z"]
    ref._floor, ref._ridges, ref.stft = floor, ridges, stft
    try:
        cfg = ref.ScrubConfig(seed=seed, **over)
        y, rep = ref.scrub(x, sr, cfg)
    finally:
        ref._floor, ref._ridges, ref.stft = f0, r0, s0
    assert np.isfinite(y).all(), name
    f, Z = got["f"], got["Z"]
    rng = np.random.default_rng(seed)
    n_re, n_im = rng.standard_normal(Z.shape), rng.standard_normal(Z.shape)
    inb = (f >= cfg.band[0]) & (f <= cfg.band[1])
    ratio = 20 * np.log10((np.abs(Z) + 1e-12) / (got["floor"] + 1e-12))
    replaced = inb[:, None] & ((ratio < cfg.foreground_db) | got["ridge"])
    K = min(len(f), int(np.flatnonzero(inb)[-1]) + 200)
    d = OUT / name
    d.mkdir(exist_ok=True)
    x.tofile(d / "x.f64"); y.tofile(d / "y.f64")
    n_re[:K].tofile(d / "nre.f64"); n_im[:K].tofile(d / "nim.f64")
    got["floor"][:K].tofile(d / "floor.f64")
    got["ridge"][:K].astype(np.uint8).tofile(d / "ridge.u8")
    replaced[:K].astype(np.uint8).tofile(d / "replaced.u8")
    meta = dict(name=name, sr=sr, n=len(x), K=K, frames=Z.shape[1], lo=int(np.flatnonzero(inb)[0]), hi=int(np.flatnonzero(inb)[-1]) + 1,
                ridges=rep.ridges_found, replacedFraction=rep.replaced_fraction, ridgeFraction=rep.ridge_fraction,
                margin=float(np.abs(ratio[inb] - cfg.foreground_db).min()), config={k: v for k, v in over.items()})
    (d / "meta.json").write_text(json.dumps(meta))
    return meta


if __name__ == "__main__":
    metas = [record(*c) for c in cases()]
    (OUT / "index.json").write_text(json.dumps(dict(numpy=np.__version__, cases=[m["name"] for m in metas])))
    for m in metas:
        print(f"{m['name']:24s} {m['sr']:6d} Hz  frames {m['frames']:4d}  ridges {m['ridges']:3d}  replaced {m['replacedFraction']:.1%}  ridge {m['ridgeFraction']:.1%}")
