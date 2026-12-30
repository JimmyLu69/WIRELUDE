"""Local worker API. A user runs the source explicitly. Event times use sixteenths."""
import json, math, random, types as _types
ctx = json.loads(_context)
bpm, steps, inputs, tracks = (ctx[k] for k in ('bpm','steps','inputs','tracks'))
barsize = ctx.get('bar',16)
now = 0
events, cues = [], []
_grids = ctx.get('grids',{})
_changed = set()

def play(step, pitch, length=1, velocity=.8, **expression):
    if len(events) >= 4096:
        raise ValueError('Maximum 4096 events')
    if 0 <= step < steps and length > 0 and velocity > 0:
        events.append(dict(step=step, pitch=pitch, length=length, velocity=velocity, **expression))

def pulse(step, strength=1):
    play(step, 60, .25, strength)

def control(target, key, value, step=None):
    if len(cues) >= 512: raise ValueError('Maximum 512 control events')
    cues.append(dict(target=target,key=key,value=value,step=now if step is None else step))

class Grid:
    def __init__(self,name):
        if name not in _grids: raise KeyError('No grid '+name)
        self.name=name
        self.cols=_grids[name]['cols']
        self.rows=8
        self.root=_grids[name]['root']
        self.cells=_grids[name]['cells']
    def _check(self,x,y):
        if not (type(x)==int and type(y)==int and 0<=x<self.cols and 0<=y<self.rows):
            raise IndexError('Grid coordinate out of range')
    def get(self,x,y):
        self._check(x,y)
        return next((n['velocity'] for n in self.cells if n['step']==x and n['pitch']==self.root+y),0)
    def set(self,x,y,value,length=1):
        self._check(x,y)
        self.cells[:]=[n for n in self.cells if not (n['step']==x and n['pitch']==self.root+y)]
        if value>0:
            self.cells.append(dict(step=x,pitch=self.root+y,velocity=min(1,value),length=length))
        _changed.add(self.name)
    def clear(self):
        self.cells.clear()
        _changed.add(self.name)
    def get_cols(self): return self.cols
    def get_rows(self): return self.rows

def grid(name): return Grid(name)

class Module:
    def play_note(self,pitch,velocity=100,duration=.0625,pan=0):
        play(now,pitch,barsize*duration,velocity/127,pan=pan)
    def play_note_delayed(self,delay,pitch,velocity=100,duration=.0625,pan=0):
        play(now+delay*barsize,pitch,barsize*duration,velocity/127,pan=pan)
    def set(self,target,key,value,delay=0):control(target,key,value,now+delay*barsize)
    def get_grid(self,name):return grid(name)
    def get_measure_time(self):return now/barsize
    def get_tempo(self):return bpm
    def get_step(self):return now
me=Module()
_builtins=set(globals())

def _dispatch(name,args,step):
    global now
    now=step
    f=globals().get(name)
    if callable(f): f(*args)

def _render():
    queue=[]
    if callable(globals().get('on_pulse')):
        if ctx.get('pulses') is not None:
            queue.extend((n['step'],1,'on_pulse',[]) for n in ctx['pulses'])
        else:
            queue.extend((i,1,'on_pulse',[]) for i in range(0,steps,ctx.get('interval',4)))
    if callable(globals().get('on_note')):
        for n in inputs:
            queue.append((n['step'],2,'on_note',[n['pitch'],round(n['velocity']*127)]))
            queue.append((n['step']+n['length'],0,'on_note',[n['pitch'],0]))
    for step,_,name,args in sorted(queue,key=lambda x:(x[0],x[1])):
        if step<steps:_dispatch(name,args,step)

def _output():
    public={}
    for name,val in list(globals().items()):
        if name.startswith('_') or name in _builtins or isinstance(val,_types.ModuleType):continue
        public[name]=('<function>' if callable(val) else repr(val))[:240]
        if len(public)>=128:break
    return json.dumps(dict(events=events,cues=cues,grids={k:_grids[k]['cells'] for k in _changed},scope=public),allow_nan=False)

def _live(message):
    events.clear()
    cues.clear()
    _changed.clear()
    e=json.loads(message)
    _dispatch(e['name'],e['args'],e['step'])
    for n in events:n['step']=max(0,n['step']-now)
    return _output()
