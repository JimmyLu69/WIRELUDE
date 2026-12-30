import { getLanguage, translate as tr, trackTitle } from './i18n'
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

import { changes, selectedEdits, type Change } from './cherry.ts'
import { applyEdits } from './core.ts'
import { specs } from './patch.ts'
import { harmonyLabel } from './harmony.ts'

type Provider = 'codex' | 'claude'
type Providers = Record<Provider, boolean>
const providerNames = { codex: 'Codex', claude: 'Claude Code' }

// Only pass known interface strings to the dictionary. Interpolate afterwards
// so that track names and free-form text can never turn into lookup keys.
function phrase(key: string, fields: Record<string, string | number>) {
  return tr(key).replace(/\{(\w+)\}/g, (part, field) =>
    Object.hasOwn(fields, field) ? String(fields[field]) : part,
  )
}
function quickTitle(label: string, project: Project) {
  if (getLanguage() === 'en') return label
  if (label === 'Rework the ending' || label === 'Add a drum fill in bar 8') return tr(label)
  const match = /^(Soften|Brighten) the (.+)$/.exec(label)
  if (!match) return label
  const track = project.tracks.find((t) => t.name.toLowerCase() === match[2])
  if (track && track.name.toLowerCase() === track.id) return tr(label)
  return phrase(match[1] === 'Soften' ? 'Soften {track}' : 'Brighten {track}', {
    track: track?.name ?? match[2],
  })
}
function authorTitle(author: string) {
  return ['Studio', 'Agent', 'Quick edit'].includes(author) ? tr(author) : author
}

function settingTitle(key: string) {
  switch (key) {
    case 'bpm':
      return tr('Tempo')
    case 'wave':
      return tr('Waveform')
    case 'muted':
      return tr('Mute')
    case 'LFO Rate':
      return tr('LFO rate')
    case 'LFO Depth':
      return tr('LFO depth')
    case 'LFO Target':
      return tr('LFO route')
    default:
      return tr(key)
  }
}

// Studio summaries come from core.describe. Unknown labels and any labels
// supplied by users or external agents are kept verbatim.
function studioSummary(label: string) {
  if (
    ['Undo', 'Redo', 'Tap tempo', 'Edit module', 'Delete module', 'New project', 'Rename project'].includes(
      label,
    )
  )
    return tr(label)
  if (label.startsWith('Loaded ')) return tr('Loaded') + ' · ' + label.slice(7)
  const toggle = /^(Lock|Unlock|Mute|Unmute|Solo|Unsolo) (Drums|Bass|Lead|Pad)$/.exec(label)
  if (toggle) return tr(toggle[2]) + ' · ' + tr(toggle[1])
  const track = /^(Project|Drums|Bass|Lead|Pad) · (.+)$/.exec(label)
  if (track) {
    const range = /^(replace|clear|[+-]?\d+ st) (bar|bars|step|steps) (\d+(?:–\d+)?)$/.exec(track[2])
    if (range) {
      const operation =
        range[1] === 'replace' ? tr('Edit notes') : range[1] === 'clear' ? tr('Clear') : range[1]
      const unit = range[2].startsWith('bar') ? tr('Bar') : tr('Step')
      return tr(track[1]) + ' · ' + operation + ' · ' + unit + ' ' + range[3]
    }
    const fields = track[2].split(', ')
    if (
      fields.every((key) =>
        /^(bpm|key|name|muted|solo|volume|pan|wave|cutoff|resonance|attack|release|delay|LFO (Rate|Depth|Target))$/.test(
          key,
        ),
      )
    )
      return tr(track[1]) + ' · ' + fields.map(settingTitle).join(', ')
  }
  const module = /^(Add|Connect) (.+)$/.exec(label)
  if (module && Object.values(specs).some((s) => s.name === module[2]))
    return tr(module[1]) + ' ' + tr(module[2])
  return label
}
function activityTitle(s: Session, index: number) {
  const { label, author } = s.activity[index]
  if (getLanguage() === 'en') return label
  const proposal = /^Proposed · (.+)$/s.exec(label)
  // External clients may provide arbitrary labels, even ones beginning with
  // "Proposed". Require a matching draft or decision before translating those.
  const next = s.activity[index - 1]
  const current =
    index === 0 && s.draft?.author === author && label === ('Proposed · ' + s.draft.label).slice(0, 160)
  const decided = next && /^(Accepted|Discarded|Kept \d+ of \d+) · /.test(next.label)
  if (
    proposal &&
    (author === 'Quick edit' || current || (decided && next.label.endsWith(' · ' + proposal[1])))
  )
    return (
      tr('Proposed') + ' · ' + (author === 'Quick edit' ? quickTitle(proposal[1], s.project) : proposal[1])
    )
  const decision = /^(Accepted|Discarded|Kept (\d+) of (\d+)) · (.+)$/s.exec(label)
  if (decision) {
    const previous = s.activity[index + 1]
    if (author !== 'Studio' && previous?.label !== 'Proposed · ' + decision[4]) return label
    const action = decision[2]
      ? phrase('Kept {count} of {total}', { count: decision[2], total: decision[3] })
      : tr(decision[1])
    const title =
      previous?.author === 'Quick edit' && previous.label === 'Proposed · ' + decision[4]
        ? quickTitle(decision[4], s.project)
        : decision[4]
    return action + ' · ' + title
  }
  return author === 'Studio' ? studioSummary(label) : label
}

