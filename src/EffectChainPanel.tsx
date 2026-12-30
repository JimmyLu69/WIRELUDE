import { moduleTitle } from './i18n'
import { useMemo, useState } from 'react'
import { ChevronDown, ChevronUp, Power, X } from 'lucide-react'
import {
  chainsFor,
  editChain,
  insertKinds,
  linkedInsert,
  type ChainEdit,
  type EffectChain,
} from './effectChain.ts'
import { inputs, specs, wire } from './patch.ts'
import type { Patch, PatchNode } from './patchTypes.ts'

type Props = {
  patch: Patch
  node: PatchNode
  save: (next: Patch, reason: string) => void
  notify: (message: string) => void
  pick: (id: string) => void
  preview: boolean
}
const compact = { padding: '4px', flexShrink: 0 }
const label = (n: PatchNode) => n.name || n.id
const pathTitle = (p: EffectChain) =>
  label(p.source) + (p.edges[0].tap ? ' · ' + p.edges[0].tap : '') + ' → ' + label(p.target)
const pathKey = (p: EffectChain) =>
  [
    p.source.id,
    p.edges[0].tap,
    p.target.id,
    p.effects
      .map((n) => n.id)
      .sort()
      .join(','),
  ].join(':')

function Destinations({ patch, node, save, notify, preview }: Props) {
  const current = node.params.route
  const wires = patch.cables.filter((c) => c.from === node.id)
  const routes = new Set([1, 2, current, ...wires.map((c) => Number(c.tap ?? 1))])
  const destinations = patch.nodes.filter((n) => n.id !== node.id && inputs(n.kind).includes('audio'))
  const outputs = (id: number) => wires.filter((c) => Number(c.tap ?? 1) === id)
  function connect(to: string) {
    if (!to) return
    try {
      save(
        wire(patch, { from: node.id, tap: String(current), to, port: 'audio' }),
        'Connect route ' + current,
      )
    } catch {
      notify('Choose a destination that does not create a loop')
    }
  }
  return (
    <div className="pt-box">
      <b>Destinations</b>
      <div style={{ display: 'grid', gap: 5, maxHeight: 174, overflow: 'auto' }}>
        {[...routes]
          .sort((a, b) => a - b)
          .map((id) => {
            const text =
              outputs(id)
                .map(
                  (c) =>
                    (patch.nodes.find((n) => n.id === c.to)?.name || c.to) +
                    (c.port === 'audio' ? '' : ' · ' + c.port),
                )
                .join(', ') || 'Unwired'
            return (
              <button
                key={id}
                className="pt-connection"
                disabled={preview}
                aria-pressed={current === id}
                style={current === id ? { color: 'var(--blue)', borderColor: 'var(--blue)' } : undefined}
                title={text}
                onClick={() => {
                  if (current !== id)
                    save(
                      {
                        ...patch,
                        nodes: patch.nodes.map((n) =>
                          n.id === node.id ? { ...n, params: { ...n.params, route: id } } : n,
                        ),
                      },
                      'Select route ' + id,
                    )
                }}
              >
                {id} · {text}
              </button>
            )
          })}
      </div>
      <select
        aria-label="Connect selected route"
        value=""
        disabled={preview}
        onChange={(e) => connect(e.target.value)}
      >
        <option value="">Connect route {current} to…</option>
        {destinations
          .filter((n) => !outputs(current).some((c) => c.to === n.id && c.port === 'audio'))
          .map((n) => (
            <option key={n.id} value={n.id}>
              {label(n)}
            </option>
          ))}
      </select>
      <small>Choose another number above to add a route. Unwired routes are silent.</small>
    </div>
  )
}

