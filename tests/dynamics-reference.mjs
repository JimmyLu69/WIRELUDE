// Optional native check. node tests/dynamics-reference.mjs [path/to/Source | --fetch]
// Independent of the regular analytical tests: each test runs the original
// v1.3.0 envelope detector and effect bodies in a minimal C++17 audio host.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { compressor, delay, rates, stereo, withDynamics } from './dynamics.browser.mjs'
const hashes = {
  'Compressor.cpp': 'e24f681255ed6a8f24212846d1674a4fd398451d33a2db69ffc06a7c25d58025',
  'Compressor.h': '4d34376399cff91a30c764e9a6cdcd647bbd644eaeeebe7f638022b17a9e1f60',
  'DelayEffect.cpp': '151ca4acac67ddaab4b4a6561af2b52152537c53541bd4165a33e595b9478d7d',
  'DelayEffect.h': 'f9204f55da85c20757c59e5d32ccd405e756db6b1d3b54793583893597c51cc8',
}
const base = 'https://raw.githubusercontent.com/BespokeSynth/BespokeSynth/v1.3.0/Source/'
const dirArg = process.argv[2] ?? '.wirelude/reference/Source'
const upstream = {}
await Promise.all(
  Object.entries(hashes).map(async ([file, digest]) => {
    let data
    if (dirArg === '--fetch') {
      const response = await fetch(base + file, { signal: AbortSignal.timeout(20000) })
      assert.ok(response.ok, file + ' ' + response.status)
      data = await response.text()
    } else data = readFileSync(join(dirArg, file), 'utf8')
    const text = data.replaceAll('\r\n', '\n')
    assert.equal(createHash('sha256').update(text).digest('hex'), digest, file)
    upstream[file] = text
  }),
)
function between(file, first, last) {
  const text = upstream[file]
  const start = text.indexOf(first)
  const end = last ? text.indexOf(last, start) : text.length
  assert.ok(start >= 0 && end > start, first + '…' + last)
  return text.slice(start, end)
}

