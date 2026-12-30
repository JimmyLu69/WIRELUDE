// node tests/filters-reference.mjs [path/to/BespokeSynth/Source | --fetch]
// Compile the exact filter classes, EQ constructor, delay tap and pan laws
// in a temporary directory. No source is loaded into the shipped worklet.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { toolchain } from './room-compile.mjs'
import { impulse, withRoom } from './room-fixture.mjs'

const hashes = {
  'BiquadFilter.cpp': '6a5eac874bc82892ec484cdfa27663f6bce9a27d9fbe7cdc59a80c7e0e5cb98f',
  'BiquadFilter.h': 'd9e9475d22f6c2c0a80039db27133ba69d81743b0027a4995b8376e8d13d64a7',
  'FilterButterworth24db.cpp': 'a81f25cd451857f09d24b4ba3c62d79173736e8784b6991215009515e3b1053d',
  'FilterButterworth24db.h': '7d0eab52fae52d81b88c830eb70fcfc1a6440c780549742f597d4e69b957d395',
  'MultitapDelay.cpp': '035754d5619d8d31d4ffc84852abfe92f85d286f1c39ab5bfd43481b582f4cc2',
  'SynthGlobals.cpp': 'f13995f81b80e6ed790803c0e9f5058deb5cc1c1d604e9137b4fe222aee87176',
  'EQEffect.cpp': '9aa1aeeaf4a2875d07c1f89f1517ef01c04ea5a00aecce6a2a5670b101245929',
}
const base = 'https://raw.githubusercontent.com/BespokeSynth/BespokeSynth/v1.3.0/Source/'
const root = resolve(tmpdir())
const dir = mkdtempSync(join(root, 'wirelude-filter-'))
const arg = process.argv[2] || '.wirelude/reference/Source'
const { readSource, run, compile } = toolchain(dir)
const header = String.raw`
#pragma once
#include <algorithm>
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif
template<class T, class A, class B> T ofClamp(T x, A a, B b) {
  return std::clamp(x, T(a), T(b));
}
extern int gSampleRate;
`

const harness = String.raw`
#include <fstream>
#include <vector>
#include <cstdlib>
#include "BiquadFilter.h"
#include "FilterButterworth24db.h"
int gSampleRate;
const int gBufferSize = 128;
double gInvSampleRateMs;
struct ChannelBuffer {
  static constexpr int kMaxNumChannels = 2;
  float data[2][128]{};
  float* GetChannel(int ch) { return data[ch]; }
};
const int NUM_EQ_FILTERS = 8;
struct EQEffect {
  struct Bank { BiquadFilter mBiquad[8]; };
  Bank mBanks[2];
  EQEffect();
};
// Minimal host storage with a next-write cursor, as in RollingBuffer.
struct Storage {
  std::vector<float> pcm;
  int head = 0;
  Storage() : pcm(gSampleRate * 10) {}
  int Size() { return int(pcm.size() / 2); }
  int index(int ago, int ch) { return ch * Size() + (head + Size() - ago) % Size(); }
  float GetSample(int ago, int ch) { return pcm[index(ago,ch)]; }
  void Accum(int ago, float v, int ch) { pcm[index(ago,ch)] += v; }
};
struct MultitapDelay {
  struct DelayTap {
    float mDelayMs, mGain, mFeedback, mPan;
    MultitapDelay* mOwner;
    ChannelBuffer mTapBuffer;
    void Process(float*, int, int);
  };
  Storage mDelayBuffer;
  DelayTap taps[4];
};
#include "methods.inc"
int main(int argc, char** argv) {
  if (argc < 5) return 1;
  gSampleRate = std::atoi(argv[1]);
  gInvSampleRateMs = 1000.0 / gSampleRate;
  const int n = std::atoi(argv[2]);
  const std::string kind(argv[3]);
  std::vector<float> data(2*n);
  std::ifstream in("input.f32", std::ios::binary);
  if (!in.read(reinterpret_cast<char*>(data.data()), 2*n*sizeof(float))) return 2;
  auto val = [&](int j) { return std::strtof(argv[4+j], nullptr); };
  if (kind == "basicEq") {
    EQEffect eq;
    for (int c=0; c<2; ++c) for (int b=0; b<8; ++b) {
      BiquadFilter& f = eq.mBanks[c].mBiquad[b];
      f.mDbGain = val(b);
      f.UpdateFilterCoeff();
      f.Filter(data.data()+c*n,n);
    }
  } else if (kind == "multiTapDelay") {
    MultitapDelay host;
    for (int t=0; t<4; ++t) {
      auto& tap = host.taps[t];
      tap.mOwner = &host;
      tap.mDelayMs = val(t*4);
      tap.mGain = val(t*4+1);
      tap.mFeedback = val(t*4+2);
      tap.mPan = val(t*4+3);
    }
    auto& buf = host.mDelayBuffer;
    for (int j=0; j<n; j+=128) {
      buf.head = (buf.head+128) % buf.Size();
      for (int c=0; c<2; ++c) for (int i=0; i<128; ++i) {
        auto& dry = data[c*n+j+i];
        buf.pcm[buf.index(128-i,c)] = dry;
        dry *= val(16);
      }
      for (int i=0; i<128; ++i) for (int c=0; c<2; ++c)
        for (auto& tap : host.taps) tap.Process(&data[c*n+j+i],i,c);
    }
  } else for (int c=0; c<2; ++c) {
    BiquadFilter biquad;
    CFilterButterworth24db butter;
    const FilterType types[]={kFilterType_Lowpass,kFilterType_Highpass,kFilterType_Bandpass,
      kFilterType_Notch,kFilterType_Peak,kFilterType_LowShelf,kFilterType_HighShelf,kFilterType_Allpass};
    biquad.SetFilterType(types[int(val(0))]);
    biquad.mDbGain = val(3);
    biquad.SetFilterParams(val(1), val(2));
    biquad.UpdateFilterCoeff();
    butter.Set(val(1),val(2));
    const float dry = val(0) == 0 ? ofClamp((val(1)-3000)/1000,0,1) : 0;
    for (int i=0; i<n; ++i) {
      auto& v = data[c*n+i];
      const float filtered = kind == "biquad" ? biquad.Filter(v) : butter.Run(v);
      v = v*dry + filtered*(1-dry);
    }
  }
  std::ofstream out("output.f32", std::ios::binary);
  return out.write(reinterpret_cast<const char*>(data.data()),data.size()*sizeof(float)) ? 0 : 3;
}
`

