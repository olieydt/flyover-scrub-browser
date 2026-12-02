"""Test videos for the browser test, with planted secrets and a planted flyover."""
import subprocess, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "reference/flyover-scrub/src")); sys.path.insert(0, str(ROOT / "tests/python"))
import numpy as np, soundfile as sf
import scene
from make_fixtures import pink, speech
OUT = ROOT / "tests/.out/in"; OUT.mkdir(parents=True, exist_ok=True)

def ff(*a): subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, a)], check=True)

for sr in (48000, 44100):
    bg, mix = scene.build(sr)
    sf.write(OUT / f"bg{sr}.wav", bg, sr, subtype="FLOAT")
    sf.write(OUT / f"mix{sr}.wav", np.stack([mix, 0.9 * mix], 1) if sr == 48000 else mix, sr, subtype="FLOAT")
src = ["-f", "lavfi", "-i", f"testsrc2=size=640x360:rate=30000/1001:duration={scene.SECONDS}"]
tags = ["-metadata", "location=+45.5044-122.6404/", "-metadata", "make=SECRETMAKE", "-metadata", "model=SECRETMODEL", "-metadata", "title=SECRETTITLE",
        "-metadata", "comment=SECRETCOMMENT", "-metadata", "com.apple.quicktime.location.ISO6709=+45.5044-122.6404+032/", "-metadata", "creation_time=2023-08-10T13:15:00Z",
        "-movflags", "use_metadata_tags"]
h264 = ["-c:v", "libx264", "-preset", "veryfast", "-g", "60", "-bf", "2", "-pix_fmt", "yuv420p"]
# phone-like MOV: rotated, tagged, and with a second audio track that must not survive
(OUT / "chap.txt").write_text(";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=20000\ntitle=SECRETCHAPTER\n")
ff(*src, "-i", OUT / "mix48000.wav", "-i", OUT / "bg48000.wav", "-i", OUT / "chap.txt", "-map", "0:v", "-map", "1:a", "-map", "2:a", "-map_chapters", "3", *h264, "-c:a", "aac", "-b:a", "256k", *tags, OUT / "tmp.mov")
ff("-display_rotation", "90", "-i", OUT / "tmp.mov", "-map", "0:v", "-map", "0:a", "-c", "copy", "-map_chapters", "0", "-map_metadata", "0", "-movflags", "use_metadata_tags", OUT / "phone.mov")
ff(*src, "-i", OUT / "mix44100.wav", "-c:v", "libx265", "-preset", "ultrafast", "-tag:v", "hvc1", "-x265-params", "log-level=none", "-c:a", "aac", "-b:a", "192k", *tags, OUT / "hevc44.mp4")
ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=12", "-i", OUT / "mix48000.wav", "-t", "12", "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-c:a", "libopus", *tags[:-2], OUT / "clip.webm")
ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=12", "-i", OUT / "mix48000.wav", "-t", "12", *h264, "-c:a", "aac", *tags[:-2], OUT / "clip.mkv")
ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=4", *h264, *tags, OUT / "silent.mp4")
# audio that starts late, and a file trimmed without re-encoding (hidden frames before the cut)
ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=12", "-itsoffset", "1.5", "-i", OUT / "mix48000.wav", "-t", "12", *h264, "-c:a", "aac", OUT / "late.mp4")
ff("-ss", "3.3", "-i", OUT / "phone.mov", "-t", "8", "-map", "0:v", "-map", "0:a:0", "-c", "copy", OUT / "trimmed.mp4")
(OUT / "not-a-video.mp4").write_bytes(b"hello" * 1000)
(OUT / "tmp.mov").unlink()
print("ok")
