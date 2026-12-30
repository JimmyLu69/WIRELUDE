"""Per-worker musical clock. Bare play/control use steps, me.* uses measures."""
import ast as _ast, heapq as _heap, itertools as _it, inspect as _inspect
import json, math, random, re as _re, sys as _sys, types as _types

ctx = json.loads(_context)
bpm, steps, inputs, tracks = (ctx[k] for k in ('bpm','steps','inputs','tracks'))
barsize = ctx.get('bar', 16)
now = 0
events, cues, _slots, _messages = [], [], [], []
_grids, _sequences = ctx.get('grids', {}), ctx.get('sequences', {})
_controls, _ranges = ctx.get('controls', {}), ctx.get('ranges', {})
_changed, _rewritten, _listeners = set(), set(), set()
_queue, _serial, _held = [], _it.count(), {}
_waiting, _wakes = {}, []
_realtime, _stopped = False, False
_limit = steps
_total = 0

def _finite(value):
    if not math.isfinite(value):
        raise ValueError('Expected a finite number')
    return value

def _delay(measures):
    if not 0 <= _finite(measures) * barsize <= 6144:
        raise ValueError('Delay must be between 0 and 6144 steps')
    return now + measures * barsize

def _push(step, priority, fun, *args):
    """Dispatch on a musical timeline. Equal times retain insertion order."""
    if _stopped or step >= _limit: return
    if len(_queue) >= 16384: raise ValueError('Too many scheduled calls')
    _heap.heappush(_queue, (step, priority, next(_serial), fun, args))

def _schedule(step, priority, fun, *args):
    # A live call must observe the state at its due time, including intervening
    # button presses. Only opaque integer tokens leave this interpreter.
    if _realtime and step > now:
        if len(_waiting) >= 256: raise ValueError('Too many pending live calls')
        key = next(_serial)
        _waiting[key] = (fun, args)
        _wakes.append([step - now, key])
    else:
        _push(step, priority, fun, *args)

def _run_queue():
    global now
    count = 0
    while _queue and not _stopped:
        count += 1
        if count > 16384: raise ValueError('Too many callbacks. Check for zero-delay recursion.')
        now, _, _, fun, args = _heap.heappop(_queue)
        fun(*args)

def _output_lane(index):
    if type(index) != int or not 0 <= index <= 4:
        raise ValueError('Note output must be 0 (main) or 1–4')
    while len(_slots) < index: _slots.append([])
    return events if not index else _slots[index-1]

def play(step, pitch, length=1, velocity=.8, output_index=0, **expression):
    global _total
    if not 0 <= _finite(step) < _limit or not velocity or _stopped: return
    if _total >= 4096: raise ValueError('Maximum 4096 events across all outputs')
    if not (0 < length <= 6144 and 0 < velocity <= 1 and 0 <= pitch <= 127):
        raise ValueError('Check pitch, length and velocity')
    _total += 1
    _output_lane(output_index).append(dict(step=step, pitch=pitch, length=length, velocity=velocity, **expression))

def pulse(step, strength=1):
    play(step, 60, .25, strength)

def _message(pitch, velocity, pan, output):
    lane = _output_lane(output)
    if not (0 <= pitch <= 127 and 0 <= velocity <= 127 and -1 <= pan <= 1):
        raise ValueError('Invalid note message')
    if _realtime:
        if len(_messages) >= 256: raise ValueError('Too many note messages')
        _messages.append([output, pitch, velocity, pan])
        return
    # Convert note-on/note-off pairs into editable durations. A retrigger
    # releases the previous note at the same pitch on this output only.
    prev = _held.pop((output, pitch), None)
    if prev is not None: prev['length'] = max(.001, now - prev['step'])
    if velocity and not _stopped:
        play(now, pitch, steps-now, velocity/127, output, pan=pan)
        _held[output, pitch] = lane[-1]

def _path(path):
    target, sep, key = path.rpartition('~')
    if not sep: target, key = ctx.get('id', ''), path
    if key not in _controls.get(target, {}):
        raise KeyError('Unknown control ' + path)
    return target, key

def _reflect(target, key, value):
    _controls[target][key] = value