// All parameters are settled: this fixture checks DSP, not UI ramp timing,
// transport rescheduling or the special feedback-module graph mode. The host
// supplies 128-frame stereo buffers, a history read relative to the next write
// position, and the selected transport duration. No upstream code is bundled.
const cpp = String.raw`
#include <cassert>
#include <algorithm>
#include <cmath>
#include <fstream>
#include <vector>
using namespace std;
#define PROFILER(...)
#define MAX(a,b) ((a)>(b)?(a):(b))
#define JUCE_UNDENORMALISE(v) ((void)0)
int gSampleRate, gBufferSize=128;
double gSampleRateMs,gInvSampleRateMs;
float ofLerp(float a,float b,float t){return a+(b-a)*t;}
int ofClamp(int x,int a,int b){return clamp(x,a,b);}
float ofClamp(float x,float a,int b){return clamp(x,a,float(b));}
struct ChannelBuffer{
  float *l,*r;
  int BufferSize()const{return gBufferSize;}
  int NumActiveChannels()const{return 2;}
  float* GetChannel(int ch){return ch?r:l;}
};
struct History{
  vector<float> data[2];
  int size;
  History(int n):size(n){}
  int Size()const{return size;}
  void SetNumChannels(int count){assert(count==2);}
  void Write(float sample,int ch){data[ch].push_back(sample);}
  float GetSample(int ago,int ch){
    assert(ago>=1&&ago<size);
    int i=int(data[ch].size())-ago;
    return i<0?0:data[ch][i];
  }
};
struct Host{
  bool mEnabled=true;
  void ComputeSliders(int){}
};
${between('Compressor.h', 'static const double DC_OFFSET', 'class Compressor :')}
${between('Compressor.cpp', 'namespace\n{', 'Compressor::Compressor()')}
struct Compressor:Host{
  float mMix,mDrive,mThreshold,mRatio,mAttack,mRelease,mLookahead,mOutputAdjust;
  double mCurrentInputDb=0,mOutputGain=1,envdB_=DC_OFFSET;
  AttRelEnvelope mEnv;
  History mDelayBuffer;
  Compressor();
  void ProcessAudio(double,ChannelBuffer*);
};
${between('Compressor.cpp', 'Compressor::Compressor()', 'void Compressor::CreateUIControls')}
${between('Compressor.cpp', 'void Compressor::ProcessAudio', 'void Compressor::DrawModule')}
${between('Compressor.cpp', 'EnvelopeDetector::EnvelopeDetector(')}
${between('DelayEffect.h', '#define DELAY_BUFFER_SIZE', 'class DelayEffect :')}
struct Ramp{
  float target=0;
  void Start(double,float value,double){target=value;}
  float Value(double){return target;}
};
struct Slider{void* GetModulator(){return nullptr;}} slider;
struct Clock{
  float ms;
  float GetDuration(int){return ms;}
} transport;
Clock* TheTransport=&transport;
const int kInterval_None=0;
struct DelayEffect:Host{
  float mDelay,mFeedback;
  bool mEcho,mAcceptInput,mDry,mInvert,mFeedbackModuleMode=false;
  int mInterval;
  Slider* mDelaySlider=&slider;
  History mDelayBuffer;
  Ramp mDelayRamp,mAmountRamp;
  DelayEffect();
  float GetMinDelayMs() const;
  void ProcessAudio(double,ChannelBuffer*);
};
${between('DelayEffect.cpp', 'DelayEffect::DelayEffect()', 'void DelayEffect::CreateUIControls')}
${between('DelayEffect.cpp', 'void DelayEffect::ProcessAudio', 'void DelayEffect::DrawModule')}
${between('DelayEffect.cpp', 'float DelayEffect::GetMinDelayMs', 'void DelayEffect::SetEnabled')}
int main(){
  ifstream input("cases.f32",ios::binary);
  ofstream output("results.f32",ios::binary);
  float row[11];
  while(input.read(reinterpret_cast<char*>(row),sizeof(row))){
    int frames=int(row[2]);
    gSampleRate=int(row[1]);
    gSampleRateMs=gSampleRate/1000.0;
    gInvSampleRateMs=1.0/gSampleRateMs;
    vector<float> pcm(frames*2);
    if(!input.read(reinterpret_cast<char*>(pcm.data()),pcm.size()*sizeof(float)))return 2;
    Compressor comp;
    DelayEffect delay;
    if(row[0]==0){
      comp.mThreshold=row[3];comp.mRatio=row[4];comp.mMix=row[5];comp.mDrive=row[6];
      comp.mAttack=row[7]*1000;comp.mRelease=row[8]*1000;
      comp.mLookahead=row[9];comp.mOutputAdjust=row[10];
      comp.mEnv.setAttack(comp.mAttack);
      comp.mEnv.setRelease(comp.mRelease);
    }else{
      delay.mFeedback=row[3];delay.mDelay=row[4]*1000;
      delay.mDelayRamp.target=delay.mDelay;
      delay.mEcho=row[5];delay.mInvert=row[6];delay.mDry=row[7];delay.mAcceptInput=row[8];
      delay.mInterval=row[9]>0;transport.ms=row[9];
    }
    for(int i=0;i<frames;i+=128){
      ChannelBuffer block{pcm.data()+i,pcm.data()+i+frames};
      if(!row[0])comp.ProcessAudio(i*gInvSampleRateMs,&block);
      else{
        if(i==int(row[10]))delay.mAcceptInput=false;
        delay.ProcessAudio(i*gInvSampleRateMs,&block);
      }
    }
    if(!output.write(reinterpret_cast<const char*>(pcm.data()),pcm.size()*sizeof(float)))return 3;
  }
  return input.eof()?0:1;
}
`
function compileAndRun(dir) {
  const run = (bin, args, input) => {
    const proc = spawnSync(bin, args, {
      cwd: dir,
      input,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
    })
    if (proc.error) throw proc.error
    assert.equal(proc.status, 0, proc.stdout + '\n' + proc.stderr)
    return proc.stdout
  }
  writeFileSync(join(dir, 'probe.cpp'), cpp)
  if (process.platform === 'win32') {
    const vswhere = join(
      process.env['ProgramFiles(x86)'],
      'Microsoft Visual Studio',
      'Installer',
      'vswhere.exe',
    )
    const vs = run(vswhere, [
      '-latest',
      '-products',
      '*',
      '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property',
      'installationPath',
    ]).trim()
    const env = join(vs, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
    assert.ok(vs && existsSync(env) && !/[%"\r\n]/.test(env), 'Visual Studio C++ tools required')
    run(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/q'],
      'call "' +
        env +
        '" >nul\r\nif errorlevel 1 exit /b 1\r\ncl /nologo /std:c++17 /fp:strict /EHsc /Fe:probe.exe probe.cpp\r\nexit /b %errorlevel%\r\n',
    )
    run(join(dir, 'probe.exe'), [])
  } else {
    run('c++', ['-std=c++17', '-ffp-contract=off', 'probe.cpp', '-o', 'probe'])
    run(join(dir, 'probe'), [])
  }
}

const cases = []
for (const rate of rates) {
  const frames = 8192
  const data = stereo(frames, [
    [0, 1, -0.75],
    [127, -0.9, 0.75],
    [128, 0.42, -0.125],
    [5300, -0.375, 0.25],
  ])
  for (let i = 140; i < 2900; ++i) {
    data[i] = 0.31 * Math.cos(i * 0.15)
    data[frames + i] = i < 720 ? -0.03125 : 0.81 * Math.sin(0.0005 * i * i)
  }
  for (const overrides of [
    {},
    { mix: 0, lookahead: 50 },
    { attack: 0.015, release: 0.1, mix: 0.5, drive: 1.625, makeup: 0.875, ratio: 2.5, lookahead: 0 },
    { threshold: -60, drive: 0.25, attack: 0.002, release: 0.0001, ratio: 40, lookahead: 5.5 },
    { threshold: 0, ratio: 1, attack: 0.05, release: 0.5, drive: 2, makeup: 0.625, lookahead: 0.1 },
  ]) {
    const p = { ...compressor, ...overrides }
    cases.push({
      kind: 'compressor',
      rate,
      params: p,
      data,
      header: [
        0,
        rate,
        frames,
        p.threshold,
        p.ratio,
        p.mix,
        p.drive,
        p.attack,
        p.release,
        p.lookahead,
        p.makeup,
      ],
    })
  }
  for (const overrides of [
    {},
    { invert: 1, direct: 0 },
    { repeat: 0, direct: 0, feedback: 0.875, time: 1 / 256 },
    { repeat: 0, direct: 0, freeze: 256, feedback: 0.625 },
    { direct: 0, feedback: 1, time: 0.0001, repeat: 0 },
    { direct: 0, sync: 1, feedback: 0.75 },
    { accept: 0, repeat: 0, direct: 1 },
  ]) {
    const { freeze = -1, ...settings } = overrides
    const p = { ...delay, ...settings }
    cases.push({
      kind: 'delay',
      rate,
      params: p,
      data,
      events: freeze < 0 ? [] : [[freeze, { accept: 0 }]],
      header: [
        1,
        rate,
        frames,
        p.feedback,
        p.time,
        p.repeat,
        p.invert,
        p.direct,
        p.accept,
        p.sync ? 62.5 : 0,
        freeze,
      ],
    })
  }
}
const root = resolve(tmpdir())
const dir = mkdtempSync(join(root, 'wirelude-dynamics-'))
try {
  const bytes = Buffer.concat(
    cases.flatMap(({ header, data }) => [
      Buffer.from(new Float32Array(header).buffer),
      Buffer.from(data.buffer),
    ]),
  )
  writeFileSync(join(dir, 'cases.f32'), bytes)
  compileAndRun(dir)
  const result = readFileSync(join(dir, 'results.f32'))
  const native = new Float32Array(result.buffer, result.byteOffset, result.length / 4)
  const stats = {}
  let offset = 0
  await withDynamics(async (render) => {
    for (const test of cases) {
      const out = await render(test)
      let peak = 0,
        error = 0,
        power = 0
      for (const sample of out) {
        const y = native[offset++]
        const difference = sample - y
        peak = Math.max(peak, Math.abs(difference))
        error += difference * difference
        power += y * y
      }
      const relative = Math.sqrt(error / power)
      const row = (stats[test.kind + ' ' + test.rate] ??= { cases: 0, peak: 0, relative: 0 })
      row.cases++
      row.peak = Math.max(row.peak, peak)
      row.relative = Math.max(row.relative, relative)
      assert.ok(
        power > 0 && peak < 5e-6 && relative < 3e-6,
        JSON.stringify({ rate: test.rate, params: test.params, peak, relative }),
      )
    }
  })
  assert.equal(offset, native.length)
  console.table(stats)
  console.log(cases.length, 'checks,', offset, 'samples, native compressor and delay vs browser')
} finally {
  if (dirname(dir) === root && basename(dir).startsWith('wirelude-dynamics-'))
    rmSync(dir, { recursive: true, force: true })
}
