import { useState, useEffect, useRef, type CSSProperties } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  History,
  PlugZap,
  LoaderCircle,
  Sparkles,
  X,
  AudioLines,
  Drum,
  Waves,
  Bot,
  TriangleAlert,
  Braces,
  Play,
  PanelRightClose,
} from 'lucide-react'
import type { Project, Session, TrackId, Edit } from './types.ts'
import { request, msg, colors, steps, findTrack, type Send } from './util.ts'

import { changes, type Change } from './cherry.ts'
import { applyEdits } from './core.ts'

type Provider = 'codex' | 'claude'
type Providers = Record<Provider, boolean>
const providerNames = { codex: 'Codex', claude: 'Claude Code' }
const art = steps(21).map((i) =>
  steps(121)
    .map((j) => {
      const x = j / 120,
        h = i / 20
      const y =
        48 +
        12 * (h - 0.5) +
        Math.sin(x * Math.PI) * (35 * Math.sin(8 * x - 5 * h + 1) + 12 * Math.cos(15 * x + 4 * h + 1))
      return (j === 0 ? 'M' : 'L') + (x * 320).toFixed(2) + ' ' + y.toFixed(2)
    })
    .join(' '),
)
function Artwork() {
  return (
    <svg className="agent-art" viewBox="0 0 320 100" preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id="sound-glow">
          <stop offset="0" stopColor="#bbfc78" stopOpacity="0" />
          <stop offset=".18" stopColor="#b8fa71" />
          <stop offset=".63" stopColor="#a0ef85" />
          <stop offset=".89" stopColor="#7be4ba" />
          <stop offset="1" stopColor="#7be4ba" stopOpacity="0" />
        </linearGradient>
      </defs>
      {art.map((d, i) => (
        <path
          key={i}
          d={d}
          stroke="url(#sound-glow)"
          strokeWidth=".98"
          fill="none"
          opacity={0.2 + (0.58 * i) / 20}
        />
      ))}
    </svg>
  )
}

