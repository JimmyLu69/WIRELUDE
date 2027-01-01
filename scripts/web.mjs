// Package only the public browser player in a fresh directory outside the checkout.
// "vercel deploy" should never see a local session, agent configuration or a test artifact.
import { webBundle } from './web-bundle.mjs'
import { sampleParts } from './sample-parts.mjs'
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
const languages = await webBundle(root, target)
const shell = ['/', '/mark.svg']
copy('mark.svg')
for (const folder of ['instruments', 'isolated']) {
  mkdirSync(join(target, folder))
  for (const entry of readdirSync(join(root, 'dist', folder), { withFileTypes: true })) {
    if (!entry.isFile()) throw Error('Unexpected build output')
    const name = entry.name
    if (!/^([a-z]+\.ogg|CREDITS\.txt|manifest\.json|LICENSE\.txt)$/i.test(name))
      throw Error('Unexpected bank file ' + name)
    copy(folder + '/' + name)
  }
}
const manifest = sampleParts(target, read)
// Native input and styles arrive with the document. Preserve file chooser
// and drop events across both handoffs, even if modules are delayed.
const assets = readdirSync(join(target, 'assets'))
const main = assets.find((s) => /^main-.*\.js$/.test(s))
if (!main) throw Error('Missing editor')
const intake =
  read('src/web-intake.html').toString() +
  `<script>
(()=>{
 const card=document.querySelector('.wl-intake'),input=card.querySelector('input')
 const q=window.wlEarly={picker:false,files:[],release(){
   input.onclick=input.onchange=input.oncancel=card.ondrop=card.ondragover=null
   delete window.wlEarly
 }}
 input.onclick=()=>{q.picker=true}
 input.oncancel=()=>{q.picker=false}
 input.onchange=()=>{q.picker=false;q.files.push([...input.files]);input.value=''}
 card.ondragover=e=>e.preventDefault()
 card.ondrop=e=>{e.preventDefault();q.files.push([...e.dataTransfer.files])}
 performance.mark('wirelude-input-visible')
})()
</script>`
const index = readFileSync(join(target, 'index.html'))
  .toString()
  .replace('<div id="root"></div>', () => '<div id="root">' + intake + '</div>')
  .replace(
    /<link [^>]*href="\/?assets\/(index-[\w-]+\.css)"[^>]*>/,
    (_, file) => '<style>' + readFileSync(join(target, 'assets', file), 'utf8') + '</style>',
  )
  .replace('</head>', '<link rel="modulepreload" fetchpriority="low" href="/assets/' + main + '"></head>')
  .replace(
    '<head>',
    '<head><script type="application/json" id="wl-languages">' +
      JSON.stringify(languages) +
      '</script><script type="application/json" id="wl-takes">' +
      JSON.stringify(manifest) +
      '</script>',
  )
for (const entry of readdirSync(join(target, 'assets'))) {
  if (!/^[\w.-]+\.(css|js|json|woff2?)$/.test(entry)) throw Error('Unexpected public asset ' + entry)
  const path = '/assets/' + entry
  if (
    (!entry.endsWith('.json') && index.includes('"' + path + '"')) ||
    /^(main|reference-worker|offline-worker)-.*\.(js|css)$/.test(entry)
  )
    shell.push(path)
}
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
  'LICENSE',
  'package-lock.json',
  'package.json',
  'scripts/doctor.mjs',
  'scripts/web-worker.js',
  'scripts/web-bundle.mjs',
  'src/web-start.ts',
  'src/web-intake.html',
  'src/web-start.css',
  'src/reference-early.ts',
  'src/codec-check.ts',
  'src/LoopTools.tsx',
  'src/tapTempo.ts',
  'src/effects-sync.ts',
  'src/panels.ts',
  'src/web-panels.tsx',
  'src/catalog.ts',
  'src/web-catalog.ts',
  'src/i18n.ts',
  'scripts/web.mjs',
  'scripts/sample-parts.mjs',
  'src/sample-stream.ts',
  'server/api.ts',
  'server/cli.ts',
  'server/index.ts',
  'server/installed.ts',
  'server/mcp.ts',
  'server/render.ts',
  'server/updates.ts',
  'src/Controls.tsx',
  'src/Director.tsx',
  'src/InsertDesk.tsx',
  'src/OutputStatus.tsx',
  'src/ProductionTimeline.tsx',
  'src/StageRoom.tsx',
  'src/Updates.tsx',
  'src/arrange.ts',
  'src/audio.ts',
  'src/brief-rules.ts',
  'src/cherry.ts',
  'src/core.ts',
  'src/develop.ts',
  'src/direction-review.ts',
  'src/ear.ts',
  'src/feasibility.ts',
  'src/fx-review.ts',
  'src/game-score.ts',
  'src/intent-check.ts',
  'src/live-rack.ts',
  'src/live-song.ts',
  'src/locales/studio.json',
  'src/main.tsx',
  'src/mix-feedback.ts',
  'src/mix-moves.ts',
  'src/melodic-role.ts',
  'src/committee.ts',
  'src/production.css',
  'src/music-context.ts',
  'src/music-quality.ts',
  'src/output-safety.ts',
  'src/passage.ts',
  'src/players.ts',
  'src/portable.ts',
  'src/production.ts',
  'src/rack-route.ts',
  'src/recorded.ts',
  'src/ReferenceStudio.tsx',
  'src/reference-arrange.ts',
  'src/reference-cache.ts',
  'src/reference-distance.ts',
  'src/reference-features.ts',
  'src/reference-import.ts',
  'src/reference-phrasing.ts',
  'src/reference-review.ts',
  'src/reference-rhythm.ts',
  'src/reference-selection.ts',
  'src/reference-sketch.ts',
  'src/reference-style.ts',
  'src/reference-voices.ts',
  'src/reference-stream.ts',
  'src/reference-worker.ts',
  'src/score-map.ts',
  'src/slot-parameters.ts',
  'src/song-render.ts',
  'src/space-meter.ts',
  'src/spot-check.ts',
  'src/stage-dsp.ts',
  'src/stereo-advice.ts',
  'src/stream.ts',
  'src/styles.css',
  'src/taste.ts',
  'src/types.ts',
  'src/updates.ts',
  'src/voices-acoustic.ts',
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
          source: '/takes/(.*)',
          headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
        },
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
