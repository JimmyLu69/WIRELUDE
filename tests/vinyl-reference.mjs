// Optional comparison with the exact xwax C library in Bespoke v1.3.0.
// node tests/vinyl-reference.mjs /path/to/libs/xwax
// node tests/vinyl-reference.mjs --fetch  (isolated, pinned source, removed on exit)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const hashes = {
  'src/timecoder.c': '964a609154998933e585ebcb87dae9c564379bba515d8a528b624f282687c3b4',
  'src/lut.c': '49a4de4d7ca72dae7a70c161d4399852bbd38bc57fe267d20251ef4dd3494c40',
  'xwax/lut.h': 'fc1630b806ba11cf18027dbbf10ac32ac4e17e3962ae430e37da4fc94ff8984d',
  'xwax/timecoder.h': 'e91c2951b2b194c6cf733cdca6e0bd6749b5138fa65cfeaab271da8a4ecb0ad5',
  'xwax/pitch.h': 'cbdecf9b908cf4dd55d00554ef40e0a7a51fc2245bbd2dd1f40a6aee6d040143',
  'xwax/debug.h': 'efafa243baf41ecff2da53d1f5c14519d3ad8135f655ef66a418ce786d123604',
}
const launcher = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include "timecoder.h"
int main(int argc, char **argv) {
  if (argc != 2) return 1;
  FILE *pcm = fopen("input.pcm", "rb");
  if (!pcm) return 2;
  struct timecoder reader = {0};
  struct timecode_def *profile = timecoder_find_definition("serato_2a");
  if (!profile) return 3;
  timecoder_init(&reader, profile, 1.0, atoi(argv[1]), false);
  short block[256];
  while (fread(block, sizeof(short), 256, pcm) == 256) {
    timecoder_submit(&reader, block, 128);
    printf("%.12g\n", timecoder_get_pitch(&reader));
  }
  fclose(pcm);
  timecoder_clear(&reader);
  timecoder_free_lookup();
  return 0;
}`
const arg = process.argv[2] || '.wirelude/reference/libs/xwax'
const root = resolve(tmpdir())
const dir = mkdtempSync(join(root, 'wirelude-speed-'))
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
async function compile() {
  for (const [key, expected] of Object.entries(hashes)) {
    const content =
      arg === '--fetch'
        ? await (
            await fetch(
              'https://raw.githubusercontent.com/BespokeSynth/BespokeSynth/v1.3.0/libs/xwax/' + key,
              { signal: AbortSignal.timeout(20000) },
            )
          ).text()
        : readFileSync(join(arg, key), 'utf8')
    const source = content.replaceAll('\r\n', '\n')
    assert.equal(createHash('sha256').update(source).digest('hex'), expected, 'Unexpected source ' + key)
    writeFileSync(join(dir, basename(key)), source)
  }
  writeFileSync(join(dir, 'measure.c'), launcher)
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
      '-version',
      '[17.0,18.0)',
      '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property',
      'installationPath',
    ]).trim()
    const env = join(vs, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
    assert.ok(vs && existsSync(env) && !/[%"\r\n]/.test(env), 'Visual Studio 2022 C++ compiler required')
    run(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/q'],
      'call "' +
        env +
        '" >nul\r\nif errorlevel 1 exit /b 1\r\ncl /nologo /std:c11 /DBESPOKE_WINDOWS /Fe:measure.exe measure.c lut.c timecoder.c\r\nexit /b %errorlevel%\r\n',
    )
    return join(dir, 'measure.exe')
  }
  run('cc', ['-std=c11', 'measure.c', 'lut.c', 'timecoder.c', '-o', 'measure'])
  return join(dir, 'measure')
}

function signal(rate) {
  const pcm = new Int16Array(2 * Math.ceil((2 * rate) / 128) * 128)
  let phase = 0
  for (let i = 0; i < pcm.length / 2; i++) {
    const t = i / rate
    const hz = t < 0.5 ? 1000 : t < 1 ? 1250 : t < 1.5 ? -850 : 300 + 3200 * (t - 1.5)
    const amplitude = 1 + 0.4 * Math.sin(2 * Math.PI * t * 5)
    pcm[i * 2] = (0.18 * amplitude * Math.sin(phase) - 0.009) * 32768
    pcm[i * 2 + 1] = (0.42 * amplitude * Math.cos(phase + 0.14) + 0.013) * 32768
    phase += (2 * Math.PI * hz) / rate
  }
  return Buffer.from(pcm.buffer)
}

let browser
try {
  const exe = await compile()
  const script = await build({
    entryPoints: ['src/vinyl.ts'],
    bundle: true,
    write: false,
    minify: true,
    format: 'iife',
    globalName: 'vinyl',
  })
  browser = await chromium.launch({ channel: process.env.WIRELUDE_BROWSER || 'chrome' })
  const page = await browser.newPage({ offline: true })
  await page.goto(new URL('./effects-host.html', import.meta.url).href)
  await page.addScriptTag({ content: script.outputFiles[0].text })
  for (const rate of [24000, 44100, 48000, 96000]) {
    const pcm = signal(rate)
    writeFileSync(join(dir, 'input.pcm'), pcm)
    const expected = run(exe, [String(rate)])
      .trim()
      .split(/\s+/)
      .map(Number)
    const observed = await page.evaluate(
      async ({ data, rate }) => {
        const x = new Int16Array(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer)
        const ctx = new OfflineAudioContext(1, x.length / 2, rate)
        await vinyl.prepareVinyl(ctx)
        const u = vinyl.vinylUnit(
          ctx,
          { id: 'deck', params: { deck: 4, reference: 1000, depth: 1, time: 0.03 } },
          true,
        )
        const source = ctx.createBufferSource()
        source.buffer = ctx.createBuffer(2, ctx.length, rate)
        for (let ch = 0; ch < 2; ch++) {
          const v = source.buffer.getChannelData(ch)
          for (let j = 0; j < v.length; j++) v[j] = x[j * 2 + ch] / 32768
        }
        source.connect(u.input)
        source.start()
        u.output.connect(ctx.destination)
        const result = (await ctx.startRendering()).getChannelData(0)
        u.dispose()
        return Array.from({ length: ctx.length / 128 }, (_, i) => result[127 + 128 * i])
      },
      { data: pcm.toString('base64'), rate },
    )
    assert.equal(observed.length, expected.length)
    let peak = 0,
      count = 0
    for (let i = 0; i < expected.length; i++) {
      // Allow two ordered turns for stereo acquisition and explicitly gated stops.
      if (128 * (i + 1) < rate * 0.003 || Math.abs(expected[i]) <= 0.001) continue
      const err = Math.abs(observed[i] - expected[i])
      assert.ok(err < 2e-6, [rate, i, observed[i], expected[i], err].join(' '))
      count++
      peak = Math.max(peak, err)
    }
    assert.ok(count > 0.99 * expected.length)
    console.log('serato_2a pitch ·', rate, 'Hz ·', count, 'blocks · max error', peak)
  }
} finally {
  await browser?.close()
  assert.equal(dirname(dir), root)
  rmSync(dir, { recursive: true, force: true })
}
