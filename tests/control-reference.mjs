// Optional comparisons with a local, unmodified Bespoke Synth v1.3.0 Source directory.
// node tests/control-reference.mjs [path-to-Source]
// Six upstream methods are read and compiled only in a fresh private temp folder.
// A checksum pins the reviewed method bodies. The product imports none of this.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve, join } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { tsImport } from 'tsx/esm/api'

const sourceRoot = resolve(process.argv[2] ?? '.wirelude/reference/Source')
const source = (type) => readFileSync(join(sourceRoot, type + '.cpp'), 'utf8').replaceAll('\r\n', '\n')
const bodies = []
for (const [type, methods] of Object.entries({
  M185Sequencer: ['StepBy', 'ResetStep', 'FindNextStep'],
  PulseFlag: ['OnPulse'],
  CurveLooper: ['GetPlaybackPosition'],
  GridSliders: ['OnGridButton'],
})) {
  const code = source(type)
  for (const method of methods) {
    const at = code.indexOf(type + '::' + method + '(')
    assert.ok(at >= 0, type + '::' + method + ' not found')
    const begin = code.lastIndexOf('\n', at) + 1,
      end = code.indexOf('\n}', at) + 2
    assert.ok(end > begin)
    bodies.push(code.slice(begin, end))
  }
}
const upstream = bodies.join('\n')
assert.equal(
  createHash('sha256').update(upstream).digest('hex'),
  'c38909a15194d4cb9607ddfddb07c1189473bb671adb24c4a65c80e4da1a6fd8',
  'Source does not match the reviewed v1.3.0 controls. Refusing to compile.',
)
const lengths = Array.from(
  source('CurveLooper').matchAll(/mLengthSelector->AddLabel\("[^"]+",\s*(-?\d+)\)/g),
  (m) => Number(m[1]),
)
assert.equal(lengths.length, 12)

// Adapter for transport position, inputs and event capture. No JUCE, actual
// hardware or global settings. The native methods perform all calculations.
const fixture = String.raw`
#include <array>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <vector>
using namespace std;
double gTime=0;
float FloatWrap(float x,float width){return fmodf(x,width);}
struct TestClock {
  float GetMeasurePos(double x) const {return float(x-floor(x));}
  int GetMeasure(double x) const {return int(floor(x));}
  int GetSyncedStep(double,void*,int,int){throw "out of scope";}
} clockInput;
auto TheTransport=&clockInput;
struct CurveLooper {
  int mLength=1;
  float GetPlaybackPosition();
};
enum { kPulseFlag_Reset=1, kPulseFlag_SyncToTransport=32 };
struct M185Sequencer {
  enum class GateType {kGate_Repeat,kGate_Once,kGate_Hold,kGate_Rest};
  struct Stage {int mPitch,mPulseCount;GateType mGate;};
  array<Stage,8> mSteps{};
  int mTransportListenerInfo=0,mStepIdx=0,mStepPulseIdx=0,mLastPitch=-1,mLastPlayedStepIdx=0;
  bool mEnabled=true;
  vector<array<int,3>> events;
  void PlayNoteOutput(double t,int pitch,int velocity,int){
    events.push_back({int(t),pitch,velocity});
  }
  void StepBy(double,float,int);
  void FindNextStep();
  void ResetStep();
};
struct PulseFlag {
  bool mEnabled=true;
  int mReplaceFlags=0,mFlagValue=0,output=-1;
  void ComputeSliders(int){}
  int GetPatchCableSource(){return 0;}
  void DispatchPulse(int,double,float,int flags){output=flags;}
  void OnPulse(double,float,int);
};
struct IGridController{
  int NumCols(){return 8;}
  int NumRows(){return 8;}
  IGridController* GetGridController(){return this;}
};
double NextBufferTime(bool){return 0;}
struct IUIControl{
  float value=-1;
  void SetFromMidiCC(float v,double,bool){value=v;}
};
struct Wire{
  IUIControl sink;
  IUIControl* GetTarget(){return &sink;}
  vector<Wire*> GetPatchCables(){return {this};}
};
struct GridSliders{
  enum class Direction{kVertical,kHorizontal};
  Direction mDirection;
  IGridController* mGridControlTarget;
  vector<Wire*> mControlCables;
  void OnGridButton(int,int,float,IGridController*);
};
`
const driver = String.raw`
int main(){
  cout<<setprecision(12);
  char test;
  while(cin>>test){
    if(test=='m'){
      int ticks;
      M185Sequencer s;
      cin>>ticks;
      for(auto &stage:s.mSteps){
        int gate;
        cin>>stage.mPitch>>stage.mPulseCount>>gate;
        stage.mGate=static_cast<M185Sequencer::GateType>(gate);
      }
      s.ResetStep();
      for(int t=0;t<ticks;t++){
        int flags;
        cin>>flags;
        s.StepBy(t,1.0f,flags);
      }
      if(s.mLastPitch>=0)s.PlayNoteOutput(ticks,s.mLastPitch,0,-1);
      for(auto event:s.events)cout<<event[0]<<' '<<event[1]<<' '<<event[2]<<' ';
      cout<<'\n';
    }else if(test=='p'){
      PulseFlag p;
      int flags;
      cin>>flags>>p.mFlagValue>>p.mReplaceFlags;
      p.OnPulse(0,1,flags);
      cout<<p.output<<'\n';
    }else if(test=='g'){
      int x,y,h;
      cin>>x>>y>>h;
      GridSliders g;
      IGridController controller;
      g.mGridControlTarget=&controller;
      g.mDirection=h?GridSliders::Direction::kHorizontal:GridSliders::Direction::kVertical;
      Wire cables[8];
      for(auto &c:cables)g.mControlCables.push_back(&c);
      g.OnGridButton(x,y,1,&controller);
      for(int i=0;i<8;i++)if(cables[i].sink.value>=0)cout<<i+1<<' '<<cables[i].sink.value;
      cout<<'\n';
    }else if(test=='c'){
      CurveLooper c;
      cin>>c.mLength>>gTime;
      cout<<c.GetPlaybackPosition()<<'\n';
    }else return 2;
  }
}
`

function runReference(lines) {
  const parent = resolve(tmpdir())
  const dir = mkdtempSync(join(parent, 'wirelude-control-'))
  const run = (program, args, input) => {
    const result = spawnSync(program, args, {
      input,
      cwd: dir,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 90000,
    })
    if (result.error) throw result.error
    assert.equal(result.status, 0, result.stderr + '\n' + result.stdout)
    return result.stdout
  }
  try {
    writeFileSync(join(dir, 'control.cpp'), fixture + '\n' + upstream + '\n' + driver)
    if (process.platform === 'win32') {
      const finder = join(
        process.env['ProgramFiles(x86)'],
        'Microsoft Visual Studio',
        'Installer',
        'vswhere.exe',
      )
      assert.ok(
        existsSync(finder),
        'Install MSVC or Visual Studio 2022 Build Tools to run this optional test.',
      )
      const tools = run(finder, [
        '-latest',
        '-products',
        '*',
        '-version',
        '[17.0,18.0)',
        '-requires',
        'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property',
        'installationPath',
      ]).trim()
      const env = join(tools, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
      assert.ok(
        tools && existsSync(env) && !/[%"\r\n]/.test(env),
        'Visual Studio 2022 C++ compiler not found.',
      )
      run(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/q'],
        'call "' +
          env +
          '" >nul\r\nif errorlevel 1 exit /b 1\r\ncl /nologo /EHsc /std:c++17 /Fe:control.exe control.cpp\r\nexit /b %errorlevel%\r\n',
      )
    } else run('c++', ['-std=c++17', 'control.cpp', '-o', 'control'])
    const output = run(
      join(dir, process.platform === 'win32' ? 'control.exe' : 'control'),
      [],
      lines.join('\n') + '\n',
    )
    return output.replaceAll('\r', '').trimEnd().split('\n')
  } finally {
    assert.equal(dirname(dir), parent)
    rmSync(dir, { recursive: true, force: true })
  }
}
const { makeNode } = await tsImport('../src/patch.ts', import.meta.url)
const { processEvents } = await tsImport('../src/events.ts', import.meta.url)
const { sliderIndex } = await tsImport('../src/provider.ts', import.meta.url)
const rows = [],
  checks = [],
  phaseCases = []
const add = (input, check) => {
  rows.push(input.join(' '))
  checks.push(check)
}
const tick = (step, flags) => ({ pitch: 60, velocity: 1, length: 1, step, flags })
const context = (steps) => ({
  steps,
  bpm: 120,
  tracks: [],
  cycle: 0,
  side: [],
  connected: true,
  sideConnected: false,
})
const gates = ['repeat', 'once', 'hold', 'rest']
let eventCount = 0
for (let k = 0; k < 24; k++) {
  const seq = makeNode('m185Sequencer', 'm', 0, 0, { interval: 1, gate: 1, velocity: 1 })
  seq.stages = Array.from({ length: 8 }, (_, index) => ({
    pitch: 40 + ((index * 7 + k) % 28),
    count: (index * 3 + k) % 5,
    gate: gates[(index + k) % 4],
  }))
  const pulses = Array.from({ length: 48 }, (_, i) => tick(i, k % 2 && i % 17 === 13 ? 1 : 0))
  add(
    [
      'm',
      pulses.length,
      ...seq.stages.flatMap((s) => [s.pitch, s.count, gates.indexOf(s.gate)]),
      ...pulses.map((p) => p.flags),
    ],
    (data) => {
      const js = processEvents(seq, pulses, context(pulses.length))
      const events = js.flatMap((n) => [
        n.step,
        n.pitch,
        Math.round(n.velocity * 127),
        n.step + n.length,
        n.pitch,
        0,
      ])
      assert.deepEqual(events, data, 'M185 step, pitch, velocity or gate disagreement for case ' + k)
      eventCount += events.length / 3
    },
  )
}
// Compare the combining logic in a common bitmask domain. These are test
// masks, not a claim that the two applications serialize the same flag IDs.
for (const incoming of [0, 1, 5, 23, 63, 127])
  for (const flag of [0, 1, 2, 4, 5, 6, 7])
    for (const replace of [0, 1]) {
      const node = makeNode('pulseFlag', 'p', 0, 0, { flag, replace })
      add(['p', incoming, flag === 7 ? 0 : 1 << flag, replace], ([expected]) => {
        const [out] = processEvents(node, [tick(0, incoming)], context(1))
        assert.equal(out.flags, expected, 'Pulse flag combine or replace')
      })
    }
for (let x = 0; x < 8; x++)
  for (let y = 0; y < 8; y++)
    for (const horizontal of [0, 1]) {
      const { id, value } = sliderIndex(x, y, !!horizontal)
      add(['g', x, y, horizontal], ([index, voltage]) => {
        assert.equal(id, 's' + index)
        assert.ok(Math.abs(value - voltage) < 1e-6, 'Grid control at ' + [x, y, horizontal])
      })
    }
for (const [index, length] of lengths.entries())
  for (const measure of [0.125, 0.3125, 1.125, 2.375, 13.125, 23.6875, 129.125]) {
    add(['c', length, measure], ([expected]) => {
      const node = makeNode('curveLooper', 'c', 0, 0, { span: index + 1 })
      node.curve = [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ]
      phaseCases.push({ node, measure, expected })
    })
  }
const result = runReference(rows)
assert.equal(result.length, checks.length)
result.forEach((line, i) => checks[i](line.trim().split(/\s+/).map(Number)))
const script = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: "import {modUnit} from './src/voices-cv.ts'; window.modUnit=modUnit",
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
})
const browser = await chromium.launch({
  channel: process.env.WIRELUDE_BROWSER || process.env.BROWSER || 'chrome',
  headless: true,
})
try {
  const page = await browser.newPage({ offline: true })
  await page.addScriptTag({ content: script.outputFiles[0].text })
  const diff = await page.evaluate(async (cases) => {
    const errors = []
    for (const { node, measure, expected } of cases) {
      const ctx = new OfflineAudioContext(1, 128, 48000)
      const u = window.modUnit(ctx, node, 120, 0, measure * 2, 4)
      u.output.connect(ctx.destination)
      const observed = (await ctx.startRendering()).getChannelData(0)[0]
      u.dispose()
      errors.push(Math.abs(observed - expected))
    }
    return Math.max(...errors)
  }, phaseCases)
  assert.ok(diff < 0.0001, 'Curve Looper max phase error ' + diff)
  console.log('Bespoke v1.3.0 · 6 compiled methods · ' + browser.version(), {
    m185Programs: 24,
    pulses: 24 * 48,
    eventCount,
    flagCombinations: 84,
    gridPositions: 128,
    curveLengths: lengths.length,
    curvePhases: phaseCases.length,
    maxPhaseError: diff,
  })
} finally {
  await browser.close()
}
