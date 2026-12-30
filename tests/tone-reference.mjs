// Optional. node tests/tone-reference.mjs [path/to/Source | --fetch]
// Compile only the checked upstream methods into a disposable test driver.
// No upstream DSP bodies are stored in this repository or shipped to the page.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const base = 'https://raw.githubusercontent.com/BespokeSynth/BespokeSynth/v1.3.0/Source/'
const hashes = {
  DistortionEffect: 'f6a99acf224e70fe69ece85243464f4b9a3517e9451a8c917f767c6753e8a73d',
  BitcrushEffect: '16e8f8f5587633ba3a711edc05ef4ccb54a3799aa7affa06bd72e209f97b7069',
  PeakTracker: 'a8becf36e7e41fa104200c559c5aa0e4df8d297da23dee83761d679eb5824458',
  Oscillator: '01522d3fc8996499239fc28039d745e937885553e513d90075662740746501fa',
  SynthGlobals: 'f13995f81b80e6ed790803c0e9f5058deb5cc1c1d604e9137b4fe222aee87176',
}
const arg = process.argv[2] ?? '.wirelude/reference/Source'
const source = {}
await Promise.all(
  Object.entries(hashes).map(async ([name, hash]) => {
    const file = name + '.cpp'
    let text
    if (arg === '--fetch') {
      const response = await fetch(base + file, { signal: AbortSignal.timeout(20000) })
      assert.ok(response.ok, file + ' HTTP ' + response.status)
      text = await response.text()
    } else text = readFileSync(join(arg, file), 'utf8')
    text = text.replaceAll('\r\n', '\n')
    assert.equal(createHash('sha256').update(text).digest('hex'), hash, 'Unexpected v1.3.0 file ' + file)
    source[name] = text
  }),
)
function extract(name, signature) {
  const text = source[name]
  const begin = text.indexOf('\n' + signature)
  const end = text.indexOf('\n}', begin)
  assert.ok(begin >= 0 && end > begin, 'Missing method ' + signature)
  return text.slice(begin + 1, end + 2)
}

