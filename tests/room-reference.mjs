// Optional native comparison, either with a local v1.3.0 checkout or using
// node tests/room-reference.mjs --fetch. Only the hash-pinned Freeverb library
// is compiled. No upstream code or build outputs are kept in the workspace.
import assert from 'node:assert/strict'
import { toolchain } from './room-compile.mjs'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { impulse, preset, withRoom } from './room-fixture.mjs'

const hashes = {
  'src/revmodel.cpp': '85f5b3572a47f92b115ef75a6f133918cad857fb5e8a4a973196203411872a50',
  'src/comb.cpp': '685cd34b84b717f270b28e46b2c62a93c120e68986456bf4965d976868ce29f9',
  'src/allpass.cpp': '5cdcadb8855a33b551fac602da6644c9a5f65da2c085aff904e6e8796695b722',
  'freeverb/revmodel.hpp': 'fe66c13c672cc953ddcbff9a5fb51e642f7a0caeea2a96088762a70945a28b4d',
  'freeverb/tuning.h': '25bf460fcc992eb362ec2c075fbcfee1633c06dee9b58d3ae7aabf5a354af747',
  'freeverb/comb.hpp': 'ef032361c1fbfd6db373e55da34dd600d63083f026d72c3192f19e1f44951e85',
  'freeverb/allpass.hpp': '77825a33a634a26be2b5156b17fd6bd309586a44be2210c16e3d38c0209daed0',
  'freeverb/denormals.h': 'a95a86fafbe2ad732e44983a0eaa9520f71c2101aba870f3c1362e9739f40ee7',
}

// The host wrapper exposes damping and width in percent. Audio is planar,
// stereo and in-place. revmodel itself has no sample rate parameter.
const launcher = String.raw`
#include "revmodel.hpp"
#include <algorithm>
#include <cstdlib>
#include <fstream>
#include <vector>
int main(int argc, char** argv) {
  if (argc != 8) return 1;
  const int n = std::atoi(argv[1]), freeze = std::atoi(argv[7]);
  std::vector<float> data(n * 2);
  std::ifstream in("input.f32", std::ios::binary);
  if (!in.read(reinterpret_cast<char*>(data.data()), data.size() * sizeof(float))) return 2;
  revmodel model;
  model.setroomsize(std::strtof(argv[2], nullptr));
  model.setdamp(std::strtof(argv[3], nullptr));
  model.setwet(std::strtof(argv[4], nullptr));
  model.setdry(std::strtof(argv[5], nullptr));
  model.setwidth(std::strtof(argv[6], nullptr));
  model.update();
  for (int frame = 0; frame < n; frame += 128) {
    if (frame == freeze) {
      model.setmode(1.f);
      model.update();
    }
    float* left = data.data() + frame;
    float* right = left + n;
    model.processreplace(left, right, left, right, std::min(128, n - frame), 1);
  }
  std::ofstream out("output.f32", std::ios::binary);
  return out.write(reinterpret_cast<const char*>(data.data()), data.size() * sizeof(float)) ? 0 : 3;
}
`
const arg = process.argv[2] || '.wirelude/reference/libs/freeverb'
const root = resolve(tmpdir())
const dir = mkdtempSync(join(root, 'wirelude-room-'))
const { run, readSource, compile: buildCpp } = toolchain(dir)

async function compile() {
  const base = 'https://raw.githubusercontent.com/BespokeSynth/BespokeSynth/v1.3.0/libs/freeverb/'
  for (const [file, hash] of Object.entries(hashes)) {
    const source = await readSource(arg, base, file, hash)
    writeFileSync(join(dir, basename(file)), source)
  }
  writeFileSync(join(dir, 'runner.cpp'), launcher)
  const files = ['runner.cpp', 'revmodel.cpp', 'comb.cpp', 'allpass.cpp']
  return buildCpp(files)
}

function cases(rate) {
  const n = rate
  const stereo = impulse(n)
  stereo[n + 229] = -0.75
  stereo[1701] = 0.25
  stereo[n + 1701] = 0.5
  const burst = new Float32Array(2 * n)
  let state = 625
  for (let i = 0; i < Math.floor(n / 5); i++) {
    for (const j of [i, i + n]) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      burst[j] = state / 2 ** 34 - 0.125
    }
  }
  // At unity feedback and zero damping, only the input gate changes at
  // freeze. Keep the ramp interval silent to compare the held state itself.
  const hold = impulse(n)
  hold[n + 9216] = 1
  hold[14257] = -0.375
  return [
    ['impulse', impulse(n), {}],
    ['wide', stereo, { room: 0.915, damp: 0.75, wet: 0.375, dry: 0.25, width: 1 }],
    ['noise', burst, { room: 0.83, damp: 0.82, wet: 0.77, dry: 0, width: 0.42 }],
    ['mono', stereo, { room: 0.35, damp: 1, wet: 0.95, dry: 0, width: 0 }],
    ['held', hold, { room: 1, damp: 0, wet: 1, dry: 0 }, 4096],
  ]
}

try {
  const executable = await compile()
  await withRoom(async (render) => {
    for (const rate of [24000, 44100, 48000, 96000]) {
      for (const [name, input, overrides, freeze = -1] of cases(rate)) {
        const params = { ...preset, ...overrides }
        const { room, damp, wet, dry, width } = params
        writeFileSync(join(dir, 'input.f32'), Buffer.from(input.buffer))
        run(executable, [rate, room, damp * 100, wet, dry, width * 100, freeze].map(String))
        const bytes = readFileSync(join(dir, 'output.f32'))
        const ref = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
        const events = freeze > 0 ? [[freeze, { freeze: 1 }]] : []
        const audio = await render(rate, input, params, { events })
        assert.equal(audio.length, ref.length)
        let peak = 0,
          error = 0,
          energy = 0
        for (let i = 0; i < audio.length; ++i) {
          const delta = audio[i] - ref[i]
          peak = Math.max(peak, Math.abs(delta))
          error += delta ** 2
          energy += ref[i] ** 2
        }
        const relative = Math.sqrt(error / energy)
        console.log(rate, name, 'max abs', peak, 'relative RMS', relative)
        assert.ok(energy > 1e-6 && relative < 2e-6 && peak < 2e-7)
      }
    }
  })
} finally {
  if (dirname(dir) === root && basename(dir).startsWith('wirelude-room-')) {
    rmSync(dir, { recursive: true, force: true })
  }
}
