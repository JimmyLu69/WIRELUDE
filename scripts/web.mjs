// Package only the public browser player in a fresh directory outside the checkout.
// "vercel deploy" should never see a local session, agent configuration or a test artifact.
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { gzipSync } from 'node:zlib'
const root = fileURLToPath(new URL('../', import.meta.url))
const read = (path) => readFileSync(join(root, path))
const { version } = JSON.parse(read('package.json'))
const target = join(mkdtempSync(join(tmpdir(), 'wirelude-web-')), 'wirelude')
mkdirSync(target)
const write = (path, data) => writeFileSync(join(target, path), data)
const copy = (path) => copyFileSync(join(root, 'dist', path), join(target, path))
const shell = ['/', '/mark.svg']
copy('mark.svg')
for (const folder of ['assets', 'instruments', 'isolated']) {
  mkdirSync(join(target, folder))
  for (const entry of readdirSync(join(root, 'dist', folder), { withFileTypes: true })) {
    if (!entry.isFile()) throw Error('Unexpected build output')
    const name = entry.name
    if (folder === 'assets') {
      if (!/^[\w.-]+\.(css|js|woff2?)$/.test(name)) throw Error('Unexpected bundle asset')
      shell.push('/assets/' + name)
    } else if (!/^([a-z]+\.ogg|CREDITS\.txt|manifest\.json|LICENSE\.txt)$/i.test(name))
      throw Error('Unexpected bank file ' + name)
    copy(folder + '/' + name)
  }
}
const index = read('dist/index.html').toString()
const worker = read('scripts/web-worker.js').toString().replace('__SHELL__', JSON.stringify(shell))
const template = gzipSync(read('dist/Wirelude.html'), { level: 4 })
const hash = createHash('sha256').update(template).digest('hex')
const build = createHash('sha256')
  .update(version)
  .update(index)
  .update(worker)
  .update(hash)
  .digest('hex')
  .slice(0, 16)
const marker =
  '<meta name="wirelude-build" content="' +
  build +
  '" data-template="' +
  hash +
  '" data-size="' +
  template.length +
  '"><script>window.__WIRELUDE_PORTABLE__=true</script>'
if (!index.includes('<head>') || !index.includes('/assets/')) throw Error('Run npm run build first')
write('index.html', index.replace('<head>', '<head>' + marker))
write('version.json', JSON.stringify({ version, build }))
write('sw.js', worker.replaceAll('__BUILD__', build))
write('review-template.bin', template)
// Keep the exact changes to this public build available alongside the upstream source.
const sources = [
  'package.json',
  'package-lock.json',
  'LICENSE',
  'src/main.tsx',
  'src/arrange.ts',
  'src/Director.tsx',
  'src/brief-rules.ts',
  'src/cherry.ts',
  'src/develop.ts',
  'src/direction-review.ts',
  'src/feasibility.ts',
  'src/live-song.ts',
  'src/mix-moves.ts',
  'src/music-quality.ts',
  'src/passage.ts',
  'src/players.ts',
  'src/production.ts',
  'src/score-map.ts',
  'src/song-render.ts',
  'src/voices-acoustic.ts',
  'src/portable.ts',
  'src/Updates.tsx',
  'src/updates.ts',
  'src/locales/studio.json',
  'src/styles.css',
  'scripts/web.mjs',
  'scripts/web-worker.js',
  'server/updates.ts',
  'server/api.ts',
  'server/index.ts',
  'server/installed.ts',
  'server/mcp.ts',
  'scripts/doctor.mjs',
]
write(
  'source.zip',
  zipSync({
    'BUILD.txt': Buffer.from(
      'WIRELUDE ' +
        version +
        ' · GPL-3.0-only\nBase: https://github.com/JimmyLu69/WIRELUDE/tree/v' +
        version +
        '\nOverlay these files on the tagged source, then run npm ci and npm run build:web.\n',
    ),
    ...Object.fromEntries(sources.map((path) => [path, read(path)])),
  }),
)
write(
  'vercel.json',
  JSON.stringify(
    {
      framework: null,
      buildCommand: null,
      installCommand: null,
      outputDirectory: '.',
      headers: [
        {
          source: '/(.*)',
          headers: [
            { key: 'X-Content-Type-Options', value: 'nosniff' },
            { key: 'Referrer-Policy', value: 'no-referrer' },
            {
              key: 'Content-Security-Policy',
              value: "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
            },
          ],
        },
        ...['/', '/index.html', '/version.json', '/sw.js', '/review-template.bin'].map((source) => ({
          source,
          headers: [{ key: 'Cache-Control', value: 'no-store' }],
        })),
        {
          source: '/assets/(.*)',
          headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
        },
      ],
    },
    null,
    2,
  ),
)
console.log(target)
