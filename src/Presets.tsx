import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { Patch } from './patchTypes.ts'
import type { Project } from './types.ts'
import { morph } from './morph.ts'
import { validateProject } from './core.ts'
import { msg } from './util.ts'
type Item = { name: string; patch: Patch }
export function SnapshotBlend({
  saved,
  patch,
  save,
}: {
  saved: Item[]
  patch: Patch
  save: (next: Patch, label: string) => void
}) {
  const [a, left] = useState(0),
    [b, right] = useState(1),
    [mix, set] = useState(50)
  const source = (index: number) => (index === 0 ? patch : saved[index - 1]?.patch)
  const first = source(a),
    last = source(b)
  let result
  try {
    result = first && last ? morph(patch, first, last, mix / 100) : undefined
  } catch {
    result = undefined
  }
  const options = (
    <>
      <option value={0}>Current patch</option>
      {saved.map((s, i) => (
        <option key={i} value={i + 1}>
          {s.name}
        </option>
      ))}
    </>
  )
  return (
    <details className="pt-box">
      <summary>Blend snapshots</summary>
      <label>
        A
        <select value={a} aria-label="Snapshot A" onChange={(e) => left(+e.target.value)}>
          {options}
        </select>
      </label>
      <label>
        B
        <select value={b} aria-label="Snapshot B" onChange={(e) => right(+e.target.value)}>
          {options}
        </select>
      </label>
      <label>
        <input
          type="range"
          min="0"
          max="100"
          value={mix}
          aria-label="Snapshot mix"
          onChange={(e) => set(+e.target.value)}
        />
        {mix}%
      </label>
      <small>
        {result?.count
          ? result.count + ' differing parameters'
          : 'Choose snapshots with matching modules and different settings.'}
      </small>
      <button
        disabled={!result?.changes}
        onClick={() => result && save(result.patch, 'Blend snapshots · ' + mix + '%')}
      >
        Apply blend
      </button>
      <small>Routing, samples, automation and wired parameters stay unchanged.</small>
    </details>
  )
}

const slot = (n: number) => 'wirelude.project.slot.' + n
function readSlot(n: number) {
  try {
    const data = localStorage.getItem(slot(n))
    return data ? validateProject(JSON.parse(data)) : null
  } catch {
    return undefined
  }
}
export function ProjectSlots({
  project,
  load,
  busy,
}: {
  project: Project
  load: (p: Project) => void
  busy: boolean
}) {
  const [slots, fill] = useState(() => Array.from({ length: 8 }, (_, i) => readSlot(i)))
  const [confirm, ask] = useState<{ index: number; remove: boolean }>()
  const [error, show] = useState('')
  function write(i: number, remove = false) {
    if (slots[i] !== null && (confirm?.index !== i || remove !== confirm.remove)) {
      ask({ index: i, remove })
      return
    }
    try {
      if (remove) localStorage.removeItem(slot(i))
      else localStorage.setItem(slot(i), JSON.stringify(project))
      fill(slots.map((p, j) => (i === j ? (remove ? null : project) : p)))
      ask(undefined)
      show('')
    } catch (e) {
      show(msg(e))
    }
  }
  return (
    <div className="slots">
      <p>
        Save the current project in this browser. Samples stay in the local library. Loading a slot can be
        undone.
      </p>
      {slots.map((p, i) => (
        <div key={i} className="lineup">
          <button
            className="slot-open"
            aria-label={'Load slot ' + (i + 1)}
            disabled={!p || busy}
            onClick={() => p && load(p)}
          >
            <b>{i + 1}</b>
            <span dir="auto">{p === null ? 'Empty slot' : (p?.name ?? 'Unavailable')}</span>
          </button>
          <button className="subtle" aria-label={'Save slot ' + (i + 1)} onClick={() => write(i)}>
            {confirm?.index === i && !confirm.remove ? 'Replace?' : 'Save'}
          </button>
          {p !== null && (
            <button className="icon" aria-label={'Delete slot ' + (i + 1)} onClick={() => write(i, true)}>
              {confirm?.index === i && confirm.remove ? 'Delete?' : <Trash2 />}
            </button>
          )}
        </div>
      ))}
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