export function EffectChainPanel(props: Props) {
  const { patch, node, save, notify, pick, preview } = props
  const paths = useMemo(() => chainsFor(patch, node.id), [patch, node.id])
  const route = node.kind === 'audioRouter' ? node.params.route : 0
  const [selection, remember] = useState({ route, path: '' })
  const choose = (path: string) => remember({ route, path })
  const [effect, add] = useState('delay')
  const chain = paths.find((p) => selection.route === route && pathKey(p) === selection.path) ?? paths[0]
  function apply(change: ChainEdit) {
    try {
      const next = editChain(patch, chain, change)
      const removed = change.action === 'remove' && chain.effects[change.index].id === node.id
      const reason = {
        add: 'Add effect',
        remove: 'Remove effect from chain',
        move: 'Reorder effects',
        bypass: 'Toggle effect',
      }
      save(next, reason[change.action])
      if (removed) pick(chain.source.id)
      const remaining = chainsFor(next, chain.source.id).filter(
        (p) =>
          p.source.id === chain.source.id &&
          p.edges[0].tap === chain.edges[0].tap &&
          p.target.id === chain.target.id,
      )
      const survivor =
        remaining.find((p) => p.effects.some((n) => chain.effects.some((old) => old.id === n.id))) ??
        remaining.find((p) => change.action === 'add' && p.effects.at(-1)?.id === next.nodes.at(-1)?.id) ??
        remaining[0]
      choose(survivor ? pathKey(survivor) : '')
    } catch (e) {
      notify((e as Error).message)
    }
  }
  return (
    <>
      {node.kind === 'audioRouter' && <Destinations {...props} />}
      {chain && (
        <div className="pt-box" role="group" aria-label="Effect chain">
          <b>Effect chain</b>
          {paths.length > 1 ? (
            <select aria-label="Chain path" value={pathKey(chain)} onChange={(e) => choose(e.target.value)}>
              {paths.map((p) => (
                <option key={pathKey(p)} value={pathKey(p)}>
                  {pathTitle(p)}
                  {p.effects.length ? ' · ' + p.effects.map(label).join(' / ') : ''}
                </option>
              ))}
            </select>
          ) : (
            <small>{pathTitle(chain)}</small>
          )}
          {chain.effects.map((n, i) => {
            const linked = linkedInsert(patch, chain, n.id)
            return (
              <div key={n.id} className="pt-row" style={{ gap: 4 }}>
                <button
                  aria-label={'Bypass ' + n.id}
                  title={n.bypass ? 'Enable' : 'Bypass'}
                  aria-pressed={!!n.bypass}
                  disabled={preview}
                  style={{ ...compact, color: n.bypass ? 'var(--secondary)' : 'var(--blue)' }}
                  onClick={() => apply({ action: 'bypass', index: i })}
                >
                  <Power size={13} />
                </button>
                <button
                  title={label(n) + ' · ' + moduleTitle(specs[n.kind].name)}
                  aria-label={'Edit ' + n.id}
                  style={{
                    ...compact,
                    flex: 1,
                    whiteSpace: 'nowrap',
                    textAlign: 'left',
                    color: node.id === n.id ? 'var(--blue)' : 'var(--ink)',
                  }}
                  onClick={() => pick(n.id)}
                >
                  {i + 1} · {n.name || moduleTitle(specs[n.kind].name)}
                </button>
                <button
                  style={compact}
                  disabled={preview || i === 0}
                  aria-label={'Move ' + n.id + ' up'}
                  title="Move up"
                  onClick={() => apply({ action: 'move', index: i, direction: -1 })}
                >
                  <ChevronUp size={13} />
                </button>
                <button
                  style={compact}
                  disabled={preview || i === chain.effects.length - 1}
                  aria-label={'Move ' + n.id + ' down'}
                  title="Move down"
                  onClick={() => apply({ action: 'move', index: i, direction: 1 })}
                >
                  <ChevronDown size={13} />
                </button>
                <button
                  style={compact}
                  disabled={preview}
                  aria-label={'Remove ' + n.id + ' from chain'}
                  title={linked ? 'Detach from chain and keep other connections' : 'Remove effect'}
                  onClick={() => apply({ action: 'remove', index: i })}
                >
                  <X size={13} />
                </button>
              </div>
            )
          })}
          <div className="pt-row">
            <select
              aria-label="Insert effect"
              style={{ flex: 1 }}
              value={effect}
              onChange={(e) => add(e.target.value)}
            >
              {insertKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {moduleTitle(specs[kind].name)}
                </option>
              ))}
            </select>
            <button
              disabled={preview}
              style={{ flexShrink: 0 }}
              onClick={() => apply({ action: 'add', kind: effect })}
            >
              Add effect
            </button>
          </div>
          {chain.effects.some((n) => linkedInsert(patch, chain, n.id)) && (
            <small>Removing a linked effect keeps its module and other connections.</small>
          )}
        </div>
      )}
    </>
  )
}