def control(target, key, value, step=None):
    step = now if step is None else _finite(step)
    if len(cues) >= 512: raise ValueError('Maximum 512 control events')
    if not 0 <= step < _limit or _stopped: return
    if _controls:
        _path(target + '~' + key)
        lo, hi, inc = _ranges[target][key]
        if not lo <= value <= hi or (inc == 1 and int(value) != value):
            raise ValueError('Invalid value for '+target+'~'+key)
        if step <= now: _reflect(target, key, value)
        else: _schedule(step, -1, _reflect, target, key, value)
    cues.append(dict(target=target, key=key, value=value, step=step))

class Grid:
    def __init__(self, name):
        source = _grids[name]
        self.name, self.cols, self.rows = name, source['cols'], 8
        self.root, self.cells = source['root'], source['cells']
    def _check(self, x, y):
        if not (type(x)==int and type(y)==int and 0<=x<self.cols and 0<=y<self.rows):
            raise IndexError('Grid coordinate out of range')
    def get(self, x, y):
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
    def add_listener(self, script):
        if script is not me: raise ValueError('Only this worker can listen')
        _listeners.add(self.name)

class _Canvas:
    def __init__(self, name):
        target = _grids[name]
        if target.get('kind') not in ('noteGrid','eventCanvas'): raise ValueError('Expected a note grid or event canvas')
        self.name, self.cells = name, target['cells']
    def add_note(self, measurePos, pitch, velocity, length):
        if len(self.cells) >= 4096: raise ValueError('Canvas is full')
        self.cells.append(dict(step=measurePos*barsize,pitch=pitch,velocity=velocity/127,length=length*barsize))
        _changed.add(self.name)
    def clear(self):
        self.cells.clear()
        _changed.add(self.name)

def _index(step):
    if type(step) != int or not 0 <= step < 512: raise IndexError('Step must be 0–511')

class _NoteSequence:
    def __init__(self,name):
        self.name = name
        if _sequences[name]['kind'] != 'noteSequencer': raise ValueError('Expected a note sequencer')
    def set_pitch(self, step, pitch, velocity=127, length=1):
        _index(step)
        if not (0 <= pitch <= 127 and 0 <= velocity <= 127 and 0 < length <= 64):
            raise ValueError('Invalid sequencer note')
        cells = []
        for token in _re.split(r'[,\s|]+', _sequences[self.name]['text'].strip()):
            if not token: continue
            match = _re.search(r'\*(\d+)',token)
            count = min(32, max(1, int(match.group(1)))) if match else 1
            cells.extend([_re.sub(r'\*\d+', '', token)] * count)
        cells.extend(['.']*(step+1-len(cells)))
        cells[step] = f'{pitch}@{velocity/127:.6f}/{length}' if velocity else '.'
        _sequences[self.name]['text'] = ' '.join(cells[:512])
        _rewritten.add(self.name)
    def set_step(self, step, row, velocity=127, length=1):
        self.set_pitch(step, 60 + _tone(row), velocity, length)

class _DrumSequence:
    def __init__(self, name):
        self.name = name
        if _sequences[name]['kind'] != 'drumSequencer': raise ValueError('Expected a drum sequencer')
    def _rows(self):
        rows = {}
        for line in _re.split('[;\n]', _sequences[self.name]['text']):
            key, _, body = line.partition(':')
            if not body: continue
            key = key.strip()
            pitch = int(key) if key.isdigit() else _pitch(key)
            rows[pitch] = list(_re.sub('[^0-9Xxo.-]', '', body)[:512])
        return rows
    def set(self, step, pitch, velocity):
        _index(step)
        if not (0 <= pitch <= 127 and 0 <= velocity <= 127): raise ValueError('Invalid drum hit')
        rows = self._rows()
        row = rows.setdefault(pitch, [])
        if len(rows) > 32: raise ValueError('Maximum 32 rows')
        row.extend(['.'] * (step+1-len(row)))
        row[step] = str(max(1,round(9*velocity/127))) if velocity else '.'
        _sequences[self.name]['text'] = '\n'.join(f'{key}: {"".join(vals)}' for key, vals in rows.items())
        _rewritten.add(self.name)
    def get(self, step, pitch):
        _index(step)
        row = self._rows().get(pitch, [])
        if step >= len(row): return 0
        v = row[step]
        return round(127*(int(v)/9 if v.isdigit() else {'X':1,'x':.78,'o':.42}.get(v,0)))

class _Import(_types.ModuleType):
    """Support both import grid; grid.get(id) and the existing grid(id)."""
    def __init__(self, name, **api):
        super().__init__(name)
        vars(self).update(api)
        _sys.modules[name] = self
    def __call__(self,name): return self.get(name)

