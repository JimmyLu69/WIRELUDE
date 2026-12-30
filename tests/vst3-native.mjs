// Windows x64 optional native probe. Only compiles and loads our own source.
// No installed-plugin scan. The pinned upstream dependency is one C header.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Requires x64 Windows and Visual C++')
const header = process.argv.includes('--fetch')
  ? Buffer.from(
      await (
        await fetch(
          'https://raw.githubusercontent.com/steinbergmedia/vst3_c_api/93a116f7c6c52a317ec3aaee9b13789068b5234e/vst3_c_api.h',
        )
      ).arrayBuffer(),
    )
  : readFileSync('.wirelude/vst3_c_api.h')
assert.equal(
  createHash('sha256').update(header).digest('hex'),
  '9f2069dea71abdd49b4b3233e90c7c485f682d1130f8bfa4c51d9fbe26797b6b',
)
const find = join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
const base = execFileSync(
  find,
  [
    '-latest',
    '-products',
    '*',
    '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property',
    'installationPath',
  ],
  { encoding: 'utf8' },
).trim()
assert(base && !/[%"\r\n]/.test(base))
const dir = mkdtempSync(resolve('.wirelude', 'probe-'))
try {
  writeFileSync(join(dir, 'vst3_c_api.h'), header)
  writeFileSync(join(dir, 'fixture.cpp'), readFileSync('tests/vst3-probe.cpp'))
  execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/q'], {
    windowsHide: true,
    cwd: dir,
    stdio: ['pipe', 'inherit', 'inherit'],
    input:
      'call "' +
      join(base, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat') +
      '" >nul\r\nif errorlevel 1 exit /b 1\r\ncl /std:c++17 /nologo /EHsc /LD /D_CRT_SECURE_NO_WARNINGS fixture.cpp /link /OUT:probe.vst3\r\nexit /b %errorlevel%\r\n',
  })
  const python = process.env.WIRELUDE_PYTHON || resolve('.wirelude/native-venv/Scripts/python.exe')
  const file = join(dir, 'probe.vst3')
  const info = JSON.parse(
    execFileSync(python, ['-B', 'scripts/native.py', 'vst-info', file], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  )
  console.log('VST3 parameters', info)
  assert(Number.isFinite(info.probe))
  execFileSync(process.execPath, ['tests/plugin-browser.mjs', '--probe', file], {
    windowsHide: true,
    stdio: 'inherit',
  })
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 })
}
