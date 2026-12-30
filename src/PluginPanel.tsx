import { useReducer, useState, useEffect } from 'react'
import { translate as tr } from './i18n'
import type { PatchNode } from './patchTypes.ts'
import {
  watchPlugin,
  pluginStatus,
  connectPlugin,
  disconnectPlugin,
  isStudio,
  setPluginControl,
} from './plugin.ts'

export function PluginPanel({ node }: { node: PatchNode; restart: () => void }) {
  const [code, input] = useState('')
  const [error, setError] = useState('')
  const [, refresh] = useReducer((v) => v + 1, 0)
  useEffect(() => watchPlugin(refresh), [])
  useEffect(() => {
    input('')
    setError('')
  }, [node.id])
  const status = pluginStatus(node.id)
  if (!isStudio())
    return (
      <small>
        Live VST3 needs the local studio. Use a recorded sample or bypass the module in this copy.
      </small>
    )
  return (
    <>
      <small role="status" style={{ overflowWrap: 'anywhere' }}>
        {error || status.message}
      </small>
      {status.latency ? (
        <small>
          {tr('Buffer')} · {status.latency} {tr('samples')}
        </small>
      ) : null}
      {status.controls.map(([key, value]) => (
        <label key={key} style={{ display: 'grid', gap: 4, overflowWrap: 'anywhere' }}>
          <span>
            {key} <output>{value.toFixed(3)}</output>
          </span>
          <input
            aria-label={key}
            type="range"
            min={0}
            max={1}
            step={0.001}
            defaultValue={value}
            onChange={(e) => setPluginControl(node.id, key, +e.target.value)}
          />
        </label>
      ))}
      {!status.connected ? (
        <>
          <small>
            Start scripts/plugin.py locally. Pair to send audio to an effect or note events to an instrument.
            Playback stop or a graph change ends the connection.
          </small>
          <input
            style={{ minWidth: 0, width: '100%', boxSizing: 'border-box' }}
            aria-label="Plugin pairing code"
            type="password"
            autoComplete="off"
            placeholder="Paste local pairing code"
            value={code}
            onChange={(e) => {
              input(e.target.value)
              setError('')
            }}
          />
          <button
            type="button"
            className="pt-btn"
            disabled={!status.available || !code.trim()}
            onClick={() => {
              try {
                connectPlugin(node.id, code)
                input('')
                setError('')
              } catch (e) {
                setError((e as Error).message)
              }
            }}
          >
            Connect plugin
          </button>
        </>
      ) : (
        <button type="button" className="pt-btn" onClick={() => disconnectPlugin(node.id)}>
          Disconnect plugin
        </button>
      )}
    </>
  )
}