grid = _Import('grid',get=Grid)
notecanvas = _Import('notecanvas',get=_Canvas)
notesequencer = _Import('notesequencer',get=_NoteSequence)
drumsequencer = _Import('drumsequencer',get=_DrumSequence)

_names = 'C C# D D# E F F# G G# A A# B'.split()
def _pitch(name):
    name = name.replace('♯','#').replace('♭','b')
    m = _re.fullmatch(r'([A-Ga-g])([#b]?)(-?\d+)?', name)
    if not m: raise ValueError('Expected a pitch name such as C4')
    pc = _names.index(m[1].upper()) + {'':0,'#':1,'b':-1}[m[2]]
    return pc%12 if m[3] is None else 12*(int(m[3])+1) + pc

def _tone(index):
    scale = ctx.get('scale') or list(range(12))
    octave, degree = divmod(index, len(scale))
    return ctx.get('root',0) + 12*octave + scale[degree]

def _pitch_range(octave, count):
    if not 0 <= count <= 4096: raise ValueError('Scale range is too large')
    return [octave*12+_tone(i) for i in range(count)]

def _subdivision(n):
    if not 0 < n <= 65536: raise ValueError('Invalid subdivision')
    return n * barsize / 16

def _until(n):
    div = _subdivision(n)
    return (math.floor(now * n / 16 + 1e-9) + 1) / div - now/barsize

