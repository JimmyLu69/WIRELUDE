import { useState } from 'react'
import type { PatchNode } from './patchTypes.ts'
import { formulaDefault, formulaError, formulaSelected } from './formula.ts'

type Props = { node: PatchNode; set: (change: Partial<PatchNode>, label?: string) => void }
export function FormulaPanel({ node, set }: Props) {
  if (!['waveShaper', 'expression'].includes(node.kind)) return null
  return <Editor key={JSON.stringify([node.kind, node.id, node.text])} node={node} set={set} />
}

function Editor({ node, set }: Props) {
  const audio = node.kind === 'waveShaper'
  const [text, edit] = useState(node.text ?? formulaDefault(node.kind))
  const params = { ...node.params, ...(audio ? { shape: 5 } : { fn: 7 }) }
  const error = formulaError({ ...node, text, params })
  const applied = formulaSelected(node) && text === (node.text ?? formulaDefault(node.kind))
  function apply() {
    if (!error && !applied) set({ text, params }, 'Apply ' + (audio ? 'wave shaper' : 'control') + ' formula')
  }
  return (
    <>
      <label htmlFor={'math-' + node.id}>
        Formula <small>{applied ? 'Active' : 'y = f(x)'}</small>
      </label>
      <textarea
        id={'math-' + node.id}
        aria-label="Transfer formula"
        maxLength={256}
        rows={2}
        spellCheck={false}
        value={text}
        aria-invalid={!!error}
        style={{ minHeight: 54, resize: 'vertical' }}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            apply()
          }
        }}
      />
      {error ? (
        <small role="alert" style={{ color: 'var(--warning)' }}>
          {error}
        </small>
      ) : (
        <small>
          x = {audio ? 'input × drive' : 'bipolar input'} · t = seconds · a–e = sliders
          {audio ? ' · x1, x2, y1, y2 = prior samples' : ''}
        </small>
      )}
      <button type="button" className="pt-btn" disabled={!!error || applied} onClick={apply}>
        {applied ? 'Formula applied' : 'Apply formula'}
      </button>
      <details>
        <summary style={{ cursor: 'pointer' }}>Formula help</summary>
        <small style={{ display: 'block', lineHeight: 1.55, overflowWrap: 'anywhere' }}>
          Use + − * / % ^ and parentheses. Constants include pi and tau. Try{' '}
          <code>mix(x, sin(tau*t), 0.2)</code>
          {audio ? ' or ' : '.'}
          {audio && <code>0.8*x+0.2*y1</code>}
          <br />
          Functions include abs, sin, cos, tanh, sqrt, round, min, max, pow and clamp(x, low, high).
          <br />
          The result is limited to ±1 before output scaling. Invalid math returns zero. Selecting a preset
          keeps your saved formula and ignores its sliders.
        </small>
      </details>
    </>
  )
}
