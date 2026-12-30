"""Build stereo banks from pinned, individual CC0 instrument samples.
Pass a folder of source checkouts named as listed in recorded-sources.json.
All samples are checked against their Git object IDs. No network access.
"""
import sys, hashlib, json, math
from pathlib import Path
from itertools import groupby
import soundfile as sf
import numpy as np
from scipy.signal import butter, sosfilt, resample_poly

root = Path(sys.argv[1])
target = Path("public/instruments")
sources = json.loads(Path("scripts/recorded-sources.json").read_text())
manifest = json.loads((target / "manifest.json").read_text())
catalog = {}
sr = 44100
for ident, bank in sources.items():
    parts, rows = [], []
    total = 0
    limit = {"archtop": 3.1, "pickedbass": 3.25, "rustykit": 2.3, "feltkeys": 4.3}[ident]
    items = sorted(bank["notes"])
    for key, group in groupby(items, key=lambda note: note[:3]):
        takes = []
        for midi, layer, rr, mic, path, digest in group:
            src = root / bank["repo"] / path
            if not src.exists():
                src = root / digest
            raw = src.read_bytes()
            assert hashlib.sha1(("blob %d\0" % len(raw)).encode()+raw).hexdigest() == digest
            y, rate = sf.read(src, always_2d=True)
            if rate != sr:
                divisor = math.gcd(sr, rate)
                y = resample_poly(y, sr//divisor, rate//divisor, axis=0)
            if y.shape[1] == 1:
                y = np.repeat(y, 2, axis=1)
            y = sosfilt(butter(2, 19, btype="highpass", fs=sr, output="sos"), y, axis=0)
            env = np.amax(np.abs(y), axis=1)
            start = int(np.argmax(env >= env.max() * .012))
            takes.append((mic, y, start, env.max()))
        # Preserve microphone arrival times. The player applies velocity and mix gains.
        start = max(0, min(v[2] for v in takes)-260)
        for mic, y, _, peak in takes:
            length = limit if key[1] else .52
            y = y[start:start+round(sr*length)]
            assert len(y)>250 and peak>1e-7 and np.isfinite(y).all()
            fade = min(len(y)//4, int(sr*.16))
            y[-fade:] *= np.cos(np.linspace(0,np.pi/2,fade))[:,None]**2
            y[:36] *= np.linspace(0,1,36)[:,None]
            y = y * .74/peak
            rows.append([*key,mic,total,len(y)])
            parts.extend([y,np.zeros((1323,2))])
            total+=len(y)+1323
    path=target/(ident+".ogg")
    with sf.SoundFile(path,"w",sr,2,subtype="VORBIS",compression_level=.43) as stream:
        for y in parts:
            for i in range(0,len(y),2048):
                stream.write(y[i:i+2048])
    catalog[ident] = rows
    manifest["files"][path.name] = {"path":bank["repo"],"source":bank["source"],"license":"CC0-1.0","notes":len(rows),"sha256":hashlib.sha256(path.read_bytes()).hexdigest()}
    print(ident,len(rows),path.stat().st_size,flush=True)
(target/"manifest.json").write_text(json.dumps(manifest,indent=2)+"\n")
Path("src/recorded.json").write_text(json.dumps(catalog,separators=(",",":"))+"\n")
