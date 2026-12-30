import { PrivatePacks } from './PrivatePacks.tsx'
import { useEffect, useState, useRef } from 'react'
import {
  packs,
  packSource,
  packInfo,
  describePack,
  packNames,
  zones,
  install,
  forgetPack,
  consent,
  installed,
  missingPack,
  type Pack,
} from './packs.ts'
import type { Lane } from './production.ts'
import { renderPlayer } from './players.ts'
import { makeLane } from './production.ts'
import { word as w } from './StudioTools.tsx'
const key = 'wirelude.recordings.library.1'
function favorites(): Partial<Record<Pack, string>> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}
  } catch {
    return {}
  }
}
export function PackShelf({
  lane,
  change,
  listen,
  run,
}: {
  lane: Lane
  change: (p: Partial<Lane>) => void
  listen: (b: AudioBuffer) => void
  run: (job: () => Promise<void>) => void
}) {
  const [name, select] = useState<Pack>(lane.pack ?? 'grand')
  const [tags, setTags] = useState(favorites),
    [progress, count] = useState(0),
    [msg, status] = useState('')
  const [busy, wait] = useState(false)
  const preview = useRef<{ key: string; buffer: AudioBuffer } | null>(null)
  const abort = useRef<AbortController | null>(null)
  const info = packInfo(name)
  const voice = describePack(
    name,
    lane,
    lane.clips[0]?.notes[0]?.pitch ?? (name === 'virtuosity' ? 38 : 60),
    lane.style,
  )
  const [missing, list] = useState<string[]>()
  const [enabled, toggle] = useState(false)
  const update = () => {
    list(undefined)
    toggle(consent(name))
    void installed(name)
      .then(count)
      .catch((e) => status(String(e)))
  }
  useEffect(() => {
    let alive = true
    list(undefined)
    status('')
    toggle(consent(name))
    void installed(name)
      .then((n) => alive && count(n))
      .catch((e) => alive && status(String(e)))
    return () => {
      alive = false
      abort.current?.abort()
    }
  }, [name])
  const save = (tag?: string) => {
    const next = { ...tags, [name]: tag }
    setTags(next)
    localStorage.setItem(key, JSON.stringify(next))
  }
  const base = zones(name).filter((z) => z.role === 'main')
  const roots = new Set(base.map((z) => z.root)).size
  return (
    <details className="wl-packs">
      <summary>
        {w('Instrument packs', '实录音色库')}
        {lane.pack ? ' · ' + packNames[lane.pack] : ''}
      </summary>
      <div className="wl-row">
        <select
          disabled={busy}
          aria-label={w('Instrument packs', '实录音色库')}
          value={name}
          onChange={(e) => select(e.target.value as Pack)}
        >
          {packs
            .slice()
            .sort((a, b) => +Object.hasOwn(tags, b) - +Object.hasOwn(tags, a))
            .map((n) => (
              <option key={n} value={n}>
                {tags[n] != null ? '★ ' : ''}
                {packNames[n]}
                {tags[n] ? ' · ' + tags[n] : ''}
              </option>
            ))}
        </select>
        <button
          type="button"
          aria-label={w('Favorite', '收藏')}
          aria-pressed={tags[name] != null}
          onClick={() => save(tags[name] != null ? undefined : '')}
        >
          {tags[name] != null ? '★' : '☆'}
        </button>
        {tags[name] != null && (
          <input
            aria-label={w('Tags', '标签')}
            placeholder={w('Tags', '标签')}
            maxLength={60}
            value={tags[name]}
            onChange={(e) => save(e.target.value)}
          />
        )}
      </div>
      <p>
        <a href={info.source} target="_blank" rel="noreferrer">
          {name === 'grand' ? info.license.split(' · ')[1] : info.license}
        </a>
        {name === 'grand' && (
          <>
            {' '}
            ·{' '}
            <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">
              CC BY 3.0
            </a>
          </>
        )}
      </p>
      <details>
        <summary>
          {w('Recording map', '录音映射')} · {'MIDI'} {voice.pitch} · {voice.requested} → {voice.sample}
        </summary>
        <small>
          {voice.method} · {voice.library.roles.join(' / ')} · {w('Layers', '力度层')} {voice.layers.length} ·{' '}
          {w('Transpose', '移调')} {voice.transpose} · {'RR'}{' '}
          {Math.max(0, ...voice.layers.map((v) => v.roundRobins))}
        </small>
      </details>
      <details
        onToggle={(e) => {
          if (e.currentTarget.open) run(async () => list(await missingPack(name)))
        }}
        key={name + progress}
      >
        <summary>
          {w('Missing samples', '缺失采样')}
          {missing ? ' · ' + missing.length : ''}
        </summary>
        <div className="wl-diffs">
          {missing?.map((path) => (
            <small key={path}>{path}</small>
          ))}
        </div>
      </details>
      <small>
        {w('Recorded roots', '采样根音')} {roots} · {w('Velocity layers', '力度层')}{' '}
        {new Set(base.map((z) => z.layer)).size} · {progress} / {info.count} · {Math.round(info.bytes / 1e6)}{' '}
        MB
      </small>
      <p>
        {w(
          'Individual notes load from GitHub and stay in this browser.',
          '单音从 GitHub 下载，缓存在当前浏览器。',
        )}
      </p>
      <div className="wl-row">
        <label>
          <input
            type="checkbox"
            disabled={busy}
            checked={enabled}
            onChange={(e) => {
              toggle(consent(name, e.target.checked))
              status('')
            }}
          />
          {w('On demand', '按需下载')}
        </label>
        <button
          disabled={busy || (!enabled && progress < info.count)}
          onClick={() =>
            run(async () => {
              const pitch =
                name === 'virtuosity'
                  ? 38
                  : name === 'upright'
                    ? 45
                    : name === 'ocarina' || name === 'psaltery'
                      ? 72
                      : 60
              const lane = { ...makeLane(packSource[name]), pack: name, room: 0.12, pedal: 0.32 }
              const key = name + ':' + pitch
              if (preview.current?.key !== key) {
                const buffer = await renderPlayer(
                  lane,
                  [{ pitch, step: 0, length: 5, velocity: 0.68 }],
                  0.125,
                  90000,
                  48000,
                )
                preview.current = { key, buffer }
                update()
              }
              listen(preview.current.buffer)
            })
          }
        >
          {w('Listen')}
        </button>
        <button
          className="primary"
          disabled={!enabled && progress < info.count}
          onClick={() =>
            change({
              source: packSource[name],
              releaseSample: undefined,
              bank: undefined,
              pack: name,
              from: lane.from ?? (name === 'virtuosity' ? 'drums' : name === 'upright' ? 'bass' : 'lead'),
            })
          }
        >
          {w('Use instrument', '使用此音色')}
        </button>
        {lane.pack && <button onClick={() => change({ pack: undefined })}>{w('Detach', '取消关联')}</button>}
        {busy ? (
          <button onClick={() => abort.current?.abort()}>{w('Cancel')}</button>
        ) : (
          <>
            <button
              disabled={progress === info.count}
              onClick={async () => {
                const ac = new AbortController()
                abort.current = ac
                wait(true)
                status('')
                toggle(true)
                try {
                  await install(name, count, ac.signal)
                } catch (e) {
                  ac.abort()
                  status(String(e))
                } finally {
                  wait(false)
                  update()
                }
              }}
            >
              {w('Download all', '完整下载')}
            </button>
            <button
              disabled={!progress || name === lane.pack}
              onClick={async () => {
                if (window.confirm(w('Remove cached recordings?', '确认移除缓存的录音？'))) {
                  await forgetPack(name)
                  preview.current = null
                  update()
                }
              }}
            >
              {w('Clear cache', '清除缓存')}
            </button>
          </>
        )}
      </div>
      <output>{msg}</output>
      <PrivatePacks {...{ lane, change, listen, run }} />
    </details>
  )
}
