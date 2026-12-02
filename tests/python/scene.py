"""The flyover from the original project's eval/run_eval.py, over speech and room tone."""
import numpy as np
from flyover_scrub.physics import degrade_like_adsb, make_track, smooth_track, synthesize_flyover
SECONDS, T0, OBS, SEED = 90, 1_000_000.0, np.zeros(3), 1

def track():
    return make_track(T0 - 120.0, SECONDS + 240.0, start_xy=(-7600.0, -6800.0), altitude=700.0, speed=68.0, heading_deg=42.0,
                      turn_rate_deg_s=-0.9, turn_start=95.0, turn_duration=30.0, accel=0.04)

def adsb():
    return smooth_track(degrade_like_adsb(track(), np.random.default_rng(SEED)))

def build(sr, level_db=-18.0, seed=SEED):
    from make_fixtures import pink, speech
    rng = np.random.default_rng(seed)
    n = sr * SECONDS
    bg = 0.01 * pink(n, rng)
    s = speech(sr)
    for start in (3, 35, 66):  # talking on and off
        m = min(len(s), n - start * sr)
        bg[start * sr : start * sr + m] += 0.6 * s[:m]
    room = 0.01
    plane = synthesize_flyover(track(), OBS, T0, n, sr, f0=92.0, rng=rng)
    plane *= room / np.sqrt(np.mean(plane[plane != 0] ** 2)) * 10 ** (level_db / 20)
    return bg, bg + plane
