import { readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = join(root, 'dist')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const source = 'https://github.com/JimmyLu69/WIRELUDE/releases/tag/v' + version
const notice = [
  'WIRELUDE ' + version + ' · Copyright (C) 2026 WIRELUDE contributors',
  'GPL-3.0-only. This software comes with no warranty.',
  'Source code for published versions: ' + source,
  readFileSync(join(root, 'LICENSE'), 'utf8'),
].join('\n')
const read = (path) => readFileSync(join(dist, path), 'utf8')

function embed(path) {
  if (path.startsWith('#') || path.startsWith('data:')) return path
  const mime = { '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2' }[extname(path)]
  if (!mime) throw new Error('Unsupported portable asset ' + path)
  return 'data:' + mime + ';base64,' + readFileSync(join(dist, path)).toString('base64')
}

let html = read('index.html')
html = html.replace(/<link\b[^>]*\bhref="([^"]+)"[^>]*>/gi, (tag, path) => {
  if (path.endsWith('.css')) {
    const css = read(path).replace(
      /url\(\s*["']?([^"')\s]+)["']?\s*\)/gi,
      (_, path) => 'url("' + embed(path) + '")',
    )
    return '<style>\n' + css.replace(/<\/style/gi, '<\\/style') + '\n</style>'
  }
  return tag.replace(path, () => embed(path))
})
let scripts = 0
html = html.replace(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*<\/script>/gi, (_, path) => {
  scripts++
  const code = read(path)
    .replace(/<\/script/gi, '<\\/script')
    .replaceAll('/mark.svg', () => embed('mark.svg'))
  if (/\bimport\(\s*['"]\.\//.test(code)) throw new Error('Use static imports for the portable entry point.')
  return '<script>window.__WIRELUDE_PORTABLE__=true</script>\n<script type="module">\n' + code + '\n</script>'
})
if (scripts !== 1) throw new Error('Expected one Vite entry point for portable mode.')

const packages = [
  '@fontsource-variable/inter',
  '@fontsource/ibm-plex-mono',
  '@breezystack/lamejs',
  'lucide-react',
  'midi-file',
  'react',
  'react-dom',
  'scheduler',
  'zod',
]
const credits = packages
  .map((name) => {
    const license = readFileSync(
      join(root, 'node_modules', name, name === 'midi-file' ? 'LICENSE.md' : 'LICENSE'),
      'utf8',
    )
    return name + '\n' + license
  })
  .join('\n\n')
html = html.replace(
  '</head>',
  () => '<!-- ' + (notice + '\nThird-party notices\n' + credits).replaceAll('-->', '-- >') + '\n-->\n</head>',
)
const recordings = JSON.parse(read('instruments/manifest.json'))
const banks = Object.keys(recordings.files).map((file) => {
  const id = file.replace('.ogg', '')
  if (!/^[a-z]+$/.test(id)) throw Error('Invalid instrument ID')
  return (
    '<script type="audio/ogg" id="instrument-' +
    id +
    '">' +
    readFileSync(join(dist, 'instruments', file)).toString('base64') +
    '</script>'
  )
})
const isolated = JSON.parse(readFileSync(join(root, 'src', 'isolated.json'), 'utf8'))
for (const id of Object.keys(isolated)) {
  if (!/^[a-z]+$/.test(id)) throw Error('Invalid isolated tone ID')
  banks.push(
    '<script type="audio/ogg" id="tone-' +
      id +
      '">' +
      readFileSync(join(dist, 'isolated', id + '.ogg')).toString('base64') +
      '</script>',
  )
}
html = html.replace(
  '</body>',
  () =>
    '<!-- CC0 single notes from Versilian Studios VSCO 2 Community Edition. Piano by Simon Dalzell, Ivy Audio. ' +
    recordings.source +
    ' -->' +
    '<!-- ' +
    read('isolated/CREDITS.txt') +
    ' -->' +
    banks.join('') +
    '</body>',
)
writeFileSync(join(dist, 'Wirelude.html'), html)
console.log('Built dist/Wirelude.html (' + Math.round(Buffer.byteLength(html) / 1024) + ' KiB)')