function scaleTitle(project: Project) {
  const harmony = project.patch?.harmony
  if (!harmony) return tr('Local scales')
  return harmonyLabel(harmony).slice(0, -harmony.mode.length) + tr(harmony.mode)
}
function changeTitle(c: Change, project: Project) {
  if (c.clip || getLanguage() === 'en') return c.label
  const { edit } = c
  if (edit.op === 'module') {
    const n = project.patch?.nodes.find((n) => n.id === edit.id)
    const key = Object.keys(edit.set)[0]
    const p = n && specs[n.kind]?.params[key]
    if (!p || !n || tr(p.label) === p.label) return c.label
    return (n.name || n.id) + ' · ' + tr(p.label) + ' (' + key + ')'
  }
  if (edit.op === 'harmony') return tr('Patch scale')
  if (edit.op === 'patch') return tr('Patch') + ' · ' + tr('Routing')
  if (edit.op === 'project') return tr('Project') + ' · ' + tr(c.label.slice('Project · '.length))
  if (c.track === 'project') return c.label
  const name = trackTitle(findTrack(project, c.track))
  if (c.bar != null) return phrase('Bar {bar}', { bar: c.bar + 1 }) + ' · ' + name
  // The name itself can include a middle dot.
  return name + ' · ' + tr(c.label.slice(c.label.lastIndexOf(' · ') + 3))
}
function changeDetail(c: Change, before: Project, after: Project) {
  if (c.pitch != null || getLanguage() === 'en') return c.detail
  const { edit } = c
  if (edit.op === 'harmony') return scaleTitle(before) + ' → ' + scaleTitle(after)
  if (edit.op === 'patch')
    return edit.value
      ? edit.value.nodes.length + ' ' + tr('modules') + ' · ' + edit.value.cables.length + ' ' + tr('cables')
      : tr('Direct output')
  if (edit.op === 'replace') {
    const parts = c.detail.split(' · ').map((item) => {
      const match = /^([+−]?\d+) notes?( adjusted)?$/.exec(item)
      if (!match) return item
      return match[2] ? phrase('Adjusted {count}', { count: match[1] }) : match[1]
    })
    return tr('Notes') + ' · ' + parts.join(' · ')
  }
  if (edit.op === 'track' && ['muted', 'solo', 'wave', 'lfoTarget'].includes(Object.keys(edit.set)[0]))
    return c.detail
      .split(' → ')
      .map((part) => tr(part))
      .join(' → ')
  // Names, key metadata, numeric values and units are never dictionary keys.
  return c.detail
}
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
          <stop offset="0" stopColor="#329dff" stopOpacity="0" />
          <stop offset=".18" stopColor="#008fff" />
          <stop offset=".63" stopColor="#8258ff" />
          <stop offset=".89" stopColor="#f056a3" />
          <stop offset="1" stopColor="#f056a3" stopOpacity="0" />
        </linearGradient>
      </defs>
      {art.map((d, i) => (
        <path
          key={i}
          d={d}
          stroke="url(#sound-glow)"
          strokeWidth="1.25"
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
  perNote: boolean
  toggleDetail: () => void
  diff: Change[]
  omitted: string[]
  setOmitted: (ids: string[]) => void
  valid: boolean
  mixCheck: () => void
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
  mixCheck,
  openSettings,
  close,
  staticMode,
  perNote,
  toggleDetail,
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
  const groups = new Map<string, { title: string; ids: string[] }>()
  for (const row of diff)
    if (row.clip) {
      const bucket = (key: string, title: string) => {
        if (!groups.has(key)) groups.set(key, { title, ids: [] })
        groups.get(key)!.ids.push(row.id)
      }
      const lane = s.project.production?.timeline?.lanes.find((l) => l.id === row.lane)
      const clip = lane?.clips.find((c) => c.id === row.clip)
      if (lane && clip) {
        bucket('lane/' + lane.id, lane.name)
        bucket('clip/' + clip.id, tr('Clip') + ' · ' + clip.at)
        if (row.track !== 'project') bucket('track/' + row.track, trackTitle(findTrack(s.project, row.track)))
      }
    }
  const firstBar = picks.find((c) => c.bar != null)?.bar
  const accept = () =>
    send(
      !omitted.length
        ? { type: 'accept' }
        : {
            type: 'apply',
            label: ('Kept ' + picks.length + ' of ' + diff.length + ' · ' + draft?.label).slice(0, 160),
            edits: selectedEdits(s.project, picks),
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
            title={connected ? tr('Studio connected') : tr('Reconnecting')}
            className={'status-dot' + (connected ? ' ok' : '')}
          />
        </div>
        <div className="lineup">
          <button className="icon" aria-label="Mix check" title="Mix check" onClick={mixCheck}>
            <AudioLines />
          </button>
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
                <div>{activityTitle(s, j)}</div>
                <small>
                  {authorTitle(a.author)} ·{' '}
                  {new Date(a.time).toLocaleTimeString(getLanguage() === 'en' ? undefined : getLanguage())}
                </small>
              </div>
            ))}
          </div>
        ) : draft ? (
          <div className="draft">
            <div className="overline">
              <i className="dot" /> {authorTitle(draft.author)} · {tr('Draft')}
            </div>
            <h3>{draft.author === 'Quick edit' ? quickTitle(draft.label, s.project) : draft.label}</h3>
            <div className="row tally">
              <span>{phrase('{count} of {total} changes', { count: picks.length, total: diff.length })}</span>
              <button onClick={() => setOmitted(omitted.length ? [] : diff.map((c) => c.id))}>
                {omitted.length ? tr('Select all') : tr('Clear all')}
              </button>
            </div>
            {diff.some((c) => c.bar != null) && (
              <button onClick={toggleDetail}>{perNote ? tr('Bars') : tr('Notes')}</button>
            )}
            {!!groups.size && (
              <div className="note-groups">
                {[...groups].map(([key, g]) => {
                  const ids = new Set(g.ids),
                    on = g.ids.every((id) => !omitted.includes(id))
                  return (
                    <button
                      key={key}
                      aria-pressed={on}
                      onClick={() =>
                        setOmitted(
                          on ? [...new Set([...omitted, ...ids])] : omitted.filter((id) => !ids.has(id)),
                        )
                      }
                    >
                      {g.title} · {ids.size}
                    </button>
                  )
                })}
              </div>
            )}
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
                        {changeTitle(c, s.project)}
                        <small>{changeDetail(c, s.project, draft.project)}</small>
                      </span>
                    </label>
                  ))
                : tr('No changes in this version.')}
            </div>
            <div className="compare-controls">
              <p>
                {!valid
                  ? tr('Too many notes in this selection.')
                  : firstBar != null
                    ? phrase('Compare from bar {bar}', { bar: firstBar + 1 })
                    : tr('Preview your selection')}
              </p>
              <div className="ab">
                <button className={!preview ? 'chosen' : ''} onClick={() => listen(false)}>
                  <Play /> {tr('A · Original')}
                </button>
                <button
                  disabled={!picks.length || !valid}
                  className={preview ? 'chosen' : ''}
                  onClick={() => listen(true)}
                >
                  <Play /> {tr('B · Selected')}
                </button>
              </div>
              <div className="row decisions">
                <button className="subtle" onClick={() => send({ type: 'reject' }, s.revision)}>
                  Discard
                </button>
                <button className="primary" disabled={!picks.length || !valid} onClick={accept}>
                  <Check size={15} />
                  {omitted.length ? phrase('Keep {count}', { count: picks.length }) : tr('Keep draft')}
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
              {phrase('{agent} is editing…', { agent: providerName })}
            </div>
            <small>Keep playing. Changes arrive as a draft.</small>
          </div>
        ) : (
          <div className="agent-welcome">
            <Artwork />
            <div className="welcome-text">
              <h3>Shape your sound</h3>
              <p>Audition a change, then keep the parts you like.</p>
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
                        notify(tr('Unlock the target track to try this edit.'))
                        return
                      }
                      if (!changes(s.project, applyEdits(s.project, edits)).length) {
                        notify(tr('This edit is already in the project.'))
                        return
                      }
                      await send({ type: 'propose', edits, label, author: 'Quick edit' }, s.revision)
                    } catch (e) {
                      notify(msg(e))
                    }
                  }}
                >
                  <Icon size={16} />
                  <span>{quickTitle(label, s.project)}</span>
                  <ArrowUpRight size={14} />
                </button>
              ))}
            </div>
            {s.activity[0] && (
              <button className="recent" onClick={() => setHistory(true)}>
                <History size={14} />
                <span>{activityTitle(s, 0)}</span>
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
            {trackTitle(track)} <small>· {track.locked ? tr('Locked') : tr('Selected')}</small>
          </div>
          <textarea
            name="request"
            aria-label="Message agent"
            rows={2}
            placeholder={
              draft
                ? tr('Keep or discard this draft first')
                : providers[provider]
                  ? tr('Ask ' + providerName + ' to edit…')
                  : tr('Connect a local agent…')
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
                {providers[provider] ? providerName : tr('Connect')}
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
                      <small>
                        {!providers[id] ? tr('Setup') : id === provider ? tr('Selected') : tr('Local')}
                      </small>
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
