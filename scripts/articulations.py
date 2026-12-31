"""Build additional isolated attacks from the VSCO 2 CE revision in the manifest.
Run python scripts/articulations.py path/to/VSCO-2-CE from the WIRELUDE root.
"""
from pathlib import Path
import json, re, sys, hashlib, math
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt, resample_poly
from math import gcd

root = Path(sys.argv[1])
target = Path('public/instruments')
manifest = json.loads((target/'manifest.json').read_text())
rate = 44100
groups = [
    ('violinshort','Strings/Solo Violin/spic',24,1.05,60),
    ('violinpluck','Strings/Solo Violin/Pizz',12,1.9,44),
    ('violinspluck','Strings/Violin Section/Pizz',24,1.8,44),
    ('violinsshort','Strings/Violin Section/Spic',24,1.15,44),
    ('celloshort','Strings/Cello Section/spic',24,1.3,52),
    ('cellotrem','Strings/Cello Section/trem',24,3.6,25),
    ('fluteshort','Woodwinds/Flute/stac',24,1.15,48),
]
def parse(path, octave):
    # The B2-labelled forte sustains the same pitch as B1 piano (~123 Hz).
    if path.name=='trem_B2_v2_1.wav':
        return 47,2,1
    note, reg, v, take = re.search(r'_([A-G]#?)(\d)_(v\d+|f|p)(?:_(?:rr)?(\d+))?$',path.stem,re.I).groups()
    key = octave + 12*int(reg) + 'C D EF G A B'.index(note[0]) + len(note)-1
    return key, int(v[1:]) if v.startswith('v') else 1 if v=='p' else 2, int(take or 1)

data=[]
for name,folder,octave,limit,count in groups:
    paths=sorted((root/folder).glob('*.wav'),key=lambda p:parse(p,octave))
    assert len(paths)==count,(folder,len(paths))
    zones=[]
    tuning=[]
    total=0
    out=target/(name+'.ogg')
    with sf.SoundFile(out,'w',rate,2,subtype='VORBIS',compression_level=.54) as file:
        for path in paths:
            rootkey,layer,take=parse(path,octave)
            y,sr=sf.read(path,always_2d=True)
            if y.shape[1]==1: y=np.repeat(y,2,axis=1)
            if sr!=rate:
                d=gcd(sr,rate)
                y=resample_poly(y,rate//d,sr//d,axis=0)
            y=sosfilt(butter(2,42,fs=rate,btype='high',output='sos'),y,axis=0)
            energy=np.sqrt(np.mean(y[:len(y)//128*128].reshape(-1,256)**2,axis=1))
            offset=max(0,int(np.argmax(energy>energy.max()*.04))*128-640)
            y=y[offset:offset+round(limit*rate)].copy()
            assert len(y)>3000 and np.isfinite(y).all() and np.max(abs(y))>.0001
            rms=np.sqrt(np.mean(y[:round(rate*.28)]**2))
            y*=min(.81/np.max(abs(y)),.122/rms)
            y[:88]*=np.linspace(0,1,88)[:,None]
            fade=min(round(.090*rate),len(y)//5)
            y[-fade:]*=np.cos(np.linspace(0,math.pi/2,fade))[:,None]**2
            # Estimate the attack centre from nearby partials. Preserve vibrato,
            # constrain offsets and avoid locking to an octave harmonic.
            attack=y[:round(.24*rate)].mean(axis=1)
            fft=abs(np.fft.rfft(attack*np.hanning(len(attack)),2*rate))
            f0=440*2**((rootkey-69)/12)
            partials=[]
            for h in range(1,8):
                center=2*f0*h
                lo,hi=int(center*.97),int(center*1.03)+1
                if hi>=len(fft): break
                j=lo+np.argmax(fft[lo:hi])
                partials.append((j/center,fft[j]/math.sqrt(h)))
            ratio=sum(a*b for a,b in partials)/sum(b for _,b in partials)
            tuning.append(round(float(np.clip(-1200*math.log2(ratio),-42,42)),1))
            zones.append([rootkey,layer,take,total,len(y),0,0])
            for i in range(0,len(y),2048):
                file.write(y[i:i+2048])
            file.write(np.zeros((2048,2)))
            total+=len(y)+2048
    data.append(dict(id=name,zones=zones,tuning=tuning))
    manifest['files'][out.name]=dict(path=folder,notes=len(zones),sha256=hashlib.sha256(out.read_bytes()).hexdigest())
    print(name,len(zones),zones[0][0],zones[-1][0],out.stat().st_size,flush=True)
Path('src/articulations.json').write_text(json.dumps(data,separators=(',',':'))+'\n',encoding='utf-8')
(target/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
