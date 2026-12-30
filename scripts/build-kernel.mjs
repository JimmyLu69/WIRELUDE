import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
mkdirSync('artifacts', { recursive: true })
const out = 'artifacts/rack.wasm'
execFileSync(
  process.env.ZIG || 'zig',
  [
    'c++',
    '-target',
    'wasm32-freestanding',
    '-O3',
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
writeFileSync(
  'src/kernel-wasm.ts',
  "// Generated from dsp/rack.cpp by scripts/build-kernel.mjs (Zig 0.13.0)\nexport const wasm =\n  '" +
    bytes.toString('base64') +
    "'\n",
)
