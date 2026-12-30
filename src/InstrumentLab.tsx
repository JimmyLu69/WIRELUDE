import { useEffect, useRef, useState } from 'react'
import type { Engine } from './audio'
import type { PatchNode } from './patchTypes'
import { translate as tr } from './i18n'
import { download, noteName } from './util'
import { listSamples, decodeSample, sampleIds, samplesReady, type Sample } from './samples'
import { inspectBank, exportBank, installBank } from './voices-bank-files'
import { canWriteSF2, writeSF2 } from './voices-sf2-export'
import { instrumentSchema, region, pedalSchema, type Region } from './voices-regions'
import { acousticReady, preloadAcoustic, prepareAcoustic } from './voices-acoustic'
import { createVoice } from './voices'

const fields: [Exclude<keyof Region, 'sample' | 'off' | 'previous' | 'legato'>, string, number?][] = [
  ['lo', 'Low key'],
  ['hi', 'High key'],
  ['root', 'Root'],
  ['velLo', 'Low velocity'],
  ['velHi', 'High velocity'],
  ['cents', 'Fine'],
  ['db', 'Gain', 0.1],
  ['pan', 'Pan', 0.01],
  ['attack', 'Attack', 0.001],
  ['release', 'Release', 0.001],
  ['offset', 'Offset', 0.001],
  ['end', 'End', 0.001],
  ['loopStart', 'Loop start', 0.001],
  ['loopEnd', 'Loop end', 0.001],
  ['cycle', 'Cycle'],
  ['order', 'Order'],
]
type Props = {
  node: PatchNode
  span: number
  engine: Engine
  set: (change: Partial<PatchNode>) => void
  notify: (message: string) => void
}
export function InstrumentLab({ node, span, set, engine, notify }: Props) {
  const acoustic = node.kind === 'acoustic',
    instrument = node.params.instrument
  const { bank, pedals = [] } = node
  const [files, show] = useState<Sample[]>([])
  const [busy, wait] = useState(false)
  const [pending, open] = useState<Awaited<ReturnType<typeof inspectBank>>>()
  const [program, pick] = useState(0)
  const [index, select] = useState(0)
  const [key, pitch] = useState(60),
    [strength, velocity] = useState(96)
  const [down, start] = useState(0),
    [up, end] = useState(Math.min(16, span))
  const current = useRef(0)
  const cancel = useRef<() => void>(undefined)
  const rows = bank?.zones ?? []
  const i = Math.min(index, rows.length - 1),
    zone = rows[i]
  const signature = JSON.stringify(sampleIds(node))
  useEffect(() => {
    let showFiles = true
    if (!acoustic)
      void listSamples().then((list) => {
        if (showFiles) show(list)
      })
    return () => {
      showFiles = false
    }
  }, [acoustic, signature])
  useEffect(
    () => () => {
      current.current++
      cancel.current?.()
    },
    [],
  )
  async function task(run: (valid: () => boolean) => Promise<void>) {
    const id = ++current.current
    wait(true)
    try {
      await run(() => current.current === id)
    } catch {
      if (current.current === id) notify(tr('Check the bank format, local samples and size limits.'))
    } finally {
      if (current.current === id) wait(false)
    }
  }
  async function load(data: NonNullable<typeof pending>, n: number, valid: () => boolean) {
    const next = await installBank(await data.load(n))
    if (valid()) {
      select(0)
      open(undefined)
      set({ bank: next, sample: undefined })
    }
  }
  function commit(zones: Region[], at = i) {
    if (!zones.length) {
      set({ bank: undefined })
      select(0)
      return true
    }
    const result = instrumentSchema.safeParse({ name: bank?.name ?? 'Instrument', zones })
    if (!result.success) {
      notify(tr('Invalid sample range'))
      return false
    }
    set({ bank: result.data })
    select(Math.max(0, at))
    return true
  }
  function edit(changes: Partial<Region>) {
    return commit(rows.map((r, j) => (i === j ? { ...r, ...changes } : r)))
  }
  async function samples(ctx: OfflineAudioContext) {
    const result = new Map<string, AudioBuffer>()
    for (const id of new Set(sampleIds(node))) result.set(id, await decodeSample(ctx, id))
    return result
  }
  function preview() {
    cancel.current = engine.audition(
      async () => {
        const ctx = new OfflineAudioContext(2, 72000, 48000)
        if (acoustic) await prepareAcoustic(ctx, instrument)
        const buffers = await samples(ctx)
        const u = createVoice(ctx, node, buffers.get(node.sample ?? ''), 120, 0, 0, 4, buffers)!
        try {
          u.output!.connect(ctx.destination)
          u.trigger!(0.01, 0.85, key, strength / 127)
          return await ctx.startRendering()
        } finally {
          u.dispose?.()
        }
      },
      (error) => {
        if (error) notify(tr('Check the bank format, local samples and size limits.'))
      },
    )
  }
  return (
    <fieldset className="pt-box" disabled={busy} style={{ minWidth: 0, margin: 0 }}>
      {!acoustic && (
        <>
          <label style={{ display: 'grid', gap: 5 }}>
            SFZ + WAV · SF2 · WAV · ZIP
            <input
              type="file"
              accept=".sfz,.sf2,.zip,.wav"
              multiple
              style={{ maxWidth: '100%' }}
              onChange={(e) => {
                const selection = Array.from(e.target.files ?? [])
                e.target.value = ''
                if (!selection.length) return
                open(undefined)
                void task(async (valid) => {
                  const data = await inspectBank(selection)
                  if (!valid()) return
                  if (data.programs.length === 1) await load(data, 0, valid)
                  else {
                    pick(0)
                    open(data)
                  }
                })
              }}
            />
          </label>
          {pending && (
            <div className="pt-row">
              <select aria-label="Program" value={program} onChange={(e) => pick(+e.target.value)}>
                {pending.programs.map((name, j) => (
                  <option key={j} value={j}>
                    {name}
                  </option>
                ))}
              </select>
              <button onClick={() => task((v) => load(pending, program, v))}>Import</button>
              <button onClick={() => open(undefined)}>Cancel</button>
            </div>
          )}
          <div className="pt-row">
            <select
              aria-label="Add sample"
              value=""
              onChange={(e) => {
                if (e.target.value) commit([...rows, region(e.target.value)], rows.length)
              }}
            >
              <option value="">{tr('Add sample')}</option>
              {files.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            {bank && (
              <button
                onClick={() =>
                  task(async (valid) => {
                    const blob = await exportBank(bank)
                    if (valid()) download(blob, bank.name + '.zip')
                  })
                }
              >
                SFZ ↓
              </button>
            )}
            {bank && canWriteSF2(bank) && (
              <button
                onClick={() =>
                  task(async (valid) => {
                    const blob = await writeSF2(bank)
                    if (valid()) download(blob, bank.name + '.sf2')
                  })
                }
              >
                {'SF2 ↓'}
              </button>
            )}
          </div>
          {bank && zone && (
            <>
              <input
                aria-label="Name"
                key={bank.name}
                maxLength={96}
                defaultValue={bank.name}
                onBlur={(e) => {
                  const result = instrumentSchema.safeParse({ ...bank, name: e.target.value })
                  if (result.success && result.data.name !== bank.name) set({ bank: result.data })
                  else e.target.value = bank.name
                }}
              />
              <div className="pt-row">
                <select
                  aria-label="Zone"
                  value={i}
                  onChange={(e) => {
                    const j = +e.target.value,
                      row = rows[j]
                    select(j)
                    pitch(Math.max(row.lo, Math.min(row.hi, row.root)))
                    velocity(
                      Math.max(
                        1,
                        Math.round(127 * ((row.velLo + row.velHi) / 254) ** (1 / node.params.curve)),
                      ),
                    )
                  }}
                >
                  {rows.map((r, j) => (
                    <option value={j} key={j}>
                      {j + 1} · {noteName(r.lo)}–{noteName(r.hi)} · {r.velLo}–{r.velHi}
                      {r.off ? ' ↑' : ''}
                    </option>
                  ))}
                </select>
                <button onClick={() => commit([...rows, zone], rows.length)}>Duplicate</button>
                <button
                  onClick={() =>
                    commit(
                      rows.filter((_, j) => j !== i),
                      i - 1,
                    )
                  }
                >
                  Delete
                </button>
              </div>
              <select
                aria-label="Sample"
                value={zone.sample}
                onChange={(e) => edit({ sample: e.target.value })}
              >
                {files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <div
                style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(66px,1fr))', gap: 5 }}
              >
                {fields.map(([field, title, step]) => (
                  <label
                    key={i + field + zone[field]}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'minmax(0,1fr)',
                      minWidth: 0,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {tr(title)}
                    <input
                      type="number"
                      defaultValue={+zone[field].toFixed(6)}
                      step={step ?? 1}
                      style={{ width: '100%', minWidth: 0 }}
                      onBlur={(e) => {
                        if (
                          e.target.value !== e.target.defaultValue &&
                          !edit({ [field]: e.target.valueAsNumber })
                        )
                          e.target.value = e.target.defaultValue
                      }}
                    />
                  </label>
                ))}
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={zone.off}
                  onChange={(e) => edit({ off: e.target.checked, legato: undefined, previous: undefined })}
                />
                {tr('Note off')}
              </label>
              {!zone.off && (
                <label>
                  <input
                    type="checkbox"
                    checked={!!zone.legato}
                    onChange={(e) => edit({ legato: e.target.checked || undefined, previous: undefined })}
                  />
                  {tr('Legato')}
                </label>
              )}
              {zone.legato && (
                <label>
                  {tr('Previous')} MIDI
                  <input
                    type="number"
                    min={0}
                    max={127}
                    key={i + ':from:' + zone.previous}
                    defaultValue={zone.previous ?? ''}
                    onBlur={(e) => edit({ previous: e.target.value ? e.target.valueAsNumber : undefined })}
                  />
                </label>
              )}
            </>
          )}
        </>
      )}
      {(acoustic || bank || node.sample) && (
        <>
          <div className="pt-row">
            <button
              onClick={() =>
                task(async () => {
                  if (acoustic) await preloadAcoustic(instrument)
                  else await samples(new OfflineAudioContext(2, 1, 48000))
                })
              }
            >
              {tr('Preload')}
              {(acoustic ? acousticReady(instrument) : samplesReady(node)) ? ' ✓' : ''}
            </button>
            <button onClick={preview}>Preview</button>
            <input
              aria-label="Pitch"
              type="number"
              min={0}
              max={127}
              style={{ width: 54 }}
              value={key}
              onChange={(e) => pitch(Math.max(0, Math.min(127, +e.target.value)))}
            />
            <input
              aria-label="Velocity"
              type="number"
              min={1}
              max={127}
              style={{ width: 54 }}
              value={strength}
              onChange={(e) => velocity(Math.max(1, Math.min(127, +e.target.value)))}
            />
          </div>
        </>
      )}
      <div>
        {tr('Sustain pedal')} · {tr('Steps')} 0–{span}
      </div>
      <div className="pt-row">
        <input
          aria-label="Start"
          type="number"
          min={0}
          max={span}
          value={down}
          onChange={(e) => start(+e.target.value)}
        />
        <input
          aria-label="End"
          type="number"
          min={0}
          max={span}
          value={up}
          onChange={(e) => end(+e.target.value)}
        />
        <button
          disabled={
            up > span ||
            !pedalSchema.safeParse([...pedals, { down, up }].sort((a, b) => a.down - b.down)).success
          }
          onClick={() => {
            set({ pedals: [...pedals, { down, up }].sort((a, b) => a.down - b.down) })
            start(up)
            end(Math.min(span, 2 * up - down))
          }}
        >
          Add
        </button>
      </div>
      <div className="pt-row" style={{ flexWrap: 'wrap' }}>
        {pedals.map((r, j) => (
          <button key={j} title="Delete" onClick={() => set({ pedals: pedals.filter((_, k) => k !== j) })}>
            {r.down}–{r.up} ×
          </button>
        ))}
      </div>
    </fieldset>
  )
}
