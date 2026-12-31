import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
mkdirSync('artifacts', { recursive: true })
function build(simd) {
  const out = simd ? 'artifacts/rack.wasm' : 'artifacts/rack-basic.wasm'
  execFileSync(
    process.env.ZIG || 'zig',
    [
      'c++',
      '-target',
      'wasm32-freestanding',
      '-O3',
      ...(simd ? ['-msimd128'] : []),
      '-ffreestanding',
      '-fno-exceptions',
      '-fno-rtti',
      '-fno-builtin',
      '-nostdlib',
      '-Wl,--no-entry',
      '-Wl,--strip-all',
      '-Wl,--export-memory',
      'dsp/rack.cpp',
      '-o',
      out,
    ],
    { stdio: 'inherit' },
  )
  const bytes = readFileSync(out)
  new WebAssembly.Instance(new WebAssembly.Module(bytes))
  return bytes.toString('base64')
}
const scalar = build(false),
  vector = build(true)
writeFileSync(
  'src/kernel-wasm.ts',
  "// Generated from dsp/rack.cpp by scripts/build-kernel.mjs (Zig 0.13.0)\nexport const wasm =\n  '" +
    vector +
    "'\nexport const scalarWasm =\n  '" +
    scalar +
    "'\n",
)
