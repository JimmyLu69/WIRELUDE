import type { Harmony, Patch, PatchNode } from './patchTypes.ts'
import { names } from './events-theory.ts'
import { degrees, harmonyLabel, modes, followsHarmony, scaleNames } from './harmony.ts'

export function HarmonyTools({ patch, save }: { patch: Patch; save: (p: Patch, label: string) => void }) {
  const h = patch.harmony
  const links = patch.nodes.filter((n) => followsHarmony(n.kind) && !n.localScale)
  function change(harmony?: Harmony) {
    save({ ...patch, harmony }, 'Scale · ' + harmonyLabel(harmony))
  }
  const active = h && degrees(h.mode)
  return (
    <div className="pt-box">
      <div className="pt-row">
        <b>Patch scale</b>
        <small>{links.length} linked</small>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: h ? '60px 1fr' : '1fr', gap: 4 }}>
        {h && (
          <select
            aria-label="Patch root"
            value={h.root}
            onChange={(e) => change({ ...h, root: +e.target.value })}
          >
            {names.map((name, i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        )}
        <select
          aria-label="Patch scale"
          value={h?.mode ?? ''}
          onChange={(e) => change(e.target.value ? { mode: e.target.value, root: h?.root ?? 0 } : undefined)}
        >
          <option value="">Local scales</option>
          {modes.map((mode) => (
            <option key={mode}>{mode}</option>
          ))}
        </select>
      </div>
      {h && active ? (
        <>
          <div style={{ display: 'flex', gap: 2, height: 32 }}>
            {names.map((name, i) => {
              const on = active.includes((i + 12 - h.root) % 12)
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => change({ ...h, root: i })}
                  data-tonic={name}
                  aria-label={'Set tonic ' + name}
                  aria-pressed={h.root === i}
                  title={name}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: 0,
                    border: 0,
                    fontSize: 10,
                    justifyContent: 'center',
                    background: h.root === i ? 'var(--action)' : on ? 'var(--tint)' : 'var(--fill)',
                    color: h.root === i ? 'white' : on ? 'var(--blue)' : 'var(--secondary)',
                  }}
                >
                  {name}
                </button>
              )
            })}
          </div>
          <small>{scaleNames(h).join(' · ')}</small>
          <small>
            {links.length
              ? links.map((n) => n.name || n.id).join(', ')
              : 'Add a Scale, grid keyboard or another scale-aware module.'}
          </small>
        </>
      ) : (
        <small>Link theory, keys, pitch detection and correction. Local settings stay saved.</small>
      )}
    </div>
  )
}
export function LinkScale({
  node,
  patch,
  set,
}: {
  node: PatchNode
  patch: Patch
  set: (change: Partial<PatchNode>, reason: string) => void
}) {
  if (!followsHarmony(node.kind) || !patch.harmony) return null
  return (
    <label className="pt-row">
      <input
        type="checkbox"
        style={{ width: 'auto' }}
        checked={!node.localScale}
        onChange={(e) => set({ localScale: e.target.checked ? undefined : true }, 'Link patch scale')}
      />{' '}
      Follow {harmonyLabel(patch.harmony)}
    </label>
  )
}
