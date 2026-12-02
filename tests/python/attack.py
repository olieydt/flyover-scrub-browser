"""Run the ORIGINAL project's location attack on audio from any set of files.
usage: attack.py label=path [label=path ...]   (label "control" has no aircraft)"""
import json, subprocess, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "reference/flyover-scrub/src")); sys.path.insert(0, str(ROOT / "tests/python"))
import numpy as np
import scene
from flyover_scrub.attack import locate, whitened_spectrogram
SR = 16000

def read(p):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-map", "0:a:0", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).astype(float)

if __name__ == "__main__":
    out = {}
    for a in sys.argv[1:]:
        label, path = a.split("=", 1)
        r = locate(whitened_spectrogram(read(path), SR), [scene.adsb()], scene.T0 + 2.5, (0.0, 0.0), half_width=5000.0,
                   f0_range=(86.0, 98.0), offsets=np.arange(-4.0, 4.01, 0.25)).summary(scene.OBS[:2])
        out[label] = r
        print(f"{label:28s} guess is {r['top_error_m']:6.0f} m off   true spot ranked {r['truth_rank']}/{r['n_candidates']}   score {r['top_score']:.3f}", flush=True)
    (ROOT / "tests/.out").mkdir(exist_ok=True)
    (ROOT / "tests/.out/attack.json").write_text(json.dumps(out, indent=1))
