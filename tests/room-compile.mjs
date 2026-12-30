import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function toolchain(dir) {
  function run(program, args, input) {
    const result = spawnSync(program, args, {
      cwd: dir,
      input,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 60000,
    })
    if (result.error) throw result.error
    assert.equal(result.status, 0, result.stderr + '\n' + result.stdout)
    return result.stdout
  }

  return {
    run,
    async readSource(arg, base, file, hash) {
      const data =
        arg === '--fetch'
          ? await (await fetch(base + file, { signal: AbortSignal.timeout(20000) })).text()
          : readFileSync(join(arg, file), 'utf8')
      const source = data.replaceAll('\r\n', '\n')
      assert.equal(createHash('sha256').update(source).digest('hex'), hash, 'Unexpected source ' + file)
      return source
    },
    compile(files) {
      assert.ok(files.every((file) => /^[a-zA-Z0-9_]+\.cpp$/.test(file)))
      if (process.platform === 'win32') {
        const finder = join(
          process.env['ProgramFiles(x86)'],
          'Microsoft Visual Studio',
          'Installer',
          'vswhere.exe',
        )
        const vs = run(finder, [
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
            '" >nul\r\nif errorlevel 1 exit /b 1\r\n' +
            'cl /nologo /std:c++17 /EHsc /fp:strict /Fe:room.exe ' +
            files.join(' ') +
            '\r\nexit /b %errorlevel%\r\n',
        )
        return join(dir, 'room.exe')
      }
      run('c++', ['-std=c++17', '-fno-strict-aliasing', '-ffp-contract=off', ...files, '-o', 'room'])
      return join(dir, 'room')
    },
  }
}
