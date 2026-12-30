import { useEffect, useState } from 'react'
import type { Patch, PatchNode } from './patchTypes.ts'
import type { Project } from './types.ts'
import { decodeSample } from './samples.ts'
import {
  editPlan,
  extraSampleKinds,
  leaderFor,
  manualPartials,
  partialDetunes,
  stemFile,
  progression,
  stemPlan,
} from './extra-events.ts'

type Props = {
  node: PatchNode
  patch: Patch
  project: Project
  set: (change: Partial<PatchNode>, label?: string) => void
}

function Harmonics({ node, set }: Props) {
  const weights = manualPartials(node.text)
  const [partial, choose] = useState(0)
  const cents = partialDetunes(node.text)
  return (
    <div className="pt-box">
      <div className="pt-row">
        <b>Harmonic levels</b>
        <button onClick={() => set({ text: '' }, 'Reset harmonics')}>Reset</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(16,1fr)', gap: 2 }}>
        {weights.map((weight, i) => (
          <button
            key={i}
            aria-label={'Partial ' + (i + 1) + ' · ' + Math.round(weight * 100) + '%'}
            title={'Partial ' + (i + 1) + ' · ' + Math.round(weight * 100) + '%'}
            disabled={i >= node.params.partials}
            style={{
              display: 'flex',
              padding: 0,
              height: 64,
              minWidth: 0,
              borderRadius: 2,
              alignItems: 'end',
              background: '#24282e',
            }}
            onClick={() => {
              const next = weights.slice()
              next[i] = weight <= 0 ? 1 : Math.max(0, weight - 0.25)
              choose(i)
              set({ text: [...next, ...cents].join(' ') }, 'Shape partial ' + (i + 1))
            }}
          >
            <i style={{ background: 'var(--mint)', height: 100 * weight + '%', width: '100%' }} />
          </button>
        ))}
      </div>
      <label>
        Detune partial
        <select aria-label="Detune partial" value={partial} onChange={(e) => choose(+e.target.value)}>
          {cents.map((_, i) => (
            <option key={i} value={i}>
              {i + 1}
            </option>
          ))}
        </select>
      </label>
      <label>
        Cents
        <input
          aria-label="Harmonic cents"
          key={partial + '-' + cents[partial]}
          type="number"
          min={-100}
          max={100}
          step={0.1}
          defaultValue={cents[partial]}
          onBlur={(e) => {
            const value = Math.max(-100, Math.min(100, +e.target.value))
            const next = cents.map((v, i) => (i === partial ? value : v))
            if (value !== cents[partial]) set({ text: [...weights, ...next].join(' ') }, 'Detune partial')
          }}
        />
      </label>
      <button onClick={() => set({ text: weights.join(' ') }, 'Reset partial tuning')}>Reset detuning</button>
      <small>
        Tap to trim a partial by 25%. Tap a silent partial to restore it. Higher harmonics follow the peak
        controls.
      </small>
    </div>
  )
}

