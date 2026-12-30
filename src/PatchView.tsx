import { acousticInfo, supportsBow } from './voices-acoustic.ts'
import { chamberPatch } from './chamber.ts'
import { SoundPicker } from './SoundPicker'
import { DrumPanel } from './DrumPanel'
import { HarmonyTools, LinkScale } from './HarmonyTools.tsx'
import { songClock, selectSong } from './songClock.ts'
import { followsHarmony, overridden, harmonicNode } from './harmony.ts'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as Pointer,
} from 'react'
import {
  ArrowLeft,
  AudioLines,
  AudioWaveform,
  ChartNoAxesColumn,
  Drum,
  Guitar,
  Layers,
  Music2,
  Piano,
  SlidersHorizontal,
  Volume2,
  Waves,
  Box,
  Camera,
  Cable as WireIcon,
  Check,
  ChevronDown,
  Copy,
  Focus,
  Minus,
  Plus,
  Power,
  Redo2,
  Search,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import type { Project, Session } from './types.ts'
import type { PatchNode, Patch, ParamSpec } from './patchTypes.ts'
import {
  accepts,
  cableSignal,
  bandPatch,
  harmonyPatch,
  directPatch,
  synthPatch,
  makeNode,
  inputs,
  outlet,
  taps,
  inlet,
  patchSchema,
  specs,
  stepsFor,
  wire,
} from './patch.ts'
import { PluginPanel } from './PluginPanel.tsx'
import { uiMetrics } from './provider.ts'
import { Recorder } from './Recorder.tsx'
import { AutomationControl, type WriteLane } from './AutomationControl.tsx'
import { Scope, ModuleTools } from './PatchTools.tsx'
import { EffectChainPanel } from './EffectChainPanel.tsx'
import { clamp, msg, download } from './util.ts'
import { getLanguage, moduleTitle, translate as tr } from './i18n'
import type { Engine } from './audio.ts'
import './patch.css'
import './patch-theme.css'

interface Props {
  project: Project
  s: Session
  playing: boolean
  preview: boolean
  engine: Engine
  commit: (p: Patch | null, label: string, bpm?: number, key?: string) => void
  notify: (m: string) => void
  undo: () => void
  redo: () => void
  seek: (pos: number) => void
  step: number
  region?: [number, number]
  setRegion: (r?: [number, number]) => void
  back: () => void
  agent: () => void
  restart: () => void
  registerInsert?: (add?: (kind: string, values?: Record<string, number>) => void) => void
}
type Pt = { x: number; y: number }
type View = Pt & { z: number }
import { SnapshotBlend } from './Presets.tsx'
type Shelf = { name: string; patch: Patch }
const color = {
  audio: 'var(--pt-audio)',
  events: 'var(--pt-events)',
  control: 'var(--pt-control)',
  none: 'var(--secondary)',
}
const W = 192
const OUT = 52
const portY = (kind: string, i: number) => OUT + (inputs(kind).length >= 8 ? 15 : 22) * i
const height = (kind: string) => {
  const count = inputs(kind).length
  return Math.max(
    122,
    portY(kind, count - 1) + (count >= 8 ? 14 : 43),
    specs[kind].group === 'Monitors' ? 144 : 0,
  )
}
const trackIcons = [Drum, Guitar, Piano, Layers]
function Glyph({ kind, track }: { kind: string; track?: number }) {
  const output = outlet(kind)
  const Icon =
    track !== undefined && trackIcons[track]
      ? trackIcons[track]
      : kind === 'output'
        ? Volume2
        : kind === 'bus'
          ? SlidersHorizontal
          : specs[kind].group === 'Monitors'
            ? ChartNoAxesColumn
            : output === 'events'
              ? Music2
              : output === 'control'
                ? Waves
                : output === 'audio'
                  ? AudioWaveform
                  : Box
  return <Icon className="pt-glyph" aria-hidden="true" />
}

// A miniature of the arrangement lane, including rests. Never synthesize decorative audio data.
function LanePreview({ track }: { track: Project['tracks'][number] }) {
  const notes = track.notes
  const lo = Math.min(...notes.map((n) => n.pitch)),
    hi = Math.max(...notes.map((n) => n.pitch))
  return (
    <svg
      className="pt-lane-preview"
      viewBox="0 0 256 42"
      preserveAspectRatio="none"
      role="img"
      aria-label={notes.length + ' ' + tr('notes')}
    >
      {Array.from({ length: 8 }, (_, bar) => (
        <path key={bar} d={'M' + bar * 32 + ' 0v42'} stroke="currentColor" opacity=".24" />
      ))}
      {notes.map((n, i) => (
        <rect
          key={i}
          x={n.step * 2}
          y={3 + (30 * (hi - n.pitch)) / Math.max(1, hi - lo)}
          width={Math.max(2, n.length * 2 - 1)}
          height="6"
          rx="1"
          fill="currentColor"
          opacity={0.4 + 0.6 * n.velocity}
        />
      ))}
    </svg>
  )
}
// Signal names and connection values stay in the graph's original vocabulary.
function label(kind: string, port: string) {
  if (!port.startsWith('@')) return tr(port)
  const param = specs[kind].params[port.slice(1)]
  return param ? tr(param.label) : port
}
function portName(kind: string, port: string) {
  if (!port.startsWith('@')) return tr(port)
  const param = specs[kind].params[port.slice(1)]
  if (!param) return port
  const translated = tr(param.label)
  return translated !== param.label ? '@' + translated : port
}
function controlValue(param: ParamSpec, value: number) {
  const option = param.options?.[value]
  return option != null ? tr(option) : Number(value.toFixed(3))
}
function tapLabel(tap: string) {
  if (/^Key \d+$/.test(tap)) return tr('Key') + tap.slice(3)
  return /^[A-H]$|^\d+$/.test(tap) ? tap : tr(tap)
}
function nodeTitle(n: PatchNode) {
  // Only the built-in direct-routing template seeds track names. Never feed
  // user-entered text (including a name like "Filter") to the translator.
  const track = n.params.track
  if (
    n.name &&
    n.kind === 'trackIn' &&
    n.id === 'track' + track &&
    n.name === ['Drums', 'Bass', 'Lead', 'Pad'][track]
  )
    return tr(n.name)
  return n.name ?? moduleTitle(specs[n.kind].name)
}
const accent = (c: string) => ({ '--port': c }) as CSSProperties
function curve(a: Pt, b: Pt, between?: number) {
  if (between !== undefined) {
    // Turn around vertically stacked modules through their gap, keeping the wire visible.
    return `M${a.x},${a.y} C${a.x + 32},${a.y} ${a.x + 32},${between} ${a.x},${between} L${b.x},${between} C${b.x - 32},${between} ${b.x - 32},${b.y} ${b.x},${b.y}`
  }
  const d = Math.max(46, Math.abs(a.x - b.x) * 0.49)
  return (
    'M' + a.x + ',' + a.y + ' C' + (a.x + d) + ',' + a.y + ' ' + (b.x - d) + ',' + b.y + ' ' + b.x + ',' + b.y
  )
}
function memory<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem('wirelude:' + key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
function store<T>(key: string, value: T) {
  localStorage.setItem('wirelude:' + key, JSON.stringify(value))
}
function Timer({ engine, project, session }: { engine: Engine; project: Project; session: boolean }) {
  const [position, time] = useState(0)
  useEffect(() => {
    const update = () => time(session ? Math.floor(performance.now() / 1000) : engine.getStep())
    update()
    const t = window.setInterval(update, session ? 250 : 80)
    return () => window.clearInterval(t)
  }, [engine, session])
  if (session)
    return (
      <div className="pt-timer">
        <b>
          {[Math.floor(position / 3600), Math.floor(position / 60) % 60, position % 60]
            .map((x) => String(Math.floor(x)).padStart(2, '0'))
            .join(':')}
        </b>
        <small>Session time</small>
      </div>
    )
  const clock = songClock(project.patch)
  const duration = clock?.duration ?? (stepsFor(project.patch) * 15) / project.bpm
  const elapsed = clock?.at(position) ?? (position * 15) / project.bpm
  return (
    <div className="pt-timer">
      <b>{elapsed.toFixed(2)} s</b>
      <small>
        {Math.ceil((duration - elapsed) * 10) / 10} s left · step {Math.floor(position) + 1}
      </small>
    </div>
  )
}
function PatchTimeline({ engine, project, seek, playing, step, region, setRegion }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const span = stepsFor(project.patch)
  const bars = project.patch?.bars ?? 8
  const anchor = useRef<number | undefined>(undefined)
  useEffect(() => {
    let raf = 0
    function draw() {
      if (ref.current)
        ref.current.style.setProperty(
          '--position',
          (((playing ? engine.getStep() : step) % span) / span) * 100 + '%',
        )
      if (playing) raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [engine, span, step, playing])
  return (
    <div
      className="pt-timeline"
      ref={ref}
      title="Click to seek · Shift-drag to loop bars · double-click to clear"
      onDoubleClick={() => setRegion(undefined)}
      onPointerUp={(e) => {
        if (anchor.current === undefined) return
        const r = e.currentTarget.getBoundingClientRect()
        const from = anchor.current,
          to = clamp(Math.floor(((e.clientX - r.x) / r.width) * bars), 0, bars - 1)
        anchor.current = undefined
        const bounds: [number, number] = [Math.min(from, to), Math.max(from, to) + 1]
        setRegion(bounds)
        seek((bounds[0] * span) / bars)
      }}
      onPointerDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        if (e.shiftKey) {
          anchor.current = clamp(Math.floor(((e.clientX - r.x) / r.width) * bars), 0, bars - 1)
          e.currentTarget.setPointerCapture(e.pointerId)
          return
        }
        seek(clamp(Math.floor(((e.clientX - r.x) / r.width) * span), 0, span - 1))
      }}
    >
      {Array.from({ length: bars }, (_, i) => (
        <span className={region && i >= region[0] && i < region[1] ? 'pt-looped' : ''} key={i}>
          {i % (bars > 32 ? 4 : bars > 16 ? 2 : 1) === 0 ? i + 1 : ''}
        </span>
      ))}
    </div>
  )
}
const fresh = (kind: string) => kind.slice(0, 18) + '_' + crypto.randomUUID().slice(0, 6)
const groupNames = [...new Set(Object.values(specs).map((v) => v.group))].sort()
// Fold Latin accents for typing convenience. Marks in Indic and Thai scripts
// carry vowels and tones, so never remove combining marks indiscriminately.
const searchText = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim()
function moduleIndex(language: string) {
  const collator = new Intl.Collator(language || undefined, { numeric: true })
  const groups = groupNames
    .map((value) => ({ value, name: tr(value) }))
    .sort((a, b) => collator.compare(a.name, b.name))
  const modules = Object.entries(specs)
    .map(([kind, spec]) => {
      const name = moduleTitle(spec.name)
      const titles = [spec.name, kind, name].map(searchText)
      const text = searchText([spec.description, tr(spec.description), spec.group, tr(spec.group)].join(' '))
      return { kind, name, group: spec.group, titles, text }
    })
    .sort((a, b) => collator.compare(a.name, b.name))
  return { groups, modules }
}
function matchingModules(modules: ReturnType<typeof moduleIndex>['modules'], group: string, query: string) {
  const needle = searchText(query)
  const filtered = group ? modules.filter((m) => m.group === group) : modules
  if (!needle) return filtered
  const rank = (m: (typeof modules)[number]) => {
    if (m.titles.includes(needle)) return 0
    if (m.titles.some((t) => t.startsWith(needle))) return 1
    if (m.titles.some((t) => t.includes(needle))) return 2
    return m.text.includes(needle) ? 3 : 4
  }
  return filtered
    .map((m) => ({ m, priority: rank(m) }))
    .filter((x) => x.priority < 4)
    .sort((a, b) => a.priority - b.priority)
    .map(({ m }) => m)
}
function Control({
  param,
  p,
  value,
  commit,
  update,
  automation,
}: {
  param: string
  p: ParamSpec
  value: number
  commit: (x: number) => void
  update: (x: number) => void
  automation?: WriteLane
}) {
  const [pending, drag] = useState<number | null>(null)
  const [armed, arm] = useState(false)
  const available = !!automation && !automation.disabled
  const writing = armed && available
  useEffect(() => {
    if (!available) arm(false)
  }, [available])
  const val = pending ?? value
  function finish(x: number) {
    drag(null)
    if (x !== value) commit(x)
  }
  const name = tr(p.label)
  const title = name + (p.unit ? ' · ' + tr(p.unit) : '')
  return (
    <div className="pt-control" title={name === p.label ? param : name + ' · ' + param}>
      <div className="pt-row">
        <label>{title}</label>
        {automation && !p.options && (
          <button
            className={writing ? 'is-red' : ''}
            style={{ padding: '2px 5px', minHeight: 20, flexShrink: 0, fontSize: 10 }}
            aria-label={tr('Record {label} automation').replace('{label}', () => name)}
            aria-pressed={writing}
            title={tr(automation.disabled ?? (writing ? 'Disarm automation' : 'Record slider movements'))}
            disabled={!!automation.disabled}
            onClick={() => arm(!armed)}
          >
            {writing ? '● REC' : '○ REC'}
          </button>
        )}
        {p.options ? (
          <select aria-label={name} value={value} onChange={(e) => finish(+e.target.value)}>
            {p.options.map((o, i) => (
              <option key={i} value={i}>
                {tr(o)}
              </option>
            ))}
          </select>
        ) : (
          <input
            key={val}
            aria-label={tr('{label} value').replace('{label}', () => name)}
            disabled={writing}
            type="number"
            step={p.step}
            min={p.min}
            max={p.max}
            defaultValue={val}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            onBlur={(e) => {
              const x = clamp(+e.target.value, p.min, p.max)
              finish(p.step === 1 ? Math.round(x) : x)
            }}
          />
        )}
      </div>
      {writing && automation ? (
        <AutomationControl
          key={automation.revision}
          lane={automation}
          p={{ ...p, label: name }}
          {...{ value, update }}
        />
      ) : (
        !p.options && (
          <input
            type="range"
            style={
              {
                '--pt-level': ((val - p.min) / Math.max(0.000001, p.max - p.min)) * 100 + '%',
              } as CSSProperties
            }
            aria-label={name}
            min={p.min}
            max={p.max}
            step={p.step}
            value={val}
            onDoubleClick={() => finish(p.initial)}
            onChange={(e) => {
              drag(+e.target.value)
              update(+e.target.value)
            }}
            onPointerUp={(e) => finish(+e.currentTarget.value)}
            onPointerCancel={() => {
              drag(null)
              update(value)
            }}
            onKeyUp={(e) => finish(+e.currentTarget.value)}
          />
        )
      )}
    </div>
  )
}
export function PatchView(props: Props) {
  const { project, s, engine, notify, preview, playing, restart } = props
  const active = project.patch
  const p = useMemo(() => active ?? directPatch(), [active])
  const canvas = useRef<HTMLDivElement>(null)
  const [view, position] = useState<View>({ x: 16, y: 20, z: 0.83 })
  useEffect(() => {
    uiMetrics.zoom = view.z
    if (!p.nodes.some((n) => n.kind === 'dataProvider')) return
    let raf = 0,
      last = performance.now()
    function frame(now: number) {
      uiMetrics.frame++
      if (now > last) uiMetrics.fps = Math.round(1000 / (now - last))
      last = now
      uiMetrics.scale = window.visualViewport?.scale ?? 1
      raf = requestAnimationFrame(frame)
    }
    function pointer(e: PointerEvent) {
      const rect = canvas.current?.getBoundingClientRect()
      uiMetrics.screenX = e.clientX
      uiMetrics.screenY = e.clientY
      uiMetrics.x = (e.clientX - (rect?.left ?? 0) - view.x) / view.z
      uiMetrics.y = (e.clientY - (rect?.top ?? 0) - view.y) / view.z
    }
    window.addEventListener('pointermove', pointer)
    raf = requestAnimationFrame(frame)
    return () => {
      window.removeEventListener('pointermove', pointer)
      cancelAnimationFrame(raf)
    }
  }, [p, view])
  const [focus, select] = useState<string[]>(['mix'])
  const node = p.nodes.find((n) => n.id === focus.at(-1))
  function lane(k: string): WriteLane | undefined {
    if (!node || !specs[node.kind].modulatable?.includes(k)) return
    const span = stepsFor(p)
    const bar = span / (p.bars ?? 8)
    return {
      points: node.automation?.[k] ?? [],
      span,
      region: props.region ? [props.region[0] * bar, props.region[1] * bar] : undefined,
      revision: s.revision,
      disabled:
        preview || s.draft
          ? 'Finish the draft before recording'
          : !active || node.bypass
            ? 'Enable this module in an active patch'
            : !playing
              ? 'Press Play to record automation'
              : undefined,
      read: () => engine.getStep(),
      notify,
      commit: (points) =>
        set(
          { automation: { ...node.automation, [k]: points } },
          'Record ' + specs[node.kind].params[k].label + ' automation',
        ),
    }
  }
  const [query, search] = useState(''),
    [group, filter] = useState('')
  const [connect, from] = useState<string>(),
    [tip, setTip] = useState<Pt>()
  const [wireId, choose] = useState<number>(-1)
  const cable = p.cables[wireId]
  const [hover, point] = useState<number>()
  const [library, open] = useState(innerWidth >= 1050)
  const [inspector, inspect] = useState(innerWidth > 820)
  const [shelf, showShelf] = useState(false)
  const [saved, remember] = useState<Shelf[]>(() => memory('shelf', []))
  const [copy, setCopy] = useState<Patch>()
  const [ghost, move] = useState<Record<string, Pt>>({})
  const [map, showMap] = useState(false)
  const [views, bookmarks] = useState<Record<number, View>>(() => memory('views', {}))
  const [spawn, menu] = useState<Pt>()
  const [hot, highlight] = useState('')
  const searchBox = useRef<HTMLInputElement>(null)
  const gesture = useRef<{ start: Pt; view: View; items?: PatchNode[]; id?: string } | undefined>(undefined)
  const language = getLanguage()
  const index = useMemo(() => moduleIndex(language), [language])
  const visible = useMemo(() => matchingModules(index.modules, group, query), [index, query, group])
  const nodes = new Map(p.nodes.map((n) => [n.id, { ...n, ...ghost[n.id] }]))
  const selectedCable = cable && nodes.get(cable.to)
  const channels = cable ? taps(nodes.get(cable.from)!.kind) : []
  const bounds = () => canvas.current!.getBoundingClientRect()
  const at = (clientX: number, clientY: number) => ({
    x: (clientX - bounds().left - view.x) / view.z,
    y: (clientY - bounds().top - view.y) / view.z,
  })
  const center = () => at(bounds().left + bounds().width * 0.5, bounds().top + bounds().height * 0.5)
  function mark(i: number, write = false) {
    if (write) {
      const next = { ...views, [i]: view }
      bookmarks(next)
      try {
        store('views', next)
      } catch {
        notify('Bookmark stored for this session only')
      }
    } else if (views[i]) position(views[i])
  }
  function quick(x: number, y: number) {
    menu({ x, y })
    search('')
    filter('')
  }
  function zoom(z: number, x = bounds().width / 2, y = bounds().height / 2) {
    z = clamp(z, 0.15, 2)
    position({ z, x: x - ((x - view.x) * z) / view.z, y: y - ((y - view.y) * z) / view.z })
  }
  function fit(list = p.nodes, readable = false) {
    if (!list.length || !canvas.current) return
    const x = Math.min(...list.map((n) => n.x)),
      y = Math.min(...list.map((n) => n.y))
    const width = Math.max(...list.map((n) => n.x + W)) - x + 70,
      h = Math.max(...list.map((n) => n.y + height(n.kind))) - y + 70
    const r = bounds(),
      available = r.height - 43,
      z = clamp(Math.min(r.width / width, available / h), 0.15, 1.1)
    if (readable && r.width < 530 && z < 0.66) {
      const mobile = clamp(Math.min(r.width / 524, available / h), 0.62, 0.82)
      position({
        x: 20 - x * mobile,
        y: Math.max(16, (available - (h - 70) * mobile) / 2) - y * mobile,
        z: mobile,
      })
      return
    }
    position({ x: (r.width - width * z) / 2 - (x - 35) * z, y: (available - h * z) / 2 - (y - 35) * z, z })
  }
  useLayoutEffect(() => {
    if (innerWidth > 820) fit(p.nodes, true)
  }, [library, inspector])
  useLayoutEffect(() => {
    if (innerWidth <= 820) fit(p.nodes, true)
  }, [])
  useLayoutEffect(() => {
    props.registerInsert?.((kind, values) => {
      if (Object.hasOwn(specs, kind)) add(kind, undefined, values)
    })
    return () => props.registerInsert?.()
  })
  useEffect(() => {
    let width = innerWidth
    function resize() {
      if (innerWidth === width) return
      width = innerWidth
      if (innerWidth <= 820) {
        open(false)
        inspect(false)
      } else if (innerWidth < 1050) open(false)
      requestAnimationFrame(() => {
        if (canvas.current) fit(p.nodes, true)
      })
    }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [p])
  function toggleLibrary(next: boolean) {
    if (next && innerWidth <= 820) inspect(false)
    open(next)
  }
  function toggleInspector(next: boolean) {
    if (next && innerWidth <= 820) open(false)
    inspect(next)
  }
  function save(next: Patch, reason: string, bpm?: number, key?: string) {
    if (preview) {
      notify('Return to A or keep the draft before editing')
      return
    }
    try {
      props.commit(patchSchema.parse(next), reason, bpm, key)
    } catch (e) {
      notify((e as { issues?: { message: string }[] }).issues?.[0]?.message ?? msg(e))
    }
  }
  function replacePatch(q: Patch, reason: string) {
    save(q, reason)
    choose(-1)
    select(q.nodes.length ? [q.nodes[0].id] : [])
    from(undefined)
    showShelf(false)
    requestAnimationFrame(() => fit(q.nodes, true))
  }
  function set(change: Partial<PatchNode>, reason = 'Edit module') {
    if (node?.kind === 'controllingSong' && change.params && change.params.scene !== node.params.scene)
      return save(selectSong(p, node.id, change.params.scene), reason)
    if (node) save({ ...p, nodes: p.nodes.map((n) => (n.id === node.id ? { ...n, ...change } : n)) }, reason)
  }
  function deselect() {
    choose(-1)
    select([])
    from(undefined)
    setTip(undefined)
  }
  function pick(id: string, multi = false) {
    select(multi ? (focus.includes(id) ? focus.filter((k) => k !== id) : [...focus, id]) : [id])
    choose(-1)
    from(undefined)
  }
  function remove() {
    if (cable) save({ ...p, cables: p.cables.filter((c) => c !== cable) }, 'Disconnect cable')
    else if (focus.length)
      save(
        {
          ...p,
          nodes: p.nodes.filter((n) => !focus.includes(n.id)),
          cables: p.cables.filter((c) => !focus.includes(c.from) && !focus.includes(c.to)),
        },
        'Remove modules',
      )
    deselect()
  }
  function extract(): Patch {
    return {
      nodes: p.nodes.filter((n) => focus.includes(n.id)),
      cables: p.cables.filter((c) => focus.includes(c.from) && focus.includes(c.to)),
    }
  }
  function paste(selection: Patch) {
    if (!selection.nodes.length) return
    const ids = new Map(selection.nodes.map((n) => [n.id, fresh(n.kind)]))
    const x = Math.min(...selection.nodes.map((n) => n.x)),
      y = Math.min(...selection.nodes.map((n) => n.y))
    const ref = center()
    const added = selection.nodes.map((n) => ({
      ...n,
      targets: n.targets?.map((path) => {
        const [id, ...rest] = path.split('/')
        return [ids.get(id) ?? id, ...rest].join('/')
      }),
      watch: n.watch && { ...n.watch, target: ids.get(n.watch.target) ?? n.watch.target },
      cues: n.cues?.map((c) => ({ ...c, target: ids.get(c.target) ?? c.target })),
      scenes: n.scenes?.map((s) => ({
        ...s,
        values: s.values.map((c) => ({ ...c, target: ids.get(c.target) ?? c.target })),
      })),
      id: ids.get(n.id)!,
      x: Math.round(ref.x + n.x - x - W * 0.5),
      y: Math.round(ref.y + n.y - y - 22),
    }))
    const next = {
      ...p,
      nodes: [...p.nodes, ...added],
      cables: [
        ...p.cables,
        ...selection.cables.map((c) => ({ ...c, from: ids.get(c.from)!, to: ids.get(c.to)! })),
      ],
    }
    save(next, 'Paste modules')
    select(added.map((n) => n.id))
    choose(-1)
    showShelf(false)
  }
  function add(kind: string, pt?: Pt, values?: Record<string, number>) {
    if (innerWidth <= 820) open(false)
    menu(undefined)
    const spec = specs[kind]
    const id = fresh(kind)
    const loc = pt ?? center()
    let x = Math.round(loc.x - W / 2),
      y = Math.round(loc.y - 40)
    if (!pt)
      while (p.nodes.some((n) => Math.abs(n.x - x) < W + 15 && Math.abs(n.y - y) < height(n.kind) + 8)) {
        x += 44
        y += 58
      }
    const n = makeNode(kind, id, x, y, values)
    const next: Patch = { ...p, nodes: [...p.nodes, n] }
    const src = connect ?? cable?.from
    if (src && nodes.has(src)) {
      const srcKind = nodes.get(src)!.kind
      const signal =
        cable && !connect ? cableSignal(srcKind, nodes.get(cable.to)!.kind, cable.port) : outlet(srcKind)
      const port = inputs(kind).find((port) =>
        accepts(kind, port, cable && !connect ? signal : cableSignal(srcKind, kind, port)),
      )
      if (port && cable && !connect && outlet(kind) === signal) {
        next.cables = p.cables
          .filter((c) => c !== cable)
          .concat(
            { from: src, tap: cable.tap, to: id, port },
            { from: id, to: cable.to, port: cable.port, amount: cable.amount },
          )
      } else if (port)
        next.cables = p.cables.concat({ from: src, tap: connect ? undefined : cable?.tap, to: id, port })
    }
    save(next, 'Add ' + spec.name)
    pick(id)
    search('')
    if (!pt) requestAnimationFrame(() => (innerWidth <= 820 ? fit([n]) : fit(next.nodes, true)))
  }
  function finish(id: string, port: string) {
    if (!connect) {
      notify('Start at the colored output on the right of a module')
      return
    }
    try {
      const target = nodes.get(id)!
      const param = specs[target.kind].params[port.slice(1)]
      const amount = port.startsWith('@') ? Math.max(0.001, (param.max - param.min) * 0.12) : undefined
      const next = wire(p, { from: connect, to: id, port, amount })
      save(next, 'Connect ' + specs[target.kind].name)
      select([])
      choose(next.cables.length - 1)
    } catch (e) {
      notify((e as { issues?: { message: string }[] }).issues?.[0]?.message ?? msg(e))
    }
    from(undefined)
    setTip(undefined)
  }
  function down(e: Pointer, id?: string) {
    if (e.button !== 0 && e.button !== 1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    if (id) {
      if (e.shiftKey) {
        pick(id, true)
        return
      }
      const list = focus.includes(id) ? focus : [id]
      select(list)
      choose(-1)
      from(undefined)
      gesture.current = {
        start: { x: e.clientX, y: e.clientY },
        view,
        items: p.nodes.filter((n) => list.includes(n.id)),
        id,
      }
    } else {
      deselect()
      gesture.current = { start: { x: e.clientX, y: e.clientY }, view }
    }
  }
  function drag(e: Pointer) {
    if (connect) setTip(at(e.clientX, e.clientY))
    const g = gesture.current
    if (!g) return
    const dx = e.clientX - g.start.x,
      dy = e.clientY - g.start.y
    if (g.items)
      move(
        Object.fromEntries(
          g.items.map((n) => [
            n.id,
            { x: Math.round(n.x + dx / g.view.z), y: Math.round(n.y + dy / g.view.z) },
          ]),
        ),
      )
    else position({ ...g.view, x: g.view.x + dx, y: g.view.y + dy })
  }
  function up(e: Pointer) {
    const g = gesture.current
    if (g?.items && Object.keys(ghost).length) {
      save({ ...p, nodes: p.nodes.map((n) => ({ ...n, ...ghost[n.id] })) }, 'Move modules')
      move({})
    }
    gesture.current = undefined
    const button = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-inlet]')
    if (connect && button) finish(button.dataset.target!, button.dataset.inlet!)
    else if (connect && e.target === canvas.current) quick(e.clientX, e.clientY)
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName) ||
        document.querySelector('dialog[open], [role="dialog"]:not(dialog)')
      )
        return
      const ctrl = e.ctrlKey || e.metaKey
      if (e.key === 'Escape') {
        deselect()
        showShelf(false)
        menu(undefined)
      }
      if (/^Digit[1-9]$/.test(e.code) && !ctrl && !e.altKey) mark(+e.code.at(-1)!, e.shiftKey)
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        remove()
      }
      if ((e.key === '/' && !ctrl) || (e.key === 'Tab' && !e.shiftKey && e.target === document.body)) {
        e.preventDefault()
        toggleLibrary(true)
        requestAnimationFrame(() => searchBox.current?.focus())
      }
      if (e.key === '0' && !ctrl) fit()
      if (ctrl && e.key === 'a') {
        e.preventDefault()
        select(p.nodes.map((n) => n.id))
      }
      if (ctrl && e.key === 'c' && node) {
        e.preventDefault()
        setCopy(extract())
      }
      if (ctrl && e.key === 'v' && copy) {
        e.preventDefault()
        paste(copy)
      }
      if (ctrl && e.key === 'd' && node) {
        e.preventDefault()
        paste(extract())
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  function updateShelf(value: Shelf[]) {
    try {
      store('shelf', value)
      remember(value)
    } catch {
      notify('Preset library full. Save a JSON copy.')
    }
  }
  function snapshot(selection: boolean) {
    const name = window.prompt(
      tr('Preset name'),
      selection ? (node?.name ?? node?.kind) : 'Snapshot ' + (saved.length + 1),
    )
    if (name?.trim()) updateShelf([...saved, { name: name.trim(), patch: selection ? extract() : p }])
  }
  const mini = {
    left: Math.min(0, ...p.nodes.map((n) => n.x - 40)),
    top: Math.min(0, ...p.nodes.map((n) => n.y - 40)),
    right: Math.max(400, ...p.nodes.map((n) => n.x + W + 40)),
    bottom: Math.max(320, ...p.nodes.map((n) => n.y + height(n.kind) + 40)),
  }
  const hotSpec = specs[hot]
  const lead = connect && nodes.get(connect)
  const outletPt = (n: PatchNode) => ({ x: n.x + W, y: n.y + OUT })
  return (
    <section className="pt">
      <div className="pt-top">
        <button className="pt-back" aria-label="Arrangement" title="Arrangement" onClick={props.back}>
          <ArrowLeft />
          Arrangement
        </button>
        <i />
        <WireIcon size={16} />
        <strong>Patch</strong>
        <small>
          {p.nodes.length} {tr('modules')} · {p.cables.length} {tr('cables')}
        </small>
        {!active && (
          <button className="pt-activate" onClick={() => save(p, 'Enable modular routing')}>
            Enable routing
          </button>
        )}
        <span />
        <button
          className={library ? 'on' : ''}
          aria-label="Library"
          aria-pressed={library}
          onClick={() => toggleLibrary(!library)}
          title="Module library"
        >
          <Box />
          Library
        </button>
        <Recorder {...{ project, engine, playing, notify }} />
        <button
          className={shelf ? 'on' : ''}
          aria-label="Patches"
          title="Patches"
          aria-expanded={shelf}
          onClick={() => showShelf(!shelf)}
        >
          <Camera />
          Patches
          <ChevronDown />
        </button>
        <i />
        <button title="Undo" aria-label="Undo" disabled={!s.canUndo} onClick={props.undo}>
          <Undo2 />
        </button>
        <button title="Redo" aria-label="Redo" disabled={!s.canRedo} onClick={props.redo}>
          <Redo2 />
        </button>
        <button
          className={inspector ? 'on' : ''}
          aria-label="Inspector"
          title="Inspector"
          aria-pressed={inspector}
          onClick={() => toggleInspector(!inspector)}
        >
          <AudioLines />
          Inspector
        </button>
        <button aria-label="Agent" title="Agent" onClick={props.agent}>
          <Sparkles />
          Agent
        </button>
      </div>
      {shelf && (
        <div className="pt-shelf">
          <div className="pt-row">
            <b>Routing presets</b>
            <button aria-label="Close patches" onClick={() => showShelf(false)}>
              <X />
            </button>
          </div>
          <button onClick={() => replacePatch(directPatch(), 'Route arrangement')}>
            Arrangement → Mix bus
          </button>
          <button onClick={() => replacePatch(chamberPatch(), 'Chamber ensemble')}>Chamber ensemble</button>
          <button onClick={() => replacePatch(bandPatch(), 'Load modular band')}>
            Modular band · 4 tracks
          </button>
          <button onClick={() => replacePatch(synthPatch(), 'Load synth patch')}>
            Keys + lead → Synth → Reverb
          </button>
          <button
            onClick={() => {
              replacePatch(harmonyPatch(), 'Load scale lab')
              deselect()
              toggleInspector(true)
            }}
          >
            Scale lab · Lead + chords
          </button>
          <button
            onClick={() => {
              deselect()
              toggleInspector(true)
              showShelf(false)
            }}
          >
            Loop length, meter &amp; swing
          </button>
          <button
            onClick={() =>
              replacePatch({ nodes: [makeNode('output', 'master', 500, 180)], cables: [] }, 'New patch')
            }
          >
            Empty patch
          </button>
          <button
            disabled={!active}
            onClick={() => {
              props.commit(null, 'Direct arrangement')
              showShelf(false)
            }}
          >
            Restore direct playback
          </button>
          <div className="pt-row">
            <button onClick={() => snapshot(false)}>Save snapshot</button>
            <button onClick={() => snapshot(true)} disabled={!focus.length}>
              Save selection
            </button>
          </div>
          <small>Saved locally · Load replaces the canvas. Add inserts a copy.</small>
          {!!saved.length && <SnapshotBlend saved={saved} patch={p} save={save} />}
          {saved.map((item, i) => (
            <div className="pt-row" key={i}>
              <span>{item.name}</span>
              <button onClick={() => replacePatch(item.patch, 'Recall preset')}>Load</button>
              <button onClick={() => paste(item.patch)}>Add</button>
              <button onClick={() => updateShelf(saved.filter((v) => v !== item))}>
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
      )}
      <PatchTimeline {...props} />
      <div className="pt-body">
        {library && (
          <div className="pt-library">
            <div className="pt-row pt-heading">
              <b>Module library</b>
              <button aria-label="Close library" onClick={() => open(false)}>
                <X />
              </button>
            </div>
            <div className="pt-search">
              <Search />
              <input
                placeholder="Find module"
                aria-label="Find module"
                ref={searchBox}
                value={query}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && visible[0] && !e.nativeEvent.isComposing) add(visible[0].kind)
                }}
                onChange={(e) => search(e.target.value)}
              />
              {query && (
                <button aria-label="Clear search" onClick={() => search('')}>
                  <X />
                </button>
              )}
              {!query && <kbd>/</kbd>}
            </div>
            <select aria-label="Module category" value={group} onChange={(e) => filter(e.target.value)}>
              <option value="">
                {tr('All modules')} · {index.modules.length}
              </option>
              {index.groups.map(({ value, name }) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
            <div className="pt-list">
              {visible.map(({ kind: k, name }) => (
                <button
                  draggable
                  key={k}
                  aria-label={tr('Add') + ' ' + name}
                  onDragStart={(e) => e.dataTransfer.setData('application/wirelude', k)}
                  onPointerEnter={() => highlight(k)}
                  onFocus={() => highlight(k)}
                  onClick={() => add(k)}
                  style={accent(color[outlet(k) ?? 'none'])}
                >
                  <Glyph kind={k} />
                  <span>{name}</span>
                  <Plus className="pt-add" size={13} />
                </button>
              ))}
              {!visible.length && <small>No matches</small>}
            </div>
            <div className="pt-help">
              {hotSpec ? (
                <>
                  <b>
                    {tr(hotSpec.group)} / {moduleTitle(hotSpec.name)}
                  </b>
                  <p>{tr(hotSpec.description)}</p>
                </>
              ) : (
                <>
                  <b>Build your patch</b>
                  <p>
                    Drag a module onto the canvas or click to add. Select a cable first to insert an effect.
                  </p>
                </>
              )}
            </div>
          </div>
        )}
        <div
          className="pt-stage"
          ref={canvas}
          onContextMenu={(e) => {
            e.preventDefault()
            quick(e.clientX, e.clientY)
          }}
          onPointerMove={drag}
          onPointerUp={up}
          onPointerCancel={() => {
            gesture.current = undefined
            move({})
            from(undefined)
          }}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) {
              menu(undefined)
              down(e)
            }
          }}
          onDoubleClick={(e) => {
            if (e.target === e.currentTarget) {
              toggleLibrary(true)
              requestAnimationFrame(() => searchBox.current?.focus())
            }
          }}
          onWheel={(e) =>
            zoom(view.z * Math.exp(-e.deltaY * 0.0015), e.clientX - bounds().left, e.clientY - bounds().top)
          }
          style={{
            backgroundSize: Math.max(10, 22 * view.z) + 'px ' + Math.max(10, 22 * view.z) + 'px',
            backgroundPosition: view.x + 'px ' + view.y + 'px',
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            const kind = e.dataTransfer.getData('application/wirelude')
            if (specs[kind]) add(kind, at(e.clientX, e.clientY))
          }}
        >
          <div
            className="pt-world"
            style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')' }}
          >
            <svg className="pt-wires">
              {p.cables.map((c, i) => {
                const a = nodes.get(c.from)!,
                  b = nodes.get(c.to)!
                const topNode = a.y < b.y ? a : b,
                  lowerNode = topNode === a ? b : a
                const end = topNode.y + height(topNode.kind)
                const between =
                  Math.abs(a.x - b.x) < W * 0.4 && lowerNode.y > end + 4 ? (end + lowerNode.y) / 2 : undefined
                const d = curve(
                  outletPt(a),
                  { x: b.x, y: b.y + portY(b.kind, inputs(b.kind).indexOf(c.port)) },
                  between,
                )
                const selected = i === wireId || hover === i
                return (
                  <g
                    key={i}
                    style={accent(color[cableSignal(a.kind, b.kind, c.port)!])}
                    className={selected ? 'pt-chosen' : ''}
                  >
                    <path d={d} className="pt-shadow" />
                    <path d={d} className="pt-line" />
                    {c.tap && (
                      <text
                        x={(a.x + W + b.x) / 2}
                        y={
                          (between ?? (a.y + OUT + b.y + portY(b.kind, inputs(b.kind).indexOf(c.port))) / 2) -
                          6
                        }
                        className="pt-tap"
                        textAnchor="middle"
                      >
                        {tapLabel(c.tap)}
                      </text>
                    )}
                    <path
                      d={d}
                      className="pt-hit"
                      onPointerEnter={() => point(i)}
                      onPointerLeave={() => point(undefined)}
                      onClick={() => {
                        from(undefined)
                        select([])
                        choose(i)
                      }}
                      onDoubleClick={() =>
                        save({ ...p, cables: p.cables.filter((v) => v !== c) }, 'Disconnect cable')
                      }
                    />
                  </g>
                )
              })}
              {lead && tip && (
                <path
                  d={curve(outletPt(lead), tip)}
                  className="pt-line"
                  style={accent(color[outlet(lead.kind)!])}
                  strokeDasharray="5 4"
                />
              )}
            </svg>
            {[...nodes.values()].map((n) => {
              const m = specs[n.kind],
                title = nodeTitle(n),
                out = outlet(n.kind),
                ports = inputs(n.kind),
                selected = focus.includes(n.id)
              return (
                <div
                  key={n.id}
                  data-node={n.id}
                  data-kind={n.kind}
                  style={{
                    ...accent(color[out ?? (n.kind === 'output' ? 'audio' : 'none')]),
                    left: n.x,
                    top: n.y,
                    height: height(n.kind),
                  }}
                  className={
                    'pt-node' +
                    (selected ? ' selected' : '') +
                    (n.bypass ? ' bypass' : '') +
                    (ports.length >= 8 ? ' pt-dense' : '')
                  }
                  onPointerDown={(e) => down(e, n.id)}
                  onDoubleClick={() => toggleInspector(true)}
                >
                  <div className="pt-node-title">
                    <Glyph kind={n.kind} track={n.params.track} />
                    <b title={title}>{title}</b>
                    <button
                      title={n.bypass ? 'Enable' : 'Bypass'}
                      aria-label={tr('Bypass') + ' ' + n.id}
                      aria-pressed={!!n.bypass}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() =>
                        save(
                          {
                            ...p,
                            nodes: p.nodes.map((v) => (v.id === n.id ? { ...v, bypass: !v.bypass } : v)),
                          },
                          'Toggle ' + m.name,
                        )
                      }
                    >
                      <Power />
                    </button>
                  </div>
                  {ports.length < 8 && (
                    <div className="pt-summary">
                      {n.kind === 'timerDisplay' ? (
                        <Timer engine={engine} project={project} session={n.params.mode === 1} />
                      ) : m.group === 'Monitors' ? (
                        <Scope node={n} />
                      ) : n.kind === 'trackIn' && project.tracks[n.params.track] ? (
                        <LanePreview track={project.tracks[n.params.track]} />
                      ) : n.kind === 'label' || n.kind === 'comment' ? (
                        <p>{n.text}</p>
                      ) : (
                        <>
                          {Object.entries(harmonicNode(n, p).params)
                            .slice(0, ports.length > 1 ? 1 : 2)
                            .map(([k, v]) => (
                              <span key={k}>
                                {tr(m.params[k].label)}
                                <b>{controlValue(m.params[k], v)}</b>
                              </span>
                            ))}
                          {!Object.keys(n.params).length && (
                            <small>
                              {n.pattern?.length ? n.pattern.length + ' ' + tr('notes') : tr(m.group)}
                            </small>
                          )}
                        </>
                      )}
                    </div>
                  )}
                  {ports.map((port, i) => (
                    <button
                      type="button"
                      key={port}
                      style={{ ...accent(color[inlet(n.kind, port)]), top: portY(n.kind, i) - 1 }}
                      className={
                        'pt-port in' +
                        (lead && accepts(n.kind, port, cableSignal(lead.kind, n.kind, port))
                          ? ' compatible'
                          : '')
                      }
                      title={n.id + ' · ' + portName(n.kind, port)}
                      aria-label={n.id + ' ' + tr('input') + ' ' + portName(n.kind, port)}
                      data-target={n.id}
                      data-inlet={port}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        if (e.detail === 0) finish(n.id, port)
                      }}
                    >
                      <i />
                      {label(n.kind, port)}
                    </button>
                  ))}
                  {out && (
                    <button
                      className={'pt-port out' + (connect === n.id ? ' compatible' : '')}
                      aria-label={n.id + ' ' + tr('output')}
                      title="Drag or click to connect"
                      style={{ top: OUT - 1 }}
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        from(n.id)
                        choose(-1)
                        setTip(at(e.clientX, e.clientY))
                      }}
                      onClick={(e) => {
                        if (e.detail === 0) from(n.id)
                      }}
                    >
                      {tr(out)}
                      <i />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <div className="pt-zoom">
            <button aria-label="Zoom out" onClick={() => zoom(view.z / 1.18)}>
              <Minus />
            </button>
            <span>{Math.round(view.z * 100)}%</span>
            <button aria-label="Zoom in" onClick={() => zoom(view.z * 1.18)}>
              <Plus />
            </button>
            <button aria-label="Fit patch" onClick={() => fit()}>
              <Focus />
            </button>
            <button className={map ? 'on' : ''} onClick={() => showMap(!map)}>
              Map
            </button>
          </div>
          {map && (
            <div className="pt-map">
              <svg
                viewBox={[mini.left, mini.top, mini.right - mini.left, mini.bottom - mini.top].join(' ')}
                onPointerDown={(e) => {
                  const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(
                    e.currentTarget.getScreenCTM()!.inverse(),
                  )
                  position({
                    z: view.z,
                    x: bounds().width / 2 - q.x * view.z,
                    y: bounds().height / 2 - q.y * view.z,
                  })
                }}
              >
                {p.nodes.map((n) => (
                  <rect
                    key={n.id}
                    x={n.x}
                    y={n.y}
                    width={W}
                    height={height(n.kind)}
                    rx={12}
                    fill={color[outlet(n.kind) ?? 'none']}
                    opacity={focus.includes(n.id) ? 1 : 0.55}
                  />
                ))}
                <rect
                  x={-view.x / view.z}
                  y={-view.y / view.z}
                  width={bounds().width / view.z}
                  height={bounds().height / view.z}
                  fill="var(--pt-tint)"
                  stroke="var(--blue)"
                  strokeWidth={4}
                />
              </svg>
              <div>
                {Array.from({ length: 9 }, (_, i) => (
                  <button
                    title="Shift-click to save view"
                    className={views[i + 1] ? 'mint' : ''}
                    key={i}
                    onClick={(e) => mark(i + 1, e.shiftKey)}
                  >
                    {i + 1}
                  </button>
                ))}
              </div>
            </div>
          )}
          {spawn && (
            <div
              className="pt-quick"
              style={{
                left: clamp(spawn.x - bounds().left, 0, Math.max(0, bounds().width - 220)),
                top: clamp(spawn.y - bounds().top, 0, Math.max(0, bounds().height - 280)),
              }}
              onWheel={(e) => e.stopPropagation()}
            >
              <input
                autoFocus
                aria-label="Quick spawn"
                placeholder="Add a module…"
                value={query}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    menu(undefined)
                    from(undefined)
                  }
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    const first = visible.find(
                      ({ kind: k }) =>
                        !lead || inputs(k).some((port) => accepts(k, port, cableSignal(lead.kind, k, port))),
                    )
                    if (first) add(first.kind, at(spawn.x, spawn.y))
                  }
                }}
              />
              {visible
                .filter(
                  ({ kind: k }) =>
                    !lead || inputs(k).some((port) => accepts(k, port, cableSignal(lead.kind, k, port))),
                )
                .map(({ kind: k, name }) => (
                  <button key={k} onClick={() => add(k, at(spawn.x, spawn.y))}>
                    {name}
                  </button>
                ))}
            </div>
          )}
          <div className="pt-legend">
            {connect ? (
              <button onClick={() => from(undefined)}>Choose an input · Esc cancels</button>
            ) : (
              Object.entries(color)
                .slice(0, 3)
                .map(([k, v]) => (
                  <span key={k} style={accent(v)}>
                    <i />
                    {tr(k)}
                  </span>
                ))
            )}
          </div>
        </div>
        {inspector && (
          <div className="pt-inspector" key={node?.id ?? (cable ? 'wire:' + wireId : 'patch:settings')}>
            <div className="pt-row pt-heading">
              <b>Inspector</b>
              <button aria-label="Close inspector" onClick={() => inspect(false)}>
                <X />
              </button>
            </div>
            {cable && selectedCable ? (
              <>
                <h3>Cable</h3>
                <p>
                  {cable.from} → {cable.to} / {portName(selectedCable.kind, cable.port)}
                </p>
                {channels.length > 0 && (
                  <label>
                    Source output
                    <select
                      aria-label="Source output"
                      value={cable.tap ?? ''}
                      onChange={(e) => {
                        const tap = e.target.value || undefined
                        save(
                          { ...p, cables: p.cables.map((c) => (c === cable ? { ...c, tap } : c)) },
                          'Route cable output',
                        )
                      }}
                    >
                      <option value="">Follow module</option>
                      {channels.map((tap) => (
                        <option key={tap} value={tap}>
                          {tapLabel(tap)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  Amount
                  <input
                    type="number"
                    aria-label="Cable amount"
                    key={wireId + '_' + cable.amount}
                    step="any"
                    defaultValue={cable.amount ?? 1}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                    }}
                    onBlur={(e) => {
                      if ((cable.amount ?? 1) !== +e.target.value)
                        save(
                          {
                            ...p,
                            cables: p.cables.map((c) =>
                              c === cable ? { ...c, amount: +e.target.value } : c,
                            ),
                          },
                          'Cable amount',
                        )
                    }}
                  />
                </label>
                <button onClick={remove}>
                  <Trash2 />
                  Disconnect
                </button>
                <p>Choose a compatible module to insert it along this connection.</p>
              </>
            ) : node ? (
              <div key={node.id} className="pt-settings">
                <div className="pt-row pt-name" style={accent(color[outlet(node.kind) ?? 'none'])}>
                  <Glyph kind={node.kind} track={node.params.track} />
                  <h3>{moduleTitle(specs[node.kind].name)}</h3>
                  <button title="Duplicate" onClick={() => paste(extract())}>
                    <Copy />
                  </button>
                  <button className="remove-module" title="Delete module" onClick={remove}>
                    <Trash2 />
                  </button>
                </div>
                <small>
                  {node.id} ·{' '}
                  {focus.length > 1 ? focus.length + ' ' + tr('selected') : tr(specs[node.kind].group)}
                </small>
                <p>{tr(specs[node.kind].description)}</p>
                <input
                  aria-label="Module name"
                  maxLength={64}
                  defaultValue={node.name ?? ''}
                  placeholder="Custom name"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                  onBlur={(e) => {
                    const name = e.target.value.trim() || undefined
                    if (name !== node.name) set({ name }, 'Rename module')
                  }}
                />
                <SoundPicker
                  key={node.kind}
                  node={node}
                  engine={engine}
                  bpm={project.bpm}
                  disabled={preview}
                  apply={(params, name) => set({ params }, 'Sound · ' + name)}
                />
                {node.kind === 'drumSynth' && <DrumPanel node={node} engine={engine} set={set} />}
                <LinkScale patch={p} node={node} set={set} />
                {Object.entries(specs[node.kind].params)
                  .filter(
                    ([k]) =>
                      !node.clips?.length ||
                      !['beats', 'sampleCanvas'].includes(node.kind) ||
                      k === 'level' ||
                      k === 'mix',
                  )
                  .filter(([k]) => {
                    if (
                      p.harmony &&
                      !node.localScale &&
                      followsHarmony(node.kind) &&
                      overridden(node.kind, k)
                    )
                      return false
                    if (node.kind === 'acoustic' && (k === 'alternate' || k === 'loop'))
                      return acousticInfo(node.params.instrument)[k]
                    if (node.kind === 'acoustic' && ['bow', 'friction', 'bowRate'].includes(k))
                      return (
                        supportsBow(node.params.instrument) &&
                        (k === 'bow' || (k === 'friction' ? node.params.bow > 0 : node.params.bow === 3))
                      )
                    if (node.kind === 'drumSynth' && (k === 'kit' || /^d[0-7][A-Z]/.test(k))) return false
                    if (
                      node.kind === 'basicEq' &&
                      (node.params.mode ? ['low', 'mid', 'high'].includes(k) : /^band[1-8]$/.test(k))
                    )
                      return false
                    if (node.kind === 'butterworth' && !node.params.mode && k === 'q') return false
                    if (
                      node.kind === 'convolutionRoom' &&
                      node.sample &&
                      ['length', 'width', 'height', 'position', 'decay', 'damp', 'early'].includes(k)
                    )
                      return false
                    if (
                      node.kind === 'multiTapDelay' &&
                      !node.params.mode &&
                      /^(time4|pan4|gain4|dry|feedback[1-4])$/.test(k)
                    )
                      return false
                    if (node.kind === 'karplusStrong') {
                      const s = node.params.source
                      if (
                        node.params.engine &&
                        !['engine', 'level', 'detune', 'release', 'ring', 'brightness'].includes(k)
                      )
                        return false
                      if (
                        (k === 'position' && s !== 6) ||
                        (k === 'exciterHz' && ![1, 2, 3].includes(s)) ||
                        (['exciterAttack', 'exciterDecay', 'velocityAttack'].includes(k) && s > 4)
                      )
                        return false
                    }
                    if (
                      ['pitchChorus', 'pitchShift'].includes(node.kind) &&
                      node.params.engine &&
                      k === 'latency'
                    )
                      return false
                    if (node.kind === 'analogTape' && node.params.circuit && k === 'hysteresis') return false
                    if (node.kind === 'pitchShift' && !node.params.engine && k === 'window') return false
                    if (
                      node.kind === 'distortion' &&
                      (node.params.mode ? k === 'type' : ['shape', 'center', 'fuzz', 'clip'].includes(k))
                    )
                      return false
                    if (
                      node.kind === 'compressor' &&
                      !node.params.mode &&
                      ['drive', 'autoGain', 'lookahead'].includes(k)
                    )
                      return false
                    if (
                      node.kind === 'delay' &&
                      !node.params.mode &&
                      ['direct', 'repeat', 'accept', 'cross', 'invert'].includes(k)
                    )
                      return false
                    if (node.kind === 'oscillator') {
                      const params = node.params
                      if (
                        !params.unison &&
                        params.wave <= 3 &&
                        ![
                          'wave',
                          'unison',
                          'level',
                          'detune',
                          'spread',
                          'cutoff',
                          'resonance',
                          'attack',
                          'decay',
                          'sustain',
                          'release',
                        ].includes(k)
                      )
                        return false
                      if ((k === 'syncRatio' && params.sync !== 1) || (k === 'syncHz' && params.sync !== 2))
                        return false
                      if (!params.filterEnv && /^(floor|filter[A-Z])/.test(k) && k !== 'filterEnv')
                        return false
                    }
                    // Keep dormant parameters in the patch when switching algorithms.
                    if (node.kind === 'fmSynth') {
                      if (node.params.algorithm < 2 && /^(index2|ratio2|ratio2Fine|phaseC|c[A-Z])/.test(k))
                        return false
                      if (node.params.algorithm === 0 && /^b[A-Z]/.test(k)) return false
                    }
                    if (node.kind === 'waveShaper' && node.params.shape !== 5 && /^[a-e]$/.test(k))
                      return false
                    if (
                      node.kind === 'controllingSong' &&
                      node.params.clock &&
                      node.songs?.[node.params.scene] &&
                      k === 'sourceBpm'
                    )
                      return false
                    if (node.kind === 'expression' && node.params.fn !== 7 && /^[a-e]$/.test(k)) return false
                    return true
                  })
                  .map(([k, v]) => (
                    <Control
                      key={k}
                      param={k}
                      p={v}
                      value={node.params[k]}
                      automation={lane(k)}
                      update={(x) => engine.setParam(node.id, k, x)}
                      commit={(x) => set({ params: { ...node.params, [k]: x } }, 'Adjust ' + v.label)}
                    />
                  ))}
                {node.kind === 'plugin' && <PluginPanel {...{ node, restart }} />}
                <EffectChainPanel {...{ node, save, notify, pick, preview }} patch={p} />
                <ModuleTools {...{ node, project, engine, playing, notify, set, save, restart }} patch={p} />
                <div className="pt-box">
                  <b>Connections</b>
                  {p.cables.map((c, i) =>
                    c.from === node.id || c.to === node.id ? (
                      <button
                        className="pt-connection"
                        key={i}
                        onClick={() => {
                          choose(i)
                          select([])
                        }}
                      >
                        {c.from}
                        {c.tap ? ' · ' + tapLabel(c.tap) : ''} → {c.to} /{' '}
                        {portName(nodes.get(c.to)!.kind, c.port)}
                      </button>
                    ) : null,
                  )}
                  {taps(node.kind).length > 0 && <small>Click a cable to assign its source output.</small>}
                  {outlet(node.kind) && (
                    <select
                      aria-label="Connect output"
                      value=""
                      onChange={(e) => {
                        const [to, port] = e.target.value.split(':')
                        try {
                          save(wire(p, { from: node.id, to, port }), 'Connect module')
                        } catch {
                          notify('Connection invalid or already present')
                        }
                      }}
                    >
                      <option value="">Connect output to…</option>
                      {p.nodes
                        .filter((b) => b.id !== node.id)
                        .flatMap((b) =>
                          inputs(b.kind)
                            .filter((k) => accepts(b.kind, k, cableSignal(node.kind, b.kind, k)))
                            .map((k) => (
                              <option key={b.id + k} value={b.id + ':' + k}>
                                {b.name != null ? nodeTitle(b) : b.id} · {portName(b.kind, k)}
                              </option>
                            )),
                        )}
                    </select>
                  )}
                </div>
                <div className="pt-row">
                  <button onClick={() => snapshot(true)}>
                    <Camera />
                    Preset
                  </button>
                  <button
                    onClick={() =>
                      set(
                        { ...makeNode(node.kind, node.id, node.x, node.y), automation: {}, bypass: false },
                        'Reset module',
                      )
                    }
                  >
                    Reset
                  </button>
                  <button
                    onClick={() =>
                      download(new Blob([JSON.stringify(extract(), null, 2)]), node.kind + '.json')
                    }
                  >
                    Save
                  </button>
                </div>
              </div>
            ) : (
              <>
                <h3>Patch transport</h3>
                <HarmonyTools patch={p} save={save} />
                <p>Click the background to edit timing. Arrangement audio repeats every eight bars.</p>
                {(
                  [
                    ['bars', 'Bars', 1, 64, 8],
                    ['beats', 'Beats per bar', 1, 12, 4],
                    ['tuning', 'Concert A · Hz', 400, 480, 440],
                    ['transpose', 'Transpose · st', -48, 48, 0],
                    ['swing', 'Swing', 0, 0.9, 0],
                  ] as const
                ).map(([key, title, min, max, initial]) => (
                  <Control
                    key={key}
                    param={key}
                    p={{ label: title, min, max, step: key === 'swing' ? 0.01 : 1, initial }}
                    value={p[key] ?? initial}
                    update={() => {}}
                    commit={(x) => save({ ...p, [key]: x }, 'Change ' + title)}
                  />
                ))}
                <label>
                  Beat unit
                  <select
                    value={p.beatUnit ?? 4}
                    onChange={(e) => save({ ...p, beatUnit: +e.target.value }, 'Change meter')}
                  >
                    {[2, 4, 8, 16].map((n) => (
                      <option key={n} value={n}>
                        1/{n}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Swing interval
                  <select
                    value={p.swingInterval ?? 1}
                    onChange={(e) => save({ ...p, swingInterval: +e.target.value }, 'Change swing')}
                  >
                    {[1, 2, 4].map((n) => (
                      <option key={n} value={n}>
                        1/{16 / n}
                      </option>
                    ))}
                  </select>
                </label>
                <small>
                  {stepsFor(p)} sixteenths ·{' '}
                  {(songClock(p)?.duration ?? (stepsFor(p) * 15) / project.bpm).toFixed(2)} seconds
                </small>
                <p>
                  Shift-drag on the top ruler to loop a section. Double-click to clear it. Export renders the
                  entire patch.
                </p>
                <div className="pt-box">
                  <b>Canvas controls</b>
                  <p>
                    Drag the background to pan. Scroll to zoom. Press 0 to fit, / to search. Shift-click to
                    group, Ctrl+D to duplicate, Delete to remove.
                  </p>
                  <p>Drag from a right jack to a left input. Double-click a wire to remove it.</p>
                </div>
                <label className="pt-btn">
                  Load prefab
                  <input
                    type="file"
                    hidden
                    accept=".json"
                    onChange={async (e) => {
                      const f = e.target.files?.[0]
                      if (f)
                        try {
                          paste(patchSchema.parse(JSON.parse(await f.text())))
                        } catch {
                          notify('Invalid prefab')
                        }
                    }}
                  />
                </label>
              </>
            )}
            {preview && (
              <p className="mint">
                <Check />
                Auditioning a draft
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
