import { build } from 'vite'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

// The file: player needs synchronous imports. Only the public HTTP
// distribution can request panels and translations on first use.
export async function webBundle(root, outDir) {
  await build({
    root,
    publicDir: false,
    plugins: [
      {
        name: 'wirelude-browser-entry',
        enforce: 'pre',
        transformIndexHtml: {
          order: 'pre',
          handler: (html) => html.replace('/src/main.tsx', '/src/web-start.ts'),
        },
        transform(code, id) {
          if (id.endsWith('/src/reference-import.ts') || id.endsWith('/src/main.tsx'))
            return code.replaceAll('?worker&inline', '?worker')
          if (id.endsWith('/src/codec-check.ts'))
            return code
              .replace("import { Mp3Encoder } from '@breezystack/lamejs'", '')
              .replace(
                'const encoder = new Mp3Encoder',
                "const {Mp3Encoder}=await import('@breezystack/lamejs')\n  const encoder = new Mp3Encoder",
              )
        },
      },
    ],
    logLevel: 'error',
    resolve: {
      alias: [
        { find: /^\.\/catalog\.ts$/, replacement: join(root, 'src/web-catalog.ts') },
        { find: /^\.\/panels\.ts$/, replacement: join(root, 'src/web-panels.tsx') },
      ],
    },
    build: { outDir, emptyOutDir: false, reportCompressedSize: false },
  })
  const read = (name) => JSON.parse(readFileSync(join(root, 'src/locales', name + '.json'), 'utf8'))
  const codes = [
    'en',
    'zh-Hans',
    'zh-Hant',
    'ja',
    'ko',
    'fr',
    'de',
    'es',
    'pt',
    'nl',
    'pl',
    'ar',
    'he',
    'id',
    'yue',
    'vi',
    'bn',
    'th',
    'hi',
  ]
  const studio = read('studio'),
    en = read('en')
  const paths = {}
  for (const [i, code] of codes.entries()) {
    if (!i) continue
    const core = read(code)
    if (core.length !== en.length || studio.some((row) => typeof row[i] !== 'string'))
      throw Error('Missing locale ' + code)
    const data = JSON.stringify({
      studio: studio.map((row) => [row[0], row[i]]),
      core: en.map((source, k) => [source, core[k]]),
    })
    const hash = createHash('sha256').update(data).digest('hex').slice(0, 16)
    paths[code] = '/assets/lang-' + code + '-' + hash + '.json'
    writeFileSync(join(outDir, paths[code]), data)
  }
  return paths
}
