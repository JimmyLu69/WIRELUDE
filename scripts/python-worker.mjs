import { loadPyodide } from './pyodide.mjs'
let runtime
const log = []
const append = (line) => {
  if (log.length < 64) log.push(line.slice(0, 256))
}
self.onmessage = async ({ data }) => {
  try {
    log.length = 0
    const live = !!data.callback
    if (!live) {
      const source = await fetch(new URL('script-lab.py', self.location.href))
      if (!source.ok) throw Error('Script API missing. Restart the local studio.')
      runtime = await loadPyodide({
        stdLibURL: new URL('stdlib', self.location.href).href,
        indexURL: new URL('./', self.location.href).href,
        stdout: append,
        stderr: append,
      })
      const { code, ...env } = data
      runtime.globals.set('_context', JSON.stringify(env))
      runtime.runPython(await source.text())
      await runtime.runPythonAsync(code)
      runtime.runPython('_render()')
    } else runtime.globals.set('_call', JSON.stringify(data.callback))
    const out = runtime.runPython(live ? '_live(_call)' : '_output()')
    if (out.length > 768000) throw Error('Script output too large')
    self.postMessage({ ...JSON.parse(out), log, live })
  } catch (error) {
    self.postMessage({ error: [...log, String(error?.message || error)].join('\n').slice(-1600) })
  }
}