type Wave = { id: string; duration: number; levels: number[] }
async function waveform(id: string): Promise<Wave> {
  const sample = await decodeSample(new OfflineAudioContext(2, 1, 48000), id)
  const data = sample.getChannelData(0)
  const width = data.length / 160
  const levels = Array.from({ length: 160 }, (_, i) => {
    let peak = 0
    const end = Math.min(data.length, Math.ceil((i + 1) * width))
    const stride = Math.max(1, Math.floor(width / 1024))
    for (let k = Math.floor(i * width); k < end; k += stride) peak = Math.max(peak, Math.abs(data[k]))
    return Math.min(1, peak)
  })
  return { id, duration: sample.duration, levels }
}
function Recording({ node, patch, project, set }: Props) {
  const file = node.kind === 'producer' ? node.sample : stemFile(node, patch)
  const [wave, show] = useState<Wave>()
  const [error, fail] = useState('')
  useEffect(() => {
    let current = true
    fail('')
    if (file)
      void waveform(file)
        .then((result) => {
          if (current) show(result)
        })
        .catch(() => {
          if (current) fail('Could not read this recording.')
        })
    return () => {
      current = false
    }
  }, [file])
  const duration = file === wave?.id ? wave?.duration : undefined
  const producer = node.kind === 'producer'
  const edit = producer && duration ? editPlan(node, patch, duration, project.bpm) : undefined
  const leader = producer ? undefined : leaderFor(node, patch)
  const region = leader ? stemPlan(node, patch, project.bpm, 0) : undefined
  const start = edit?.start ?? region?.start ?? 0
  const length = edit?.span ?? region?.seconds ?? 0
  return (
    <div className="pt-box">
      {!producer && (
        <div>
          <b>Group {node.params.group}</b>
          <small style={{ display: 'block', overflowWrap: 'anywhere', marginTop: 5 }}>
            {!leader
              ? 'No active stem leader in this group.'
              : node.kind === 'controllingSong' && node.id !== leader.id
                ? 'Another leader already sets timing. Change group to take control.'
                : (leader.id === node.id ? 'Leading' : 'Following ' + (leader.name ?? leader.id)) +
                  ' · ' +
                  patch.nodes.filter(
                    (n) => n.kind === 'followingSong' && !n.bypass && n.params.group === node.params.group,
                  ).length +
                  ' followers'}
          </small>
        </div>
      )}
      {duration && wave ? (
        <>
          <svg
            role="img"
            aria-label="Source recording and selected region"
            viewBox="0 0 320 64"
            style={{ width: '100%', display: 'block', background: '#161a1e' }}
          >
            <rect x={(start * 320) / duration} width={(length * 320) / duration} height="64" fill="#285549" />
            {wave.levels.map((v, i) => (
              <line
                key={i}
                x1={i * 2 + 1}
                x2={i * 2 + 1}
                y1={31 - 30 * v}
                y2={33 + 30 * v}
                stroke="#a7ed91"
              />
            ))}
            {edit &&
              Array.from(
                { length: node.params.bars },
                (_, i) =>
                  !edit.bars.includes(i + 1) && (
                    <rect
                      key={i}
                      x={((edit.start + edit.sourceBar * i) * 320) / duration}
                      width={(edit.sourceBar * 320) / duration}
                      height="64"
                      fill="#15181b"
                      fillOpacity=".8"
                    />
                  ),
              )}
          </svg>
          <small>
            {duration.toFixed(2)} s file
            {length > 0 ? ' · ' + start.toFixed(2) + '–' + (start + length).toFixed(2) + ' s selected' : ''}
          </small>
        </>
      ) : (
        <small>{error || (file ? 'Reading audio…' : 'Choose a recording from the sample library.')}</small>
      )}
      {edit && (
        <>
          <div className="pt-row">
            <b>Play bars</b>
            <button onClick={() => set({ text: '' }, 'Restore all bars')}>All</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8,minmax(0,1fr))', gap: 3 }}>
            {Array.from({ length: node.params.bars }, (_, i) => {
              const active = edit.bars.includes(i + 1)
              return (
                <button
                  key={i}
                  aria-label={'Source bar ' + (i + 1)}
                  aria-pressed={active}
                  style={{
                    padding: '6px 0',
                    color: active ? 'var(--mint)' : '#999',
                    background: active ? '#27443b' : '#24282e',
                  }}
                  onClick={() => {
                    const skipped = Array.from({ length: node.params.bars }, (_, j) => j + 1).filter((j) =>
                      j === i + 1 ? active : !edit.bars.includes(j),
                    )
                    set({ text: skipped.join(' ') }, 'Toggle source bar ' + (i + 1))
                  }}
                >
                  {i + 1}
                </button>
              )
            })}
          </div>
          <small>
            {edit.tempo.toFixed(1)} BPM source · {edit.rate.toFixed(3)}× · {edit.bars.length} bars retained
          </small>
          {!edit.bars.length && <small>Enable a bar to hear this clip.</small>}
        </>
      )}
      {region && duration && region.start + region.seconds > duration + 1e-7 && (
        <small>
          The region extends past this file. Short stems end in silence. Shorten the leader’s span to loop in
          sync.
        </small>
      )}
    </div>
  )
}

export function ExtraPanel(props: Props) {
  const { node } = props
  if (node.kind === 'razor') return <Harmonics {...props} />
  if (node.kind === 'audioClipLauncher') return null
  if (extraSampleKinds.includes(node.kind)) return <Recording key={node.id} {...props} />
  if (node.kind !== 'chaosEngine') return null
  const slots = progression(node.text ?? '', node.params.section)
  return (
    <div className="pt-box">
      <b>Section {String.fromCharCode(65 + node.params.section)}</b>
      <small>
        {slots.length
          ? slots
              .map((c) =>
                c.degree < 0
                  ? '·'
                  : String(c.degree + 1) +
                    (c.inversion ? '/' + c.inversion : '') +
                    (c.beats > 1 ? '×' + c.beats : ''),
              )
              .join('  ')
          : 'Empty section. Add a line to the progression.'}
      </small>
      <small>
        Use one line per section. Invalid cells play as rests. Mutation is repeatable with the same seed.
      </small>
    </div>
  )
}
