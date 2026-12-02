"""Scrub a WAV with the ORIGINAL Python. usage: scrub_wav.py in.wav out.wav"""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "reference/flyover-scrub/src"))
import soundfile as sf
from flyover_scrub.scrub import scrub
x, sr = sf.read(sys.argv[1], always_2d=True)
sf.write(sys.argv[2], scrub(x, sr)[0], sr, subtype="FLOAT")
