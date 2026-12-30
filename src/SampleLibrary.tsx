import { useEffect, useRef, useState, useMemo } from 'react'
import { FolderOpen, Link, Search } from 'lucide-react'
import { storeSample } from './samples.ts'
import { connectCatalog, findSounds, folderSounds, readSound, type SoundEntry } from './sampleCatalog.ts'
import { msg } from './util.ts'
type Props = { use: (id: string) => void }
export function SampleLibrary({ use }: Props) {
  const [address, edit] = useState('')
  const [items, load] = useState<SoundEntry[]>([])
  const [selected, pick] = useState(0)
  const [filter, query] = useState('')
  const [error, warn] = useState('')
  const [busy, pending] = useState(false)
  const [preview, listen] = useState<{ url: string; entry: SoundEntry; blob: Blob }>()
  const active = useRef<AbortController | null>(null)
  const folder = useRef<HTMLInputElement>(null)
  const matches = useMemo(() => findSounds(items, filter), [items, filter])
  const entry = matches[selected]
  useEffect(() => () => active.current?.abort(), [])
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url)
    },
    [preview],
  )
  function reset() {
    active.current?.abort()
    active.current = null
    pending(false)
    warn('')
    listen(undefined)
    pick(0)
  }
  function prepare(entries: SoundEntry[]) {
    load(entries)
    query('')
    pick(0)
    if (!entries.length) warn('No audio files found.')
  }
  async function perform(action: 'connect' | 'preview' | 'load') {
    active.current?.abort()
    const task = new AbortController()
    active.current = task
    const { signal } = task
    pending(true)
    warn('')
    try {
      if (action === 'connect') {
        listen(undefined)
        load([])
        const result = await connectCatalog(address.trim(), signal)
        if (!signal.aborted) prepare(result)
      } else if (entry) {
        const blob = preview?.entry === entry ? preview.blob : await readSound(entry, signal)
        if (signal.aborted) return
        if (action === 'preview') listen({ url: URL.createObjectURL(blob), entry, blob })
        else {
          const id = await storeSample(entry.name, blob)
          if (!signal.aborted) {
            listen(undefined)
            use(id)
          }
        }
      }
    } catch (e) {
      if (!signal.aborted) warn(msg(e))
    } finally {
      if (!signal.aborted) {
        pending(false)
        active.current = null
      }
    }
  }
  return (
    <details
      className="pt-box sample-catalog"
      onToggle={(e) => {
        if (!e.currentTarget.open) reset()
      }}
    >
      <summary>Sample library</summary>
      <small>Open your own folder or connect an authorized library. Only imported sounds are stored.</small>
      <input
        ref={folder}
        type="file"
        multiple
        hidden
        {...{ webkitdirectory: '' }}
        aria-label="Sample folder"
        onChange={(e) => {
          reset()
          try {
            if (e.target.files) prepare(folderSounds(e.target.files))
          } catch (error) {
            warn(msg(error))
          }
          e.target.value = ''
        }}
      />
      <button onClick={() => folder.current?.click()} disabled={busy}>
        <FolderOpen size={14} />
        Open folder
      </button>
      <div className="pt-row">
        <input
          dir="ltr"
          type="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://…/samples.json"
          aria-label="Library URL"
          value={address}
          onChange={(e) => {
            reset()
            edit(e.target.value)
          }}
        />
        <button
          title="Connect library"
          aria-label="Connect library"
          disabled={!address.trim() || busy}
          onClick={() => void perform('connect')}
        >
          <Link size={14} />
        </button>
      </div>
      {items.length > 0 && (
        <>
          <div className="pt-row">
            <Search size={14} />
            <input
              type="search"
              aria-label="Search samples"
              placeholder="Search names and tags"
              value={filter}
              onChange={(e) => {
                reset()
                query(e.target.value)
              }}
            />
            <small>{matches.length}</small>
          </div>
          {entry ? (
            <>
              <select
                aria-label="Sample results"
                size={Math.min(5, Math.max(2, matches.length))}
                style={{ height: 'auto', maxWidth: '100%' }}
                value={selected}
                onChange={(e) => {
                  reset()
                  pick(Number(e.target.value))
                }}
              >
                {matches.map((v, i) => (
                  <option key={i} value={i}>
                    {v.name}
                  </option>
                ))}
              </select>
              {entry.tags && (
                <small dir="auto" style={{ overflowWrap: 'anywhere' }}>
                  {entry.tags}
                </small>
              )}
              {preview?.entry === entry && (
                <audio
                  controls
                  autoPlay
                  src={preview.url}
                  style={{ width: '100%', height: 34 }}
                  aria-label="Sample preview"
                />
              )}
              <div className="pt-row">
                <button disabled={busy} onClick={() => void perform('preview')}>
                  Preview sound
                </button>
                <button disabled={busy} onClick={() => void perform('load')}>
                  Use sample
                </button>
              </div>
            </>
          ) : (
            <small>No matching samples</small>
          )}
        </>
      )}
      {busy && <button onClick={reset}>Cancel</button>}
      {error && (
        <small role="alert" style={{ color: 'var(--warning)', overflowWrap: 'anywhere' }}>
          {error}
        </small>
      )}
    </details>
  )
}
