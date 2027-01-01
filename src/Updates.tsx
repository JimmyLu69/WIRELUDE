import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, AlertCircle, Download, RefreshCw } from 'lucide-react'
import { version } from '../package.json'
import { request } from './util.ts'
import { newer, stable, releaseAPI, releases, releaseVersion, type UpdateInfo } from './updates.ts'
import { translate as tr } from './i18n.ts'
const webBuild = document.querySelector<HTMLMetaElement>('meta[name="wirelude-build"]')?.content
const option = 'wirelude.updates.install'
const interval = 6 * 60 * 60 * 1000
type State = 'idle' | 'checking' | 'current' | 'available' | 'installing' | 'installed' | 'error'
function optedIn() {
  try {
    return localStorage.getItem(option) === 'yes'
  } catch {
    return false
  }
}
async function fetchJSON(url: string) {
  const r = await fetch(url, {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(15000),
  })
  if (!r.ok) throw Error('Update check failed')
  return r.json()
}
async function webUpdate() {
  const info: UpdateInfo = await fetchJSON('/version.json')
  if (!stable(info?.version) || !info.build || !/^[0-9a-f]{16}$/.test(info.build))
    throw Error('Invalid web build')
  if ('serviceWorker' in navigator) {
    const reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    if (webBuild !== info.build && !reg.installing) await reg.update()
    const worker = reg.installing ?? reg.waiting ?? reg.active
    if (!worker) throw Error('No worker')
    await new Promise<void>((ok, fail) => {
      const timeout = setTimeout(() => finish(false), 45000)
      const channel = new MessageChannel()
      function finish(success: boolean) {
        clearTimeout(timeout)
        worker!.removeEventListener('statechange', changed)
        channel.port1.close()
        if (success) ok()
        else fail(Error('Update unavailable'))
      }
      function changed() {
        if (worker!.state === 'redundant') finish(false)
        else if (worker!.state === 'activated') {
          channel.port1.onmessage = (e) => finish(e.data === info.build)
          worker!.postMessage('wirelude-build', [channel.port2])
        }
      }
      worker.addEventListener('statechange', changed)
      changed()
    })
  }
  return info
}
export function useUpdates(portable: boolean, paused: boolean) {
  const mode = webBuild ? 'web' : portable ? 'file' : 'studio'
  const [auto, setAuto] = useState(optedIn)
  const [state, setState] = useState<State>('idle')
  const [latest, setLatest] = useState<string>()
  const [build, setBuild] = useState(webBuild)
  const busy = useRef(false),
    last = useRef(0),
    blocked = useRef(paused)
  blocked.current = paused
  const run = useCallback(
    async (install?: string) => {
      if (busy.current) return
      busy.current = true
      last.current = Date.now()
      setState(install ? 'installing' : 'checking')
      try {
        if (mode === 'web') {
          const info = await webUpdate()
          setLatest(info.version)
          setBuild(info.build)
          setState(info.build !== webBuild ? 'installed' : 'current')
          return
        }
        const info: UpdateInfo =
          mode === 'studio'
            ? await request<UpdateInfo>('updates', {})
            : { version: releaseVersion(await fetchJSON(releaseAPI)) }
        if (!stable(info.version)) throw Error('Invalid version')
        setLatest(info.version)
        if (info.installed === info.version) {
          setState('installed')
          return
        }
        if (!newer(info.version, version)) {
          setState('current')
          return
        }
        if (mode === 'studio' && !blocked.current && (install === info.version || (!install && optedIn()))) {
          setState('installing')
          const result = await request<UpdateInfo>('updates', { install: info.version })
          if (result.installed !== info.version) throw Error('Installation failed')
          setState('installed')
        } else setState('available')
      } catch {
        setState('error')
      } finally {
        busy.current = false
      }
    },
    [mode],
  )
  useEffect(() => {
    if (mode === 'file') return
    const check = () => {
      if (document.visibilityState === 'visible' && !blocked.current && Date.now() - last.current >= interval)
        void run()
    }
    // Installing the offline shell downloads the page and DSP worker.
    // If a reference was already imported during startup, defer that work
    // to the next idle check instead of competing with the first attacks.
    const first = setTimeout(() => {
      if (mode === 'web' && document.querySelector('.ref-file')) return
      check()
    }, 2200)
    const repeat = setInterval(check, 60000)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearTimeout(first)
      clearInterval(repeat)
      document.removeEventListener('visibilitychange', check)
    }
  }, [mode, run])
  function toggle(value: boolean) {
    try {
      localStorage.setItem(option, value ? 'yes' : 'no')
      setAuto(value)
      if (value && !blocked.current && state !== 'installed') void run()
    } catch {
      setState('error')
    }
  }
  return {
    mode,
    state,
    latest,
    auto,
    toggle,
    run,
    build,
    available: state === 'available' || state === 'installed',
  }
}
export function Updates({
  model,
  canReload,
  paused,
}: {
  model: ReturnType<typeof useUpdates>
  canReload: () => boolean
  paused: boolean
}) {
  const { latest, mode, state, run, auto, toggle, build } = model
  const busy = state === 'checking' || state === 'installing'
  const [unsafe, setUnsafe] = useState(false)
  const message = {
    idle: 'Check for updates',
    checking: 'Checking for updates…',
    current: 'Up to date',
    available: 'Update available',
    installing: 'Installing update…',
    installed: mode === 'web' ? 'Update ready' : 'Restart the studio and reconnect MCP',
    error: 'Update failed. Try again.',
  }[state]
  return (
    <div className="update-panel">
      <div className="update-header">
        <div className="update-icon">
          {state === 'error' ? (
            <AlertCircle />
          ) : state === 'current' || state === 'installed' ? (
            <CheckCircle2 />
          ) : (
            <RefreshCw className={busy ? 'spin' : ''} />
          )}
        </div>
        <div>
          <strong role="status">{tr(message)}</strong>
          <p>
            WIRELUDE {version}
            {webBuild && ' · ' + webBuild.slice(0, 7)}
            {model.available && latest && ' → ' + latest}
            {model.available && build && ' · ' + build.slice(0, 7)}
          </p>
        </div>
      </div>
      {mode === 'studio' && (
        <label className="update-choice">
          <input
            type="checkbox"
            disabled={busy}
            checked={auto}
            onChange={(e) => toggle(e.currentTarget.checked)}
          />
          Install stable updates automatically
        </label>
      )}
      {(unsafe || (paused && model.available)) && (
        <p role="alert">
          {tr(unsafe ? 'Save a project copy before reloading' : 'Stop playback and recording first')}
        </p>
      )}
      <div className="update-actions">
        <a target="_blank" rel="noopener noreferrer" href={webBuild ? '/source.zip' : releases}>
          {webBuild ? 'Source code' : 'Releases'}
        </a>
        {state === 'installed' && mode === 'web' ? (
          <button
            className="primary"
            disabled={paused}
            onClick={() => {
              if (!canReload()) {
                setUnsafe(true)
                return
              }
              location.reload()
            }}
          >
            <RefreshCw size={16} />
            Reload to apply
          </button>
        ) : state === 'available' && mode === 'file' ? (
          <a
            className="primary"
            href={releases + '/download/v' + latest + '/Wirelude.html'}
            target="_blank"
            rel="noreferrer"
          >
            <Download size={16} />
            Download update
          </a>
        ) : state === 'available' ? (
          <button className="primary" disabled={paused} onClick={() => void run(latest)}>
            <Download size={16} />
            Install update
          </button>
        ) : (
          <button className="primary" disabled={busy} onClick={() => void run()}>
            <RefreshCw size={16} />
            Check for updates
          </button>
        )}
      </div>
    </div>
  )
}