function method(source, signature) {
  const start = source.indexOf(signature)
  const end = source.indexOf('\n}', start)
  assert.ok(start >= 0 && end > start)
  return source.slice(start, end + 2)
}

async function buildCpp() {
  const src = {}
  for (const [file, hash] of Object.entries(hashes)) {
    src[file] = await readSource(arg, base, file, hash)
    if (/^(Biquad|FilterButterworth)/.test(file)) writeFileSync(join(dir, file), src[file])
  }
  writeFileSync(join(dir, 'OpenFrameworksPort.h'), header)
  writeFileSync(join(dir, 'SynthGlobals.h'), '#include "OpenFrameworksPort.h"\n')
  writeFileSync(
    join(dir, 'methods.inc'),
    [
      method(src['EQEffect.cpp'], 'EQEffect::EQEffect()'),
      method(src['SynthGlobals.cpp'], 'float GetLeftPanGain('),
      method(src['SynthGlobals.cpp'], 'float GetRightPanGain('),
      method(src['MultitapDelay.cpp'], 'void MultitapDelay::DelayTap::Process('),
    ].join('\n'),
  )
  writeFileSync(join(dir, 'runner.cpp'), harness)
  return compile(['runner.cpp', 'BiquadFilter.cpp', 'FilterButterworth24db.cpp'])
}

function cases() {
  const eq = [1, -2, 4, -3, 6, 0, -7, 3.5]
  const result = [['basicEq', Object.fromEntries(eq.map((v, i) => ['band' + (i + 1), v])), eq]]
  for (let type = 0; type < 8; ++type) {
    const frequency = 1200 + type * 108,
      q = 0.38 + type * 0.37
    const gain = type % 2 ? -8 : 7.5
    result.push(['biquad', { type, frequency, q, gain }, [type, frequency, q, gain]])
  }
  result.push(['biquad', { type: 0, frequency: 3625, q: 1.8 }, [0, 3625, 1.8, 0]])
  for (const [cutoff, q] of [
    [20, 0],
    [1750, 0.62],
    [3300, 0.3],
  ]) {
    result.push(['butterworth', { type: 0, cutoff, q }, [0, cutoff, q, 0]])
  }
  const taps = [
    [11.25, 0.65, 0.4, -0.75],
    [23, 0.22, 0.32, 0.43],
    [31.5, 0.38, 0.27, 1],
    [56, 0.36, 0.1, -1],
  ]
  const params = { dry: 0.3, mix: 1 }
  for (const [i, [ms, level, feed, pan]] of taps.entries()) {
    params['time' + (i + 1)] = ms / 1000
    params['gain' + (i + 1)] = level
    params['feedback' + (i + 1)] = feed
    params['pan' + (i + 1)] = pan
  }
  result.push(['multiTapDelay', params, [...taps.flat(), params.dry]])
  return result
}

try {
  const executable = await buildCpp()
  await withRoom(async (render) => {
    for (const rate of [44100, 48000, 96000]) {
      const frames = 16384
      const signal = impulse(frames)
      signal[frames + 197] = -0.68
      signal[388] = 0.3
      signal[frames + 388] = 0.2
      writeFileSync(join(dir, 'input.f32'), Buffer.from(signal.buffer))
      const metrics = {}
      for (const [kind, params, args] of cases()) {
        run(executable, [rate, frames, kind, ...args].map(String))
        const b = readFileSync(join(dir, 'output.f32'))
        const ref = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4)
        const out = await render(rate, signal, { mode: 1, ...params }, { kind })
        let peak = 0,
          energy = 0,
          error = 0
        for (let i = 0; i < out.length; ++i) {
          const diff = out[i] - ref[i]
          peak = Math.max(peak, Math.abs(diff))
          energy += ref[i] ** 2
          error += diff ** 2
        }
        const relative = Math.sqrt(error / energy)
        const m = (metrics[kind] ??= { maxAbs: 0, relativeRms: 0 })
        m.maxAbs = Math.max(m.maxAbs, peak)
        m.relativeRms = Math.max(m.relativeRms, relative)
        assert.ok(
          energy > 0 && relative < (kind === 'butterworth' ? 0.0004 : 0.00001),
          JSON.stringify({ rate, kind, params, relative, peak }),
        )
      }
      console.log(rate, metrics)
    }
  })
} finally {
  if (dirname(dir) === root && basename(dir).startsWith('wirelude-filter-'))
    rmSync(dir, { recursive: true, force: true })
}
