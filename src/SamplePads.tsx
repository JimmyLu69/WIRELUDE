import { useEffect, useRef, useState } from 'react'
import type { PatchNode } from './patchTypes.ts'
import { padCount, padTrigger } from './voices-samples.ts'
import { listSamples, storeSample, type Sample } from './samples.ts'
import { msg, noteName } from './util.ts'

type Props = {
  node: PatchNode
  set: (change: Partial<PatchNode>) => void
  play: (pitch: number, velocity?: number) => void
}

export function SamplePads(props: Props) {
  if (!['drumPlayer', 'samplerGrid'].includes(props.node.kind)) return null
  return <Bank key={props.node.id} {...props} />
}

function Bank(props: Props) {
  const { node, set, play } = props
  const [samples, library] = useState<Sample[]>([])
  const [selected, select] = useState(0)
  const [filter, search] = useState('')
  const [pending, progress] = useState('')
  const [error, warn] = useState('')
  const latest = useRef(props)
  latest.current = props
  const mounted = useRef(false)
  const request = useRef(0)
  async function update() {
    const version = ++request.current
    const files = await listSamples()
    if (mounted.current && version === request.current) library(files)
  }
  useEffect(() => {
    mounted.current = true
    void update()
    return () => {
      mounted.current = false
    }
  }, [node.sample])
  const count = padCount(node)
  const index = Math.min(selected, count - 1)
  const pads = node.pads ?? {}
  const sample = pads[index]
  const hidden = Object.keys(pads).filter((i) => +i >= count)
  const assigned = Object.keys(pads).length - hidden.length
  const files = new Map(samples.map((s) => [s.id, s.name]))
  const columns = node.kind === 'samplerGrid' ? node.params.cols : Math.min(count, count > 16 ? 8 : 4)
  const label = (i: number) => {
    const { pitch, low, high } = padTrigger(node, i)
    const zone = low > 1 || high < 127 ? ' · velocity ' + low + '–' + high : ''
    return 'Pad ' + (i + 1) + ' · ' + noteName(pitch) + ' (' + pitch + ')' + zone
  }
  const fallback = node.sample ? 'Slice ' + (index + 1) + ' / ' + count : 'Empty'
  function assign(value: string) {
    warn('')
    const map = { ...pads }
    if (value) map[index] = value
    else delete map[index]
    set({ pads: Object.keys(map).length ? map : undefined })
  }
  // A multi-file assignment replaces the selected pad, skips occupied neighbours
  // and commits the whole map in one edit after all source files have decoded.
  async function load(files: File[]) {
    if (!files.length || pending) return
    warn('')
    const slots = Array.from({ length: count - index }, (_, n) => index + n)
      .filter((i) => i === index || !pads[i])
      .slice(0, files.length)
    if (files.length > slots.length) {
      warn('Only ' + slots.length + ' pads available from here. Choose fewer files or expand the bank.')
      return
    }
    if (files.reduce((n, f) => n + f.size, 0) > 64 * 1024 * 1024) {
      warn('Import up to 64 MiB per batch.')
      return
    }
    const result: string[] = []
    try {
      for (const file of files) {
        if (!mounted.current) return
        progress('Importing ' + (result.length + 1) + ' / ' + files.length)
        result.push(await storeSample(file.name, file))
      }
      if (!mounted.current) return
      const current = latest.current.node
      if (count !== padCount(current) || slots.some((i) => current.pads?.[i] !== pads[i]))
        throw Error('Pads changed during import. The files are available in the library.')
      const map = { ...current.pads }
      slots.forEach((i, j) => (map[i] = result[j]))
      latest.current.set({ pads: map })
      search('')
    } catch (e) {
      if (mounted.current) warn(msg(e))
    } finally {
      if (mounted.current) {
        progress('')
        void update()
      }
    }
  }
  return (
    <div className="pt-box">
      <div className="pt-row">
        <b>Sample pads</b>
        <span>
          {assigned} / {count} assigned
        </span>
      </div>
      <div
        role="group"
        aria-label="Sample pads"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(' + columns + ', minmax(0,1fr))', gap: 3 }}
      >
        {Array.from({ length: count }, (_, i) => {
          const target = pads[i],
            name = target
              ? (files.get(target) ?? 'Missing sample')
              : node.sample
                ? 'Slice ' + (i + 1)
                : 'Empty'
          const title = label(i) + ' · ' + name
          return (
            <button
              key={i}
              aria-label={title}
              title={title}
              aria-pressed={index === i}
              disabled={!!pending}
              style={{
                minHeight: 27,
                minWidth: 0,
                padding: 1,
                fontSize: 11,
                borderRadius: 4,
                background: index === i ? 'var(--action)' : target ? 'var(--tint)' : 'var(--fill)',
                color: index === i ? 'white' : target ? 'var(--blue)' : 'var(--secondary)',
              }}
              onClick={() => {
                select(i)
                warn('')
              }}
            >
              {i + 1}
            </button>
          )
        })}
      </div>
      <b>{label(index)}</b>
      <small style={{ overflowWrap: 'anywhere' }}>
        {sample ? (files.get(sample) ?? 'Missing sample · ' + sample.slice(0, 8)) : fallback}
      </small>
      <div className="pt-row">
        <button
          disabled={node.bypass || (!sample && !node.sample)}
          onClick={() => {
            const { pitch, velocity } = padTrigger(node, index)
            play(pitch, velocity)
          }}
        >
          Play pad
        </button>
        <button disabled={!sample || !!pending} onClick={() => assign('')}>
          Clear pad
        </button>
      </div>
      {samples.length > 8 && (
        <input
          type="search"
          placeholder="Find a recording"
          aria-label="Find pad sample"
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
      )}
      <select
        aria-label="Pad sample"
        value={sample ?? ''}
        disabled={!!pending}
        onChange={(e) => assign(e.target.value)}
      >
        <option value="">{fallback}</option>
        {sample && !files.has(sample) && <option value={sample}>Missing sample</option>}
        {samples
          .filter((s) => s.id === sample || s.name.toLowerCase().includes(filter.toLowerCase()))
          .map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
      </select>
      <div className="pt-row">
        <label className="pt-btn">
          {pending || 'Import to pads'}
          <input
            aria-label="Import pad files"
            hidden
            type="file"
            multiple
            accept="audio/*"
            disabled={!!pending}
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? [])
              e.currentTarget.value = ''
              void load(files)
            }}
          />
        </label>
        <button disabled={!!pending} onClick={() => void update()}>
          Refresh
        </button>
      </div>
      <small>
        Import replaces this pad and fills empty pads after it. Unassigned pads use the main file’s slices.
      </small>
      {!!hidden.length && (
        <button
          disabled={!!pending}
          onClick={() => {
            const map = { ...pads }
            for (const i of hidden) delete map[i]
            set({ pads: Object.keys(map).length ? map : undefined })
          }}
        >
          Clear {hidden.length} hidden assignments
        </button>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