function shortcuts(p: Project, id: TrackId): { label: string; icon: typeof Drum; make: () => Edit[] }[] {
  const t = findTrack(p, id),
    drums = p.tracks[0],
    pad = p.tracks[3]
  const warm = t.cutoff > 1400
  return [
    {
      label: (warm ? 'Soften the ' : 'Brighten the ') + t.name.toLowerCase(),
      icon: AudioLines,
      make: () => [
        {
          op: 'track',
          track: id,
          set: { cutoff: Math.round(t.cutoff * (warm ? 0.48 : 2.45)), resonance: warm ? 1.3 : 3.1 },
        },
      ],
    },
    {
      label: 'Add a drum fill in bar 8',
      icon: Drum,
      make: () => {
        const notes = drums.notes.filter((n) => n.step >= 120 && n.pitch !== 38 && n.pitch !== 42)
        return [
          {
            op: 'replace',
            track: 'drums',
            from: 120,
            to: 128,
            notes: notes.concat(
              steps(8).map((i) => ({
                step: 120 + i,
                pitch: i % 3 === 1 ? 42 : 38,
                velocity: 0.3 + 0.09 * i,
                length: 1,
              })),
            ),
          },
        ]
      },
    },
    {
      label: 'Rework the ending',
      icon: Waves,
      make: () => {
        const notes = drums.notes.filter((n) => n.step >= 112 && n.pitch !== 42 && n.pitch !== 46)
        return [
          { op: 'replace', track: 'drums', from: 112, to: 128, notes },
          {
            op: 'track',
            track: 'pad',
            set: {
              lfoTarget: 'cutoff',
              lfoDepth: pad.lfoDepth === 0.78 ? 0.59 : 0.78,
              lfoRate: pad.lfoRate === 1.5 ? 0.5 : 1.5,
              delay: 0.34,
            },
          },
          { op: 'track', track: 'bass', set: { cutoff: p.tracks[1].cutoff === 370 ? 1120 : 370 } },
        ]
      },
    },
  ]
}
type Props = {
  s: Session
  current: TrackId
  send: Send
  notify: (v: string) => void
  connected: boolean
  preview: boolean
  diff: Change[]
  omitted: string[]
  setOmitted: (ids: string[]) => void
  valid: boolean
  listen: (draft: boolean) => void
  openSettings: () => void
  close: () => void
  staticMode?: boolean
}
export function Agent({
  s,
  current,
  send,
  notify,
  connected,
  preview,
  listen,
  openSettings,
  close,
  staticMode,
  diff,
  omitted,
  setOmitted,
  valid,
}: Props) {
  const [providers, setProviders] = useState<Providers>({ codex: false, claude: false })
  const [provider, setProvider] = useState<Provider>('codex')
  const [history, setHistory] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [thinking, setThinking] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const track = findTrack(s.project, current)
  const { draft } = s
  const providerName = providerNames[provider]
  useEffect(() => {
    if (!connected || staticMode) return
    request<Providers>('harnesses')
      .then((p) => {
        setProviders(p)
        if (!p.codex && p.claude) setProvider('claude')
      })
      .catch(() => {})
  }, [connected, staticMode])
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [])
  useEffect(() => {
    if (draft) {
      setHistory(false)
      setError('')
    }
  }, [draft])
  async function ask() {
    if (!prompt.trim() || thinking || !connected || draft) return
    if (!providers[provider]) {
      openSettings()
      return
    }
    const text = prompt.trim()
    setHistory(false)
    setError('')
    setThinking(text)
    try {
      const response = await request<{ edits: Edit[]; label: string }>('ask', {
        prompt: text,
        revision: s.revision,
        track: current,
        provider,
      })
      const accepted = await send(
        { type: 'propose', edits: response.edits, label: response.label, author: providerName },
        s.revision,
      )
      if (accepted) setPrompt('')
    } catch (e) {
      setError(msg(e))
    } finally {
      setThinking('')
    }
  }
  const picks = diff.filter((c) => !omitted.includes(c.id))
  const accept = () =>
    send(
      !omitted.length
        ? { type: 'accept' }
        : {
            type: 'apply',
            label: ('Kept ' + picks.length + ' of ' + diff.length + ' · ' + draft?.label).slice(0, 160),
            edits: picks.map((c) => c.edit),
          },
      s.revision,
    )
  return (
    <aside className="agent">
      <div className="agent-head">
        <div className="lineup">
          <Sparkles size={17} className="mint" />
          <h2>Agent</h2>
          <i
            title={connected ? 'Studio connected' : 'Reconnecting'}
            className={'status-dot' + (connected ? ' ok' : '')}
          />
        </div>
        <div className="lineup">
          <button
            className={'icon' + (history ? ' active' : '')}
            title="Session history"
            aria-label="Session history"
            onClick={() => setHistory((v) => !v)}
          >
            <History />
          </button>
          <button className="icon" title="Connect agents" aria-label="Connect agents" onClick={openSettings}>
            <PlugZap />
          </button>
          <button className="icon agent-dismiss" aria-label="Hide agent" onClick={close}>
            <PanelRightClose />
          </button>
        </div>
      </div>
      <div className="agent-feed">
        {history ? (
          <div className="log">
            <div className="row">
              <h3>Session history</h3>
              <button className="icon" aria-label="Close history" onClick={() => setHistory(false)}>
                <X />
              </button>
            </div>
            {!s.activity.length && <p>Edits from this studio and connected agents will appear here.</p>}
            {s.activity.map((a, j) => (
              <div key={j} className="logline">
                <div>{a.label}</div>
                <small>
                  {a.author} · {new Date(a.time).toLocaleTimeString()}
                </small>
              </div>
            ))}
          </div>
        ) : draft ? (
          <div className="draft">
            <div className="overline">
              <i className="dot" /> {draft.author} · Draft
            </div>
            <h3>{draft.label}</h3>
            <div className="row tally">
              <span>
                {picks.length} of {diff.length} changes
              </span>
              <button onClick={() => setOmitted(omitted.length ? [] : diff.map((c) => c.id))}>
                {omitted.length ? 'Select all' : 'Clear all'}
              </button>
            </div>
            <div className="changes">
              {diff.length
                ? diff.map((c) => (
                    <label key={c.id}>
                      <input
                        type="checkbox"
                        checked={!omitted.includes(c.id)}
                        onChange={(e) =>
                          setOmitted(
                            e.target.checked ? omitted.filter((id) => id !== c.id) : [...omitted, c.id],
                          )
                        }
                      />
                      <span>
                        {c.label}
                        <small>{c.detail}</small>
                      </span>
                    </label>
                  ))
                : 'No changes in this version.'}
            </div>
            <div className="compare-controls">
              <p>
                {!valid
                  ? 'Too many notes in this selection.'
                  : picks.some((c) => c.bar !== undefined)
                    ? 'Compare from bar ' + ((picks.find((c) => c.bar !== undefined)?.bar ?? 0) + 1)
                    : 'Preview your selection'}
              </p>
              <div className="ab">
                <button className={!preview ? 'chosen' : ''} onClick={() => listen(false)}>
                  <Play /> A · Original
                </button>
                <button
                  disabled={!picks.length || !valid}
                  className={preview ? 'chosen' : ''}
                  onClick={() => listen(true)}
                >
                  <Play /> B · Selected
                </button>
              </div>
              <div className="row decisions">
                <button className="subtle" onClick={() => send({ type: 'reject' }, s.revision)}>
                  Discard
                </button>
                <button className="primary" disabled={!picks.length || !valid} onClick={accept}>
                  <Check size={15} />
                  {omitted.length ? 'Keep ' + picks.length : 'Keep draft'}
                </button>
              </div>
            </div>
          </div>
        ) : thinking ? (
          <div className="loading-agent">
            <Artwork />
            <p>{thinking}</p>
            <div className="lineup">
              <LoaderCircle size={17} className="spin" />
              {providerName} is editing…
            </div>
            <small>Keep playing. Changes arrive as a draft.</small>
          </div>
        ) : (
          <div className="agent-welcome">
            <Artwork />
            <div className="welcome-text">
              <h3>Shape your sound</h3>
              <p>Try a variation, then keep just the bars and settings you like.</p>
            </div>
            <div className="quick">
              <div className="overline">Quick edits</div>
              {shortcuts(s.project, current).map(({ label, icon: Icon, make }, i) => (
                <button
                  key={i}
                  disabled={!connected}
                  onClick={async () => {
                    setError('')
                    try {
                      const edits = make().filter(
                        (edit) => !('track' in edit) || !findTrack(s.project, edit.track).locked,
                      )
                      if (!edits.length) {
                        notify('Unlock the target track to try this edit.')
                        return
                      }
                      if (!changes(s.project, applyEdits(s.project, edits)).length) {
                        notify('This edit is already in the project.')
                        return
                      }
                      await send({ type: 'propose', edits, label, author: 'Quick edit' }, s.revision)
                    } catch (e) {
                      notify(msg(e))
                    }
                  }}
                >
                  <Icon size={16} />
                  <span>{label}</span>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            </div>
            {s.activity[0] && (
              <button className="recent" onClick={() => setHistory(true)}>
                <History size={14} />
                <span>{s.activity[0].label}</span>
                <ChevronRight size={14} />
              </button>
            )}
          </div>
        )}
      </div>
      {error && (
        <div className="agent-error">
          <TriangleAlert size={15} />
          <span>{error}</span>
          <button onClick={() => setError('')} aria-label="Dismiss">
            <X size={15} />
          </button>
        </div>
      )}
      {staticMode ? (
        <div className="offline-note">
          <div className="lineup">
            <PlugZap size={16} />
            Offline studio
          </div>
          <p>Quick edits run on this device. Use the local server for Codex or Claude Code.</p>
          <button onClick={openSettings}>
            Agent setup <ChevronRight size={14} />
          </button>
        </div>
      ) : (
        <div className="composer">
          <div className="context" style={{ '--accent': colors[current] } as CSSProperties}>
            <span className="dot" />
            {track.name} <small>· {track.locked ? 'Locked' : 'Selected'}</small>
          </div>
          <textarea
            name="request"
            aria-label="Message agent"
            rows={2}
            placeholder={
              draft
                ? 'Keep or discard this draft first'
                : providers[provider]
                  ? 'Ask ' + providerName + ' to edit…'
                  : 'Connect a local agent…'
            }
            disabled={!!draft || !!thinking}
            value={prompt}
            maxLength={4000}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void ask()
              }
            }}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="compose-actions">
            <div className="picker" ref={box}>
              <button className="provider" aria-label="Choose agent" onClick={() => setOpen(!open)}>
                <Braces size={16} />
                {providers[provider] ? providerName : 'Connect'}
                <ChevronDown size={13} />
              </button>
              {open && (
                <div className="menu providers">
                  {(['codex', 'claude'] as Provider[]).map((id) => (
                    <button
                      key={id}
                      onClick={() => {
                        setOpen(false)
                        if (providers[id]) setProvider(id)
                        else openSettings()
                      }}
                    >
                      <Bot size={15} />
                      {providerNames[id]}
                      <small>{!providers[id] ? 'Setup' : id === provider ? 'Selected' : 'Local'}</small>
                    </button>
                  ))}
                  <button
                    onClick={() => {
                      setOpen(false)
                      openSettings()
                    }}
                  >
                    <PlugZap size={14} />
                    MCP / CLI setup
                  </button>
                </div>
              )}
            </div>
            <button
              title="Send to local agent using your account (Enter)"
              aria-label="Send to agent"
              className="send"
              disabled={!!thinking || !!draft || !prompt.trim() || !connected}
              onClick={ask}
            >
              <ArrowUp size={18} />
            </button>
          </div>
        </div>
      )}
    </aside>
  )
}