bespoke = _Import('bespoke',
    get_measure_time=lambda: now/barsize, get_measure=lambda: math.floor(now/barsize),
    get_step=lambda n: math.floor(now/16*n+1e-9),
    count_per_measure=lambda n: int(_subdivision(n)), time_until_subdivision=_until,
    get_time_sig_ratio=lambda: barsize/16, get_tempo=lambda: bpm,
    get_root=lambda: ctx.get('root',0), get_scale=lambda: list(ctx.get('scale') or range(12)),
    get_scale_range=_pitch_range, tone_to_pitch=_tone, name_to_pitch=_pitch,
    pitch_to_name=lambda n: _names[int(n)%12]+str(int(n)//12-1),
    pitch_to_freq=lambda pitch: ctx.get('tuning',440)*2**((pitch-69)/12),
    random=lambda seed,index: random.Random(f'{seed}:{index}').random(),
    get_modules=lambda: list(_controls))

def _dispatch(name, *args):
    fun = globals().get(name)
    if not callable(fun): return
    if name == 'on_grid_button':
        if _listeners and args[-1] not in _listeners: return
        try: _inspect.signature(fun).bind(*args)
        except TypeError: args = args[:3]
    fun(*args)

def _invoke(method, args):
    if callable(method):
        method(*args)
        return
    # The string form names a function with literal arguments. Never evaluate
    # a second arbitrary source string from event data.
    parsed = _ast.parse(method, mode='eval').body
    if isinstance(parsed, _ast.Call) and isinstance(parsed.func, _ast.Name):
        name = parsed.func.id
        if parsed.keywords or args: raise ValueError('Use positional literals in a scheduled call')
        args = tuple(_ast.literal_eval(arg) for arg in parsed.args)
    elif isinstance(parsed, _ast.Name): name = parsed.id
    else: raise ValueError('Expected a function name or a call with literal arguments')
    if name.startswith('_') or not callable(globals().get(name)):
        raise NameError('Unknown scheduled function '+name)
    globals()[name](*args)

class Module:
    def __getattr__(self, key):
        if key in ('a','b','c','d'): return self.get(key)
        raise AttributeError(key)
    def play_note(self, pitch, velocity=100, length=.0625, pan=0, output_index=0, *, duration=None):
        self.schedule_note(0, pitch, velocity, length if duration is None else duration, pan, output_index)
    def schedule_note(self, delay, pitch, velocity=100, length=.0625, pan=0, output_index=0):
        play(_delay(delay), pitch, length*barsize, velocity/127, output_index, pan=pan)
    def play_note_delayed(self, delay, pitch, velocity=100, duration=.0625, pan=0, output_index=0):
        self.schedule_note(delay, pitch, velocity, duration, pan, output_index)
    def note_msg(self, pitch, velocity, pan=0, output_index=0):
        _message(pitch,velocity,pan,output_index)
    def schedule_note_msg(self, delay, pitch, velocity, pan=0, output_index=0):
        _schedule(_delay(delay), 2 if velocity else 0, _message, pitch, velocity, pan, output_index)
    def schedule_call(self, delay, method, *args):
        _schedule(_delay(delay), 3, _invoke, method, args)
    def set(self, target=None, key=None, value=None, delay=0, *, path=None):
        # Both me.set('node~key', value) and the original me.set(node,key,value,delay).
        if path is not None: target = path
        if value is None or key is None:
            value = key if value is None else value
            target, key = _path(target)
        control(target, key, value, _delay(delay))
    def schedule_set(self, delay, path, value):
        control(*_path(path), value, _delay(delay))
    def get(self, path):
        target, key = _path(path)
        return _controls[target][key]
    def adjust(self, path, amount):
        target, key = _path(path)
        lo, hi, inc = _ranges[target][key]
        value = min(hi,max(lo,self.get(path)+amount))
        control(target,key,round(value) if inc == 1 else value)
    def send_cc(self, control, value, output_index=0):
        # Use the patch's explicit 7-bit mappings, never open a hardware port.
        _output_lane(output_index)
        if not (0 <= value <= 127 and 0 <= control <= 127): raise ValueError('Invalid CC')
        for target, key, cc, outputs in ctx.get('cc',[]):
            if cc == control and (not outputs or output_index in outputs):
                lo, hi, inc = _ranges[target][key]
                v = lo + round((hi-lo)*value/127/inc)*inc
                self.set(target,key,min(hi,max(lo,round(v,8))))
    def set_num_note_outputs(self, num):
        _output_lane(num-1)
    def output(self, obj): print(obj)
    def me(self): return self
    def stop(self):
        global _stopped
        _stopped = True
        _queue.clear()
        _waiting.clear()
        _wakes.clear()
        for note in _held.values(): note['length'] = max(.001,now-note['step'])
        _held.clear()
    def get_grid(self,name): return grid(name)
    def get_measure_time(self): return now/barsize
    def get_tempo(self): return bpm
    def get_step(self,subdivision=16): return now if subdivision == 16 else bespoke.get_step(subdivision)

me = this = Module()
_builtins = set(globals())

def _render():
    if callable(globals().get('on_pulse')):
        pulses = ctx.get('pulses')
        ticks = (n['step'] for n in pulses) if pulses is not None else range(0,steps,ctx.get('interval',4))
        for step in ticks: _push(step, 1, _dispatch, 'on_pulse')
    if callable(globals().get('on_note')):
        for n in inputs:
            _push(n['step'], 2, _dispatch, 'on_note', n['pitch'], round(n['velocity']*127))
            _push(n['step']+n['length'], 0, _dispatch, 'on_note', n['pitch'], 0)
    _run_queue()
    _held.clear()

def _output():
    public = {}
    for name,val in list(globals().items()):
        if name.startswith('_') or name in _builtins or isinstance(val,_types.ModuleType): continue
        public[name] = ('<function>' if callable(val) else repr(val))[:240]
        if len(public)>=128: break
    for lane in (events,*_slots,cues):
        lane.sort(key=lambda e:e['step'])
    return json.dumps(dict(events=events,slots=_slots,cues=cues,scope=public,
        grids={k:_grids[k]['cells'] for k in _changed},
        sequences={k:_sequences[k]['text'] for k in _rewritten},
        messages=_messages,wakes=_wakes,stopped=_stopped),allow_nan=False)

def _live(message):
    global now, bpm, _realtime, _limit, _total
    events.clear()
    cues.clear()
    _slots.clear()
    _changed.clear()
    _rewritten.clear()
    _messages.clear()
    _wakes.clear()
    _realtime, _total = True, 0
    e = json.loads(message)
    now = start = e['step']
    _limit = start+6144
    bpm = e.get('bpm',bpm)
    for target, params in e.get('updates',{}).items():
        if target in _controls: _controls[target].update(params)
    if e['name'] == '_wake':
        action = _waiting.pop(e['args'][0],None)
        if action: action[0](*action[1])
    elif e['name'] == '_block':
        exec(compile(e['args'][0], '<selection>', 'exec'),globals())
    else: _dispatch(e['name'],*e['args'])
    _run_queue()
    for lane in (events,*_slots,cues):
        for n in lane: n['step'] = max(0,n['step']-start)
    return _output()