// Provide the buffer, parameters, math constants and non-DSP host interfaces.
// Abort on the two unsupported paths rather than manufacturing a comparison:
// random oscillator draws and the optional analogue DC-removal high-pass.
const cpp = String.raw`
#include <cmath>
#include <cstdlib>
#include <algorithm>
#include <limits>
#include <fstream>
#include <cassert>
#include <vector>
using namespace std;
#define PROFILER(...)
constexpr float FPI = 3.14159265358979323846f, FTWO_PI = 2 * FPI;
float gSampleRate = 48000;
double gTime = 0;
float ofClamp(float v,float low,float high) { return clamp(v,low,high); }
float ofRandom(int,int){ abort(); }
struct ChannelBuffer {
  float *l,*r;
  int BufferSize() const {return 128;}
  int NumActiveChannels() const {return 2;}
  float* GetChannel(int ch){return ch?r:l;}
};
struct PeakTracker {
  float mDecayTime=.1f, mPeak=0, mLimit=-1;
  double mHitLimitTime=0;
  void Process(float*,int);
  float GetPeak(){return mPeak;}
};
struct Host {
  bool mEnabled=true;
  void ComputeSliders(int){}
};
struct DistortionEffect:Host {
  enum { kClean,kWarm,kDirty,kSoft,kAsymmetric,kFold,kGrungy };
  int mType;
  float mClip,mGain,mPreamp,mFuzzAmount;
  bool mRemoveInputDC=false;
  struct Bypass { void Filter(float*,int){abort();} } mDCRemover[2];
  PeakTracker mPeakTracker[2];
  void ProcessAudio(double,ChannelBuffer*);
  void SetClip(float);
};
struct BitcrushEffect:Host {
  float mCrush,mDownsample;
  int mSampleCounter[2]{};
  float mHeldDownsample[2]{};
  void ProcessAudio(double,ChannelBuffer*);
};
struct Oscillator {
  enum { kOsc_Sin,kOsc_Tri,kOsc_Saw,kOsc_Square,kOsc_NegSaw,kOsc_Random };
  int mType;
  float mPulseWidth, mSoften, mShuffle;
  float Value(float) const;
  float SawSample(float) const;
};
${extract('SynthGlobals', 'float Bias(')}
${extract('Oscillator', 'float Oscillator::Value(')}
${extract('Oscillator', 'float Oscillator::SawSample(')}
${extract('PeakTracker', 'void PeakTracker::Process(')}
${extract('DistortionEffect', 'void DistortionEffect::ProcessAudio(')}
${extract('DistortionEffect', 'void DistortionEffect::SetClip(')}
${extract('BitcrushEffect', 'void BitcrushEffect::ProcessAudio(')}
int main(){
  ifstream input("cases.f32",ios::binary);
  ofstream output("results.f32",ios::binary);
  float header[7];
  while(input.read(reinterpret_cast<char*>(header),sizeof(header))){
    int kind=int(header[0]), variant=int(header[1]), length=int(header[2]);
    gSampleRate=header[3];
    vector<float> data(length);
    if(!input.read(reinterpret_cast<char*>(data.data()),length*sizeof(float)))return 2;
    if (kind==0) {
      Oscillator osc{variant,header[4],header[5],header[6]};
      for(float& point:data) point=osc.Value(point * FTWO_PI);
    }else{
      DistortionEffect dist;
      dist.mType=variant; dist.mPreamp=header[4]; dist.SetClip(header[5]); dist.mFuzzAmount=header[6];
      BitcrushEffect bits;
      bits.mCrush=25-variant; bits.mDownsample=header[4];
      int frames=length/2;
      if(frames%128)return 3;
      for(int i=0;i<frames;i+=128){
        ChannelBuffer block{data.data()+i,data.data()+i+frames};
        gTime=i*1000.0/gSampleRate;
        if(kind==1)dist.ProcessAudio(gTime,&block);
        else bits.ProcessAudio(gTime,&block);
      }
    }
    if(!output.write(reinterpret_cast<const char*>(data.data()),length*sizeof(float)))return 4;
  }
  return input.eof()?0:5;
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

function stimulus() {
  const frames = 1024
  const data = new Float32Array(frames * 2)
  for (let i = 0; i < frames; i++) {
    // Different left/right levels and silent regions exercise block peak
    // tracking and hold continuity, including non-divisors of a 128-frame block.
    data[i] =
      i < 512
        ? 0.95 * Math.sin(0.157 * i) + 0.18 * Math.cos(0.0012 * i * i)
        : i < 768
          ? 0.041 * Math.sin(0.73 * i)
          : 0
    data[frames + i] = i < 360 ? (0.39 * ((i % 89) - 44)) / 44 : i > 900 ? 0.73 * Math.cos(0.29 * i) : 0
  }
  data[127] = 1.125
  data[129] = -0.84375
  data[frames + 375] = -0.875
  return data
}
const cases = []
const phases = Float32Array.from({ length: 2048 }, (_, i) => (i + 0.375) / 1024)
for (const [wave, name] of ['sine', 'triangle', 'saw', 'square', 'reverse saw'].entries()) {
  // Deliberately sample inside a cycle rather than on the discontinuity,
  // where float32 radians and double cycles can land on opposite sides.
  for (const [pulse, soften, shuffle] of [
    [0.5, 0, 0],
    [0.36, 0, 0.19],
    [0.63, 0.4, 0.38],
    [0.81, 0.17, 0.65],
  ]) {
    cases.push({
      kind: 0,
      name,
      rate: 48000,
      variant: wave,
      settings: [pulse, soften, shuffle],
      input: phases,
    })
  }
}
const input = stimulus()
for (const rate of [44100, 48000]) {
  for (const [shape, name] of ['clean', 'warm', 'dirty', 'soft', 'asym', 'fold', 'grungy'].entries()) {
    for (const [drive, clip, fuzz] of [
      [1, 1, 0],
      [4.5, 0.625, 0],
      [2.25, 0.875, rate === 48000 ? 0.09 : -0.09],
    ]) {
      cases.push({ kind: 1, name, rate, variant: shape, settings: [drive, clip, fuzz], input })
    }
  }
  for (const [bits, hold] of [
    [1, 1],
    [5, 3],
    [8, 13],
    [16, 40],
    [24, 7],
  ]) {
    cases.push({ kind: 2, name: 'bitcrush', rate, variant: bits, settings: [hold, 1, 0], input })
  }
}

async function render(page, test) {
  const { kind, settings, variant, rate, input } = test
  return page.evaluate(
    async ({ kind, settings, variant, rate, points }) => {
      if (kind === 0) return points.map((x) => engine.cycleSample(x, variant, ...settings))
      const name = kind === 1 ? 'distortion' : 'bitcrush'
      const frames = points.length / 2
      const ctx = new OfflineAudioContext(2, frames, rate)
      await engine.prepareEffects(ctx)
      const params = Object.fromEntries(
        Object.entries(engine.effectSpecs[name].params).map(([k, s]) => [k, s.initial]),
      )
      const [drive, clip, fuzz] = settings
      Object.assign(
        params,
        { mode: 1, mix: 1 },
        kind === 1
          ? { center: 0, bias: 0, level: 1, shape: variant, drive, clip, fuzz }
          : { bits: variant, hold: drive },
      )
      const fx = engine.createEffect(ctx, { kind: name, id: 'u', params }, 120)
      if (!(fx.output instanceof AudioWorkletNode)) throw Error('Expected real worklet ' + name)
      const src = ctx.createBufferSource()
      src.buffer = ctx.createBuffer(2, frames, rate)
      const data = new Float32Array(points)
      src.buffer.copyToChannel(data.subarray(0, frames), 0)
      src.buffer.copyToChannel(data.subarray(frames), 1)
      src.connect(fx.input)
      fx.output.connect(ctx.destination)
      src.start()
      try {
        const result = await ctx.startRendering()
        return [...result.getChannelData(0), ...result.getChannelData(1)]
      } finally {
        fx.dispose()
      }
    },
    { kind, settings, variant, rate, points: Array.from(input) },
  )
}

const root = resolve(tmpdir())
const dir = mkdtempSync(join(root, 'wirelude-tone-'))
try {
  const bytes = Buffer.concat(
    cases.flatMap(({ kind, variant, input, rate, settings }) => [
      Buffer.from(new Float32Array([kind, variant, input.length, rate, ...settings]).buffer),
      Buffer.from(input.buffer),
    ]),
  )
  writeFileSync(join(dir, 'cases.f32'), bytes)
  compileAndRun(dir)
  const data = readFileSync(join(dir, 'results.f32'))
  const ref = new Float32Array(data.buffer, data.byteOffset, data.length / 4)
  const script = await build({
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'engine',
    stdin: {
      resolveDir: process.cwd(),
      contents:
        "export { cycleSample } from './src/voices-analog.ts';export {createEffect,effectSpecs,prepareEffects} from './src/effects.ts'",
    },
  })
  const browser = await chromium.launch({
    channel: process.env.WIRELUDE_BROWSER || process.env.BROWSER || 'chrome',
    args: ['--mute-audio'],
  })
  try {
    const page = await browser.newPage({ offline: true })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(new URL('./effects-host.html', import.meta.url).href)
    await page.addScriptTag({ content: script.outputFiles[0].text })
    const reports = {}
    let offset = 0
    for (const test of cases) {
      const out = await render(page, test)
      assert.equal(out.length, test.input.length)
      let peak = 0,
        error = 0,
        energy = 0
      for (const sample of out) {
        const expected = ref[offset++]
        const delta = sample - expected
        peak = Math.max(peak, Math.abs(delta))
        energy += expected ** 2
        error += delta ** 2
      }
      assert.ok(energy > 1e-6 && Number.isFinite(peak), test.name)
      const relative = Math.sqrt(error / energy)
      const group = (reports[test.name] ??= { cases: 0, peak: 0, relative: 0 })
      group.cases++
      group.peak = Math.max(group.peak, peak)
      group.relative = Math.max(group.relative, relative)
      // Float32 angles and pulse bias amplify roundoff near corners. The
      // integer bit depths and truncation on the other hand should be exact.
      const absoluteLimit = [3e-5, 5e-6, 0][test.kind]
      const relativeLimit = [3e-6, 2e-6, 0][test.kind]
      if (peak > absoluteLimit || relative > relativeLimit)
        errors.push(
          JSON.stringify({ ...test, input: undefined, peak, relative, absoluteLimit, relativeLimit }),
        )
    }
    assert.equal(offset, ref.length)
    console.table(reports)
    console.log(cases.length, 'cases,', offset, 'samples, native methods vs browser')
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
} finally {
  if (dirname(dir) === root && basename(dir).startsWith('wirelude-tone-'))
    rmSync(dir, { recursive: true, force: true })
}
