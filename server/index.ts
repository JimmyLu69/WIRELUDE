import { createReadStream, realpathSync, statSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { extname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { askHarness, getHarnesses } from '../harness.ts'
import { createHandler } from './api.ts'
import { baseURL, port } from './port.ts'
import { useInstalled } from './installed.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
import { york } from '../src/york.ts'
import { createHash } from 'node:crypto'
const directory = process.env.WIRELUDE_DATA_DIR || join(root, '.wirelude')
const server = createServer()
let web: RequestListener
if (process.argv.includes('--prod')) {
  const dist = realpathSync(join(root, 'dist'))
  const mime: Record<string, string> = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.html': 'text/html',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ogg': 'audio/ogg',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
  }
  web = (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', baseURL).pathname)
      const file = realpathSync(join(dist, path === '/' ? 'index.html' : path))
      if (!file.startsWith(dist + sep) || !statSync(file).isFile()) throw new Error('Not found')
      res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' })
      createReadStream(file)
        .on('error', () => res.destroy())
        .pipe(res)
    } catch {
      res.writeHead(404).end('Not found')
    }
  }
} else {
  const { createServer: vite } = await import('vite')
  const dev = await vite({
    root,
    server: {
      middlewareMode: true,
      hmr: { server },
      cors: false,
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.wirelude/**', '**/.codex/**'] },
      watch: { ignored: ['**/.wirelude/**'] },
    },
  })
  web = dev.middlewares
}

// Return the static standalone player untouched by Vite's development client.
const staticOrDev: RequestListener = (req, res) => {
  const room = req.url?.match(/^\/room-ir\/([0-3])$/)
  if (req.method === 'GET' && room) {
    const source = york[Number(room[1])]
    void fetch(source.url, { redirect: 'error', signal: AbortSignal.timeout(20000) })
      .then(async (r) => {
        if (!r.ok) throw Error('Unavailable')
        const bytes = new Uint8Array(await r.arrayBuffer())
        if (createHash('sha256').update(bytes).digest('hex') !== source.hash) throw Error('Bad recording')
        res
          .writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'private, max-age=86400' })
          .end(bytes)
      })
      .catch(() => res.writeHead(502).end('Room unavailable'))
    return
  }
  if (req.url?.startsWith('/runtime/')) {
    const name = req.url.slice(9).split('?')[0]
    const files: Record<string, string> = {
      'python-worker.mjs': 'text/javascript',
      'script-lab.py': 'text/plain',
      'pyodide.mjs': 'text/javascript',
      'pyodide.asm.mjs': 'text/javascript',
      'pyodide.asm.wasm': 'application/wasm',
      'pyodide-lock.json': 'application/json',
      stdlib: 'application/octet-stream',
    }
    if (!Object.hasOwn(files, name)) {
      res.writeHead(404).end()
      return
    }
    const file = join(
      root,
      name === 'python-worker.mjs' || name === 'script-lab.py' ? 'scripts' : 'node_modules/pyodide',
      name === 'stdlib' ? 'python_stdlib.zip' : name,
    )
    res.setHeader('Content-Type', files[name])
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src http://${req.headers.host}/runtime/; worker-src 'none'`,
    )
    createReadStream(file)
      .on('error', () => res.writeHead(404).end())
      .pipe(res)
    return
  }
  if (req.url !== '/review-template.html') return web(req, res)
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  createReadStream(join(root, 'dist', 'Wirelude.html'))
    .on('error', () => {
      res.writeHead(404).end('Build the portable player first.')
    })
    .pipe(res)
}
if (!process.argv.includes('--prod') || !(await useInstalled('index'))) {
  server.on('request', createHandler(directory, staticOrDev, { getHarnesses, askHarness }))
  server.listen(port, '127.0.0.1', () => console.log('WIRELUDE  ' + baseURL))
}
