import { Updates, useUpdates } from './Updates.tsx'
import { RefreshCw } from 'lucide-react'
import { rememberChoice } from './taste.ts'
import { referenceProposal } from './reference-review.ts'
import { checkRepair, directMusic } from './ear.ts'
import { intake } from './reference-early.ts'
import OfflineDSP from './offline-worker.ts?worker&inline'
import { registerOfflineDSP } from './async-dsp.ts'
import { musicReview } from './music-critic.ts'
import { conductor } from './conductor.ts'
import { ProductionStudio } from './ProductionStudio'
import { OutputStatus } from './OutputStatus'
import { mixLab, labReport, diagnoseProject } from './mix-lab'
import { MixCheck, ListeningTest, SoundLibrary, PatchView } from './panels.ts'
import { renderCheck, wav64, type ListenOptions } from './mix-feedback.ts'

import { AudioLines } from 'lucide-react'
import {
  languageReady,
  prepareLanguage,
  getLanguage,
  setLanguage,
  languages,
  moduleTitle,
  translate as tr,
  type Language,
} from './i18n'
import { Languages } from 'lucide-react'
import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { sampleCommand } from './media-kit.ts'
import { songClock } from './songClock.ts'
import { SongTempo } from './SongTempo.tsx'
import {
  ChevronDown,
  CloudCheck,
  Library,
  OctagonX,
  Search,
  PanelRightOpen,
  Metronome,
  Cable,
  Piano,
  SlidersHorizontal,
  Workflow,
  Redo2,
  Undo2,
  Copy,
  Download,
  FileJson,
  FilePlus2,
  Headphones,
  AudioWaveform,
  Keyboard,
  Link,
  LoaderCircle,
  Music2,
  Pause,
  Pencil,
  Play,
  Repeat2,
  Share2,
  SkipBack,
  Sparkles,
  Square,
  Terminal,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { ProjectSlots } from './Presets.tsx'
import { panicMidi, performanceIO, stopInput } from './patchAudio.ts'
import { reconcileControllers } from './controllers.ts'
import { MidiHub } from './MidiHub.tsx'

import { ClickTrack } from './ClickTrack.tsx'
import { TapTempo, type TapTempoHandle } from './TapTempo.tsx'
import { CommandPalette, type PaletteCommand } from './CommandPalette.tsx'
import { appearances, AppearancePicker, RackDivider, useAppearance } from './Workspace.tsx'
import { stepsFor, specs } from './patch.ts'
import { Arrangement, type Patch } from './Arrangement.tsx'
import { Agent } from './Agent.tsx'
import { openPortable, portableCopy, readSnapshot } from './portable.ts'
import { Rack, type Page } from './Rack.tsx'
import { NumberField, Slider, Modal } from './Controls.tsx'
import { gameLayers, exportGame, defaultMatrix, type GameOptions } from './game-score.ts'
import { Engine, exportWav, renderMaster, encodeWav } from './audio.ts'
import { demoProject } from './demo.ts'
import { validateProject, applyEdits } from './core.ts'
import { sharedRoles, shareKey, tasteChanged } from './preference.ts'
import { changes, selectedEdits, noteView } from './cherry.ts'
import { mono, msg, download, findTrack, request, makeLink, readLink, type Send } from './util.ts'
import type { TrackId, Project, Action, Session, Edit } from './types.ts'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './theme.css'
import './styles.css'
import './panels.css'
import './languages.css'

const portable = !!(window as Window & { __WIRELUDE_PORTABLE__?: boolean }).__WIRELUDE_PORTABLE__
import { syncScripts } from './scriptHost.ts'
const engine = new Engine()
type Dialog =
  | 'updates'
  | 'production'
  | 'sounds'
  | 'mix'
  | 'listen'
  | 'slots'
  | 'connect'
  | 'rename'
  | 'share'
  | 'new'
  | 'demo'
  | 'keyboard'
  | 'fork'
  | null
type ClockSignal = { bpm: number; beat: number; at: number; running: boolean; source: string }
type Playback = { command: 'preview' | 'original' | 'stop' | 'play'; step?: number }
const initial: Session = {
  revision: -1,
  project: demoProject(),
  draft: null,
  canUndo: false,
  canRedo: false,
  activity: [],
}
function App() {
  const [s, setS] = useState(initial)
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    if (portable || !connected) return
    let sharing = false
    let task = Promise.resolve()
    const publish = () => {
      if (!sharing && localStorage.getItem(shareKey) !== 'yes') return
      const roles = sharedRoles()
      sharing = Object.keys(roles).length > 0
      task = task
        .then(async () => {
          await request('preferences', { roles })
        })
        .catch(() => {})
    }
    const changed = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith('wirelude.listening.')) publish()
    }
    window.addEventListener(tasteChanged, publish)
    window.addEventListener('storage', changed)
    const timer = setInterval(publish, 20000)
    publish()
    return () => {
      clearInterval(timer)
      window.removeEventListener(tasteChanged, publish)
      window.removeEventListener('storage', changed)
    }
  }, [connected])
  const [preview, setPreview] = useState(false)
  const [sessionBusy, setBusy] = useState(false)
  const [live, setLive] = useState<{ revision: number; project: Project } | null>(null)
  const [selected, select] = useState<TrackId>('bass')
  const [page, setPage] = useState<Page>('Devices')
  const [bar, setBar] = useState(0)
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [region, setRegion] = useState<[number, number]>()
  const [recordingInput, showInput] = useState(false)
  useEffect(() => {
    const change = () => showInput(!!performanceIO.input?.active)
    window.addEventListener('inputchange', change)
    window.addEventListener('pagehide', stopInput)
    return () => {
      window.removeEventListener('inputchange', change)
      window.removeEventListener('pagehide', stopInput)
    }
  }, [])
  const [loop, setLoop] = useState(true)
  const [master, setMaster] = useState(0.8)
  const [toast, setToast] = useState('')
  const timer = useRef<number | undefined>(undefined)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [menu, setMenu] = useState<'project' | 'export' | null>(null)
  const [external, setExternal] = useState(false)
  const [extBpm, setExtBpm] = useState<number>()
  const sync = useRef<(t: ClockSignal) => void>(() => {})
  const [modular, setModular] = useState(location.hash === '#modular')

  const [showAgent, setShowAgent] = useState(false)
  const [collapsed, collapse] = useState(false)
  const [language, updateLanguage] = useState(getLanguage)
  const languageRequest = useRef(0)
  async function chooseLanguage(code: Language) {
    const request = ++languageRequest.current
    const ready = prepareLanguage(code)
    if (ready && (!(await ready) || request !== languageRequest.current)) return
    setLanguage(code)
    updateLanguage(code)
  }
  const [appearance, setAppearance] = useAppearance()
  const [palette, showPalette] = useState(false)
  const insert = useRef<((kind: string, values?: Record<string, number>) => void) | undefined>(undefined)
  const queuedSound = useRef<{ kind: string; values: Record<string, number> } | undefined>(undefined)
  useEffect(() => {
    if (modular && queuedSound.current && insert.current) {
      const { kind, values } = queuedSound.current
      queuedSound.current = undefined
      insert.current(kind, values)
    }
  }, [modular])
  const metronome = useRef<HTMLButtonElement>(null)
  const tap = useRef<TapTempoHandle>(null)
  const [tapBpm, setTapBpm] = useState<number>()
  function toggleAgent() {
    if (modular || window.matchMedia('(max-width:1070px)').matches) setShowAgent(!showAgent)
    else {
      collapse(!collapsed)
      setShowAgent(false)
    }
  }
  function openPatch() {
    setModular(true)
    setShowAgent(false)
  }

  const [shared, setShared] = useState<Project | null>(null)
  const [title, setTitle] = useState('')
  const [link, setLink] = useState('')
  const [rendering, setRendering] = useState(false)
  const [audition, setAudition] = useState(false)
  const [status, setStatus] = useState('')
  const [sharingFile, setSharingFile] = useState(false)
  const wrapper = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const clock = useRef<HTMLDivElement>(null)
  const playToken = useRef(0)
  const lastMaster = useRef(0.8)
  const unlocked = useRef(false)
  const local = useRef<ReturnType<typeof openPortable> | null>(null)
  const updatePaused =
    playing || recordingInput || sessionBusy || audition || !!live || !connected || sharingFile || rendering
  const updates = useUpdates(portable, updatePaused)
  function checkUpdates() {
    projectMenu('updates')
    if (!updates.available) void updates.run()
  }
  const notify = useCallback((message: string) => {
    clearTimeout(timer.current)
    setToast(message)
    timer.current = window.setTimeout(() => setToast(''), 4200)
  }, [])
  const sessionRef = useRef<Session>(initial)
  const inFlight = useRef(false)
  const [omitted, setOmitted] = useState<string[]>([])
  useEffect(() => {
    if (portable || !connected || s.revision < 0) return
    let pending = false
    function publish() {
      if (pending) return
      const m = engine.getOutputStatus()
      pending = true
      void request('monitor', {
        revision: s.revision,
        peak: m.truePeak,
        gaps: m.gaps,
        underruns: m.underruns,
        economy: engine.performanceLog().economy,
        incidentCount: engine.performanceLog().incidents.length,
        racks: engine
          .performanceLog()
          .racks.slice(0, 128)
          .map((r) => ({ ...r, stage: r.stage.slice(0, 512) })),
        incidents: engine.performanceLog().incidents.slice(-8),
        frameDiscontinuities: m.frameDiscontinuities,
        spikes: m.spikes,
        render: engine.getRenderStatus(),
        latencyMs: m.latency,
        clockResyncs: m.clockResyncs,
        reductionDb: m.reductionDb,
        step: engine.getStep(),
        playing,
        warning: m.warning,
        rate: m.rate,
        level: master,
      })
        .catch(() => {})
        .finally(() => {
          pending = false
        })
    }
    publish()
    if (playing) {
      const timer = window.setInterval(publish, 500)
      return () => clearInterval(timer)
    }
  }, [playing, connected, s.revision, master])
  const [perNote, setPerNote] = useState(false)
  const detailed = perNote || omitted.some((k) => k.startsWith('event:'))
  const diff = useMemo(() => {
    const rows = s.draft ? changes(s.project, s.draft.project) : []
    return detailed ? noteView(s.project, rows) : rows
  }, [s, detailed])
  const picked = useMemo(() => diff.filter((c) => !omitted.includes(c.id)), [diff, omitted])
  const draftProject = useMemo(() => {
    if (!omitted.length) return s.draft?.project
    if (!picked.length) return s.project
    try {
      return applyEdits(s.project, selectedEdits(s.project, picked))
    } catch {
      return null
    }
  }, [s, omitted, picked])
  const original =
    preview && draftProject ? draftProject : live && live.revision === s.revision ? live.project : s.project
  const project = useMemo(
    () => (external && extBpm ? { ...original, bpm: extBpm } : original),
    [external, extBpm, original],
  )
  const firstSession = useRef(true)
  useEffect(() => {
    if (!connected || s.revision < 0 || !firstSession.current) return
    firstSession.current = false
    if (!location.hash && !dialog && !modular && (s.project.production?.timeline?.bars ?? 0) > 8)
      setDialog('production')
  }, [connected, s.revision, s.project, dialog, modular])
  useEffect(() => {
    engine.prewarm(project)
  }, [project])
  useEffect(() => {
    syncScripts(project.patch)
    reconcileControllers(
      project.patch,
      playing
        ? (id, note) => {
            engine.trigger(id, note)
          }
        : undefined,
    )
  }, [project.patch, playing])
  useEffect(() => {
    if (recordingInput && !project.patch?.nodes.some((n) => n.kind === 'input' && !n.bypass)) stopInput()
  }, [recordingInput, project.patch])
  const span = project.production?.timeline
    ? conductor(project.production.timeline, project.bpm).span
    : stepsFor(project.patch)
  const songTime = useMemo(
    () => (project.production?.timeline ? undefined : songClock(project.patch)),
    [project.patch, project.production],
  )
  useEffect(() => {
    if (external && songTime) {
      setExternal(false)
      setExtBpm(undefined)
      notify('Stem leader now controls tempo. External sync is off.')
    }
  }, [external, songTime, notify])
  const tapDisabled = preview || external || sessionBusy || !!live || !!songTime
  const unit = project.production?.timeline ? 4 : (project.patch?.beatUnit ?? 4)
  const stride = 16 / unit
  const barSize = project.production?.timeline ? 16 : (project.patch?.beats ?? 4) * stride
  useEffect(() => {
    setRegion(undefined)
  }, [barSize, span, unit])
  const hasRuler = barSize === 16 && stride === 4 && span === 128 && !external
  // Free-running song stems own their own tempo map and seek together.
  const seekRegion = !!project.patch?.nodes.some(
    (n) => !n.bypass && (n.kind === 'controllingSong' || n.kind === 'followingSong'),
  )
  function selectRegion(r?: [number, number]) {
    setRegion(r)
    if (!r) return
    setLoop(true)
    if (!modular && (bar < r[0] || bar >= r[1])) setBar(r[0])
  }
  useEffect(() => {
    const partial =
      loop &&
      region &&
      !external &&
      region[1] * barSize <= span &&
      (region[0] !== 0 || region[1] * barSize !== span)
    const bounds: [number, number] | undefined = partial
      ? [region[0] * barSize, region[1] * barSize]
      : undefined
    engine.setArrangementLoop(seekRegion ? undefined : bounds, project.patch)
    engine.setClickEnd(!loop ? span : seekRegion ? bounds?.[1] : undefined)
  }, [loop, span, region, external, barSize, project.patch, seekRegion])
  const track = findTrack(project, selected)
  const dragRevision = useRef<number | null>(null)

  const receive = useCallback(
    (session: Session) => {
      if (session.revision <= sessionRef.current.revision) return
      const before = sessionRef.current
      sessionRef.current = session
      setLive(null)
      setS(session)
      setPreview(false)
      setOmitted(
        portable && before.revision < 0 && session.revision === 1 ? (readSnapshot()?.omitted ?? []) : [],
      )
      if (before.revision < 0 && portable && session.project.patch) setModular(true)
      if (session.draft) {
        collapse(false)
        setShowAgent(true)
      }
      if (
        before.revision >= 0 &&
        !session.draft &&
        session.activity[0] &&
        session.activity[0].author !== 'Studio'
      ) {
        notify(session.activity[0].author + ' · ' + session.activity[0].label)
      }
    },
    [notify],
  )

  const send: Send = useCallback(
    async (action, revision = sessionRef.current.revision) => {
      if (inFlight.current) {
        notify('Finishing the last edit…')
        setLive(null)
        return null
      }
      if (revision < 0) return null
      inFlight.current = true
      setBusy(true)
      try {
        const body = { ...action, revision } as Action
        const base = sessionRef.current
        const next = local.current ? local.current.dispatch(body) : await request<Session>('action', body)
        if (
          base.draft &&
          (body.type === 'accept' ||
            body.type === 'reject' ||
            (body.type === 'apply' && body.label?.startsWith('Kept ')))
        )
          rememberChoice(base.project, base.draft.project, body.type === 'reject' ? undefined : next.project)
        else if (!base.draft && body.type === 'apply' && base.project.name === next.project.name)
          rememberChoice(base.project, next.project, next.project)
        receive(next)
        return next
      } catch (e) {
        setLive(null)
        notify(msg(e))
        if (!portable)
          request<Session>('session')
            .then(receive)
            .catch(() => {})
        return null
      } finally {
        inFlight.current = false
        setBusy(false)
      }
    },
    [receive, notify],
  )

  function apply(edit: Edit) {
    void send({ type: 'apply', edits: [edit] }, s.revision)
  }
  const patch: Patch = (id, values, commit = true) => {
    const e: Edit = { op: 'track', track: id, set: values }
    if (!commit) {
      dragRevision.current ??= s.revision
      try {
        setLive({ revision: dragRevision.current, project: applyEdits(s.project, [e], { allowLocks: true }) })
      } catch {}
    } else {
      const v = dragRevision.current ?? s.revision
      dragRevision.current = null
      const current = findTrack(s.project, id)
      if (
        v === s.revision &&
        Object.entries(values).every(([k, value]) => current[k as keyof typeof current] === value)
      ) {
        setLive(null)
        return
      }
      void send({ type: 'apply', edits: [e] }, v)
    }
  }
  const paint = useCallback(
    (position: number) => {
      wrapper.current?.style.setProperty('--head', ((position % 128) / 128) * 100 + '%')
      const roll = wrapper.current?.querySelector<HTMLElement>('.piano')
      if (roll) {
        const offset = (position % 128) - Number(roll.dataset.bar) * 16
        roll.style.setProperty('--cursor', offset >= 0 && offset < 16 ? (offset / 16) * 100 + '%' : '-10%')
      }
      if (clock.current) {
        const text =
          mono(1 + Math.floor(position / barSize)) +
          '.' +
          mono(1 + Math.floor((position % barSize) / stride)) +
          '.' +
          mono(1 + (Math.floor(position) % stride))
        if (clock.current.textContent !== text) clock.current.textContent = text
      }
    },
    [barSize, stride],
  )
  function halt(reset = true) {
    const pos = playing ? engine.getStep() : step
    playToken.current++
    if (performanceIO.input) stopInput()
    engine.stop()
    setPlaying(false)
    setStep(reset ? 0 : pos)
    paint(reset ? 0 : pos)
  }
  async function play(p: Project, from: number) {
    const key = ++playToken.current
    setStep(from)
    paint(from)
    setPlaying(true)
    try {
      await engine.play(p, from)
      unlocked.current = true
    } catch (e) {
      if (key === playToken.current) {
        setPlaying(false)
        notify('Audio unavailable. ' + msg(e))
      }
    }
  }
  function panic() {
    unlocked.current = false
    halt()
    setAudition(false)
    setExternal(false)
    setExtBpm(undefined)
    panicMidi()
    notify('Playback stopped · MIDI notes released')
  }
  function toggle() {
    if (playing) halt(false)
    else
      void play(
        project,
        region && loop && !external && (step < region[0] * barSize || step >= region[1] * barSize)
          ? region[0] * barSize
          : step,
      )
  }
  function seek(pos: number) {
    setStep(pos)
    paint(pos)
    setBar(Math.floor(pos / 16) % 8)
    if (playing) void play(project, pos)
  }
  function compare(draft: boolean, from?: number) {
    const latest = sessionRef.current
    const start = from ?? (picked.find((c) => c.bar !== undefined)?.bar ?? bar) * 16
    const candidate = latest.revision === s.revision ? draftProject : latest.draft?.project
    setPreview(draft)
    void play(draft && candidate ? candidate : latest.project, start)
  }
  sync.current = ({ bpm, beat, at, running }) => {
    if (!external || songTime || !unlocked.current) return
    if (!running) {
      if (playing) halt()
      return
    }
    const target = ((((beat + ((Date.now() - at) * bpm) / 60000) * 4) % span) + span) % span
    const gap = Math.abs(engine.getStep() - target)
    const tempo = Math.round(bpm)
    setExtBpm(tempo)
    if (!playing || tempo !== project.bpm || Math.min(gap, span - gap) > 0.65)
      void play({ ...project, bpm: tempo }, target)
  }
  const inbound = useRef<(_: Playback) => void>(() => {})
  inbound.current = ({ command, step: from }) => {
    if (command === 'stop') {
      halt()
      return
    }
    if (!unlocked.current) {
      notify('Press Play once to enable playback from agents.')
      return
    }
    if (command === 'preview' || command === 'original') compare(command === 'preview', from ?? 0)
    else void play(project, from ?? 0)
  }

  useEffect(() => {
    if (portable) {
      local.current = openPortable(receive)
      setConnected(true)
      return () => {
        local.current?.close()
      }
    }
    const events = new EventSource('/api/events')
    events.onmessage = (e) => {
      receive(JSON.parse(e.data))
      setConnected(true)
    }
    events.onerror = () => setConnected(false)
    events.addEventListener('sync', (e) => sync.current(JSON.parse(e.data)))
    events.addEventListener('level', (e) => setMaster(JSON.parse(e.data).level))
    events.addEventListener('game', (e) =>
      window.dispatchEvent(new CustomEvent('wirelude:game', { detail: JSON.parse(e.data) })),
    )
    events.addEventListener('performance', (e) => {
      const cmd = JSON.parse(e.data)
      if (sessionRef.current.revision === cmd.revision)
        void engine.performanceAction(cmd.action, cmd.lane).catch(() => {})
    })
    events.addEventListener('playback', (e) => inbound.current(JSON.parse(e.data)))
    events.addEventListener('samplePlayer', (e) => sampleCommand(JSON.parse(e.data)))
    return () => events.close()
  }, [receive, notify])
  useEffect(() => {
    engine.update(project)
    document.title = project.name + ' · WIRELUDE'
  }, [project])
  useEffect(() => {
    engine.setMaster(master)
    if (master > 0.01) lastMaster.current = master
  }, [master])
  useEffect(() => {
    const meters = Array.from(document.querySelectorAll<HTMLElement>('.meter i'))
    let frame: number,
      prev = -1
    function draw() {
      const pos = engine.getStep()
      if (
        seekRegion &&
        region &&
        loop &&
        !external &&
        region[1] * barSize <= span &&
        (pos >= region[1] * barSize || pos < region[0] * barSize)
      ) {
        void play(project, region[0] * barSize)
        prev = -1
        frame = requestAnimationFrame(draw)
        return
      }
      if (!loop && prev > span * 0.7 && pos < span * 0.3) {
        halt()
        return
      }
      prev = pos
      paint(pos)
      const values = engine.getLevels()
      meters.forEach((el, i) => (el.style.height = 3 + values[i] * 21 + 'px'))
      frame = requestAnimationFrame(draw)
    }
    if (playing) draw()
    else {
      paint(step)
      meters.forEach((el) => (el.style.height = '3px'))
    }
    return () => cancelAnimationFrame(frame)
  }, [playing, step, loop, paint, span, region, barSize, external, project, bar, page, modular])
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.popup-parent')) setMenu(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [])
  function undo() {
    void send({ type: 'undo' }, s.revision)
  }
  function redo() {
    void send({ type: 'redo' }, s.revision)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'F8' && !e.repeat && !e.isComposing) {
        e.preventDefault()
        panic()
        return
      }
      if (
        palette ||
        dialog ||
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector('dialog[open], [role="dialog"]:not(dialog)')
      )
        return
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setMenu(null)
        if (!e.repeat) showPalette(true)
        return
      }
      if (
        (e.target as HTMLElement).isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement).tagName)
      )
        return
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault()
        if (!e.repeat) toggleAgent()
      }
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === 't' &&
        !e.repeat &&
        !tapDisabled &&
        !document.querySelector('[data-midi-keys]')
      ) {
        e.preventDefault()
        tap.current?.tap()
      }
      if (e.code === 'Space') {
        e.preventDefault()
        if (!e.repeat) toggle()
      }
      if (e.key === 'Escape') {
        tap.current?.cancel()
        setMenu(null)
        setShowAgent(false)
      }
      if (e.key === '?' && !e.metaKey && !e.ctrlKey) setDialog('keyboard')
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) {
          if (s.canRedo) redo()
        } else if (s.canUndo) undo()
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveJson()
      }
      if (e.key === 'Home') {
        e.preventDefault()
        seek(0)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const baseName = project.name.replace(/[^\p{L}\p{N} _-]/gu, '_').trim() || 'Wirelude'
  function saveJson() {
    download(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }), baseName + '.json')
    setMenu(null)
  }
  async function saveWav() {
    setRendering(true)
    setMenu(null)
    try {
      const blob = await exportWav(project, master)
      download(blob, baseName + '.wav')
      notify('Exported 48 kHz stereo WAV')
    } catch (e) {
      notify(msg(e))
    } finally {
      setRendering(false)
    }
  }
  async function shareFile() {
    if (sharingFile) return
    setSharingFile(true)
    const progress = (n: number) => setStatus(tr('Preparing portable project…') + ' ' + n + '%')
    progress(0)
    try {
      download(
        await portableCopy(s, omitted, portable, progress),
        baseName + (s.draft ? ' — Review' : '') + '.html',
      )
      setStatus('Saved an offline copy. Send the HTML file to your collaborator.')
    } catch (e) {
      setStatus(msg(e))
    } finally {
      setSharingFile(false)
    }
  }
  function closeDialog() {
    setDialog(null)
    setStatus('')
    if (audition) {
      engine.stop()
      setAudition(false)
      setStep(0)
    }
    if (
      (dialog === 'production' || dialog === 'sounds' || dialog === 'mix' || dialog === 'listen') &&
      (location.hash === '#' + dialog || (dialog === 'production' && location.hash === '#reference'))
    )
      history.replaceState(null, '', location.pathname + location.search)
    if (dialog === 'fork' && location.hash.startsWith('#patch='))
      history.replaceState(null, '', location.pathname)
  }
  async function load(p: Project) {
    const result = await send({ type: 'load', project: p }, s.revision)
    if (result) {
      halt()
      setRegion(undefined)
      setModular(!!p.patch)
      setBar(0)
      select('bass')
      setPage('Devices')
      closeDialog()
    }
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('Copied to clipboard.')
    } catch {
      setStatus('Select the text, then use Ctrl+C to copy.')
    }
  }
  useEffect(() => {
    async function openLink() {
      if (location.hash === '#mix' || location.hash === '#listen') {
        engine.stop()
        setPlaying(false)
        setDialog(location.hash === '#mix' ? 'mix' : 'listen')
        return
      }
      if (location.hash === '#production' || location.hash === '#reference') {
        setDialog('production')
        return
      }
      if (location.hash === '#sounds') {
        setDialog('sounds')
        return
      }
      if (location.hash === '#modular') {
        setModular(true)
        return
      }
      if (!location.hash.startsWith('#patch=')) return
      try {
        const p = validateProject(await readLink(location.hash))
        setShared(p)
        setDialog('fork')
      } catch {
        notify('This link does not contain a valid project.')
      }
    }
    void openLink()
    window.addEventListener('hashchange', openLink)
    return () => window.removeEventListener('hashchange', openLink)
  }, [])
  const auditionCopy = async () => {
    if (!shared) return
    if (audition) {
      engine.stop()
      setAudition(false)
      return
    }
    halt()
    try {
      await engine.play(shared, 0)
      setAudition(true)
    } catch (e) {
      notify(msg(e))
    }
  }
  function choosePage(p: Page) {
    setPage(p)
  }
  const projectMenu = (d: Dialog) => {
    if (d === 'listen' || d === 'mix') halt(false)
    setMenu(null)
    setDialog(d)
    setTitle(d === 'rename' ? s.project.name : 'Untitled')
  }
  async function share() {
    setMenu(null)
    setLink('')
    setDialog('share')
    try {
      setLink(await makeLink(project))
    } catch (e) {
      setStatus(msg(e))
    }
  }
  function studioCommands(): PaletteCommand[] {
    const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
    const panels = [
      ['Devices', Workflow, '设备 机架 合成器'],
      ['Notes', Piano, '钢琴卷帘 音符 编辑'],
      ['Mixer', SlidersHorizontal, '调音台 混音 音量'],
    ] as const
    const commands: PaletteCommand[] = [
      {
        id: 'switch',
        label: modular ? 'Arrangement' : 'Patch',
        group: 'Workspace',
        keywords: modular ? '编曲 时间线' : '模块 合成器 接线 添加模块 modular',
        icon: Cable,
        run: () => (modular ? setModular(false) : openPatch()),
      },
      ...panels.map(([label, icon, keywords]) => ({
        id: label,
        label,
        icon,
        keywords,
        group: 'Workspace',
        run: () => {
          setModular(false)
          setPage(label)
          setShowAgent(false)
        },
      })),
      {
        id: 'agent',
        label: 'Toggle agent',
        group: 'Workspace',
        keywords: '助手 侧栏 智能体',
        shortcut: mod + ' /',
        icon: Sparkles,
        run: toggleAgent,
      },
      {
        id: 'play',
        label: playing ? 'Pause' : 'Play',
        group: 'Transport',
        keywords: '播放 暂停',
        icon: playing ? Pause : Play,
        shortcut: 'Space',
        run: toggle,
      },
      {
        id: 'panic',
        label: 'Panic',
        shortcut: 'F8',
        icon: OctagonX,
        group: 'Transport',
        keywords: '紧急停止 全部静音 all notes off',
        run: panic,
      },
      {
        id: 'production',
        label: 'Production',
        group: 'Workspace',
        icon: AudioWaveform,
        keywords: 'studio timeline song 自动混音 版本 时间线 多轨 诊断',
        run: () => projectMenu('production'),
      },
      {
        id: 'mix',
        label: 'Mix check',
        group: 'Workspace',
        icon: AudioWaveform,
        keywords: '混音 检查 破音 失真 削波 响度 频谱 mix feedback agent clipping LUFS loudness masking',
        run: () => projectMenu('mix'),
      },
      {
        id: 'listen',
        label: 'ABX listening test',
        group: 'Workspace',
        icon: Headphones,
        keywords: '盲听 试听 blind test ABX',
        run: () => projectMenu('listen'),
      },
      {
        id: 'sounds',
        label: 'Sound library',
        group: 'Workspace',
        icon: AudioLines,
        keywords: '音色 预设 試聽 試音 preset synth instrument effect',
        run: () => projectMenu('sounds'),
      },
      {
        id: 'slots',
        label: 'Project slots',
        icon: Library,
        group: 'Project',
        keywords: '项目 存档 工程',
        run: () => projectMenu('slots'),
      },
      { id: 'stop', label: 'Stop', group: 'Transport', keywords: '停止', icon: Square, run: () => halt() },
      {
        id: 'back',
        label: 'Back to start',
        group: 'Transport',
        keywords: '回到开头',
        icon: SkipBack,
        shortcut: 'Home',
        run: () => seek(0),
      },
      {
        id: 'click',
        label: 'Toggle metronome',
        group: 'Transport',
        keywords: '节拍器 节拍 打拍子 click',
        icon: Metronome,
        run: () => metronome.current?.click(),
      },
      {
        id: 'tap',
        label: 'Tap tempo',
        group: 'Transport',
        keywords: '速度 定速 敲击 bpm',
        icon: Music2,
        shortcut: 'T',
        disabled: tapDisabled,
        run: () => tap.current?.tap(),
      },
      {
        id: 'loop',
        label: loop ? 'Disable loop' : 'Enable loop',
        group: 'Transport',
        keywords: '循环',
        icon: Repeat2,
        run: () => setLoop(!loop),
      },
      {
        id: 'clear-loop',
        label: 'Clear loop range',
        group: 'Transport',
        keywords: '清除循环区间',
        icon: Repeat2,
        disabled: !region,
        run: () => setRegion(undefined),
      },
      {
        id: 'undo',
        label: 'Undo',
        group: 'Edit',
        keywords: '撤销',
        icon: Undo2,
        shortcut: mod + ' Z',
        disabled: !s.canUndo,
        run: undo,
      },
      {
        id: 'redo',
        label: 'Redo',
        group: 'Edit',
        keywords: '重做',
        icon: Redo2,
        shortcut: mod + ' ⇧ Z',
        disabled: !s.canRedo,
        run: redo,
      },
      ...appearances.map(({ value, label, icon, keywords }) => ({
        id: value,
        label: label + ' appearance',
        keywords,
        icon,
        group: 'Appearance',
        run: () => setAppearance(value),
      })),
      {
        id: 'new',
        label: 'New project',
        group: 'Project',
        keywords: '新建工程',
        icon: FilePlus2,
        run: () => projectMenu('new'),
      },
      {
        id: 'rename',
        label: 'Rename project',
        group: 'Project',
        keywords: '重命名',
        icon: Pencil,
        run: () => projectMenu('rename'),
      },
      {
        id: 'import',
        label: 'Open JSON file',
        group: 'Project',
        keywords: '导入 打开工程',
        icon: Upload,
        run: () => file.current?.click(),
      },
      {
        id: 'save',
        label: 'Save JSON copy',
        group: 'Project',
        keywords: '保存工程',
        icon: FileJson,
        shortcut: mod + ' S',
        run: saveJson,
      },
      {
        id: 'export',
        label: 'Export stereo WAV',
        group: 'Project',
        keywords: '导出音频',
        icon: Download,
        disabled: rendering,
        run: saveWav,
      },
      {
        id: 'share',
        label: 'Share project',
        group: 'Project',
        keywords: '分享 离线',
        icon: Share2,
        run: share,
      },
      {
        id: 'setup',
        label: 'Agent setup',
        group: 'Help',
        keywords: '设置 连接 codex claude',
        icon: Terminal,
        run: () => projectMenu('connect'),
      },
      {
        id: 'updates',
        label: 'Check for updates',
        group: 'Help',
        keywords: '更新 版本 upgrade version',
        icon: RefreshCw,
        run: checkUpdates,
      },
      {
        id: 'help',
        label: 'Keyboard shortcuts',
        group: 'Help',
        keywords: '键盘 快捷键',
        shortcut: '?',
        icon: Keyboard,
        run: () => projectMenu('keyboard'),
      },
      ...Object.entries(languages).map(([code, name]) => ({
        id: 'language-' + code,
        label: name,
        group: 'Language',
        keywords: ['language', code, '语言', '語言', tr('Language')],
        icon: Languages,
        run: () => chooseLanguage(code as Language),
      })),
      ...(modular
        ? Object.entries(specs).map(([kind, spec]) => ({
            id: 'module-' + kind,
            label: 'Add ' + spec.name,
            group: 'Modules · ' + spec.group,
            keywords: [kind, '模块 添加', spec.description],
            icon: Cable,
            disabled: preview,
            run: () => insert.current?.(kind),
          }))
        : []),
    ]
    if (language === 'en') return commands
    return commands.map((c) => {
      const spec = c.id.startsWith('module-') ? specs[c.id.slice(7)] : undefined
      return {
        ...c,
        group: spec ? tr('Modules') + ' · ' + tr(spec.group) : tr(c.group),
        label: spec ? tr('Add') + ' ' + moduleTitle(spec.name) : tr(c.label),
        keywords: [
          c.label,
          c.group,
          ...(typeof c.keywords === 'string' ? [c.keywords] : (c.keywords ?? [])),
          ...(spec ? [tr(spec.description), moduleTitle(spec.name)] : []),
        ],
      }
    })
  }
  if (s.revision === -1)
    return (
      <main className="splash">
        <img src="/mark.svg" alt="" />
        WIRELUDE <LoaderCircle className="spin" />
        <small>{toast || 'Connecting to studio…'}</small>
      </main>
    )
  return (
    <div className="app" ref={wrapper}>
      {palette && <CommandPalette commands={studioCommands()} onClose={() => showPalette(false)} />}
      <MidiHub {...{ engine, project, playing, send, notify, sessionRef, inFlight, preview, connected }} />
      <header>
        <div className="header-left">
          <div className="wordmark">
            <img src="/mark.svg" alt="" />
            Wirelude
          </div>
          <i className="divider" />
          <div className="popup-parent">
            <button
              className="project-open"
              aria-label="Project menu"
              aria-expanded={menu === 'project'}
              onClick={() => setMenu(menu === 'project' ? null : 'project')}
            >
              <span dir="auto">{project.name}</span>
              {updates.available && <i className="update-dot" title="Update available" />}
              <ChevronDown size={14} />
            </button>
            {menu === 'project' && (
              <div className="menu project-menu">
                <button onClick={() => projectMenu('new')}>
                  <FilePlus2 />
                  New project
                </button>
                <button onClick={() => projectMenu('rename')}>
                  <Pencil />
                  Rename project
                </button>
                <button
                  onClick={() => {
                    file.current?.click()
                    setMenu(null)
                  }}
                >
                  <Upload />
                  Open JSON file
                </button>
                <button onClick={saveJson}>
                  <FileJson />
                  Save JSON copy
                </button>
                <button onClick={() => projectMenu('sounds')}>
                  <AudioLines />
                  Sound library
                </button>
                <button onClick={() => projectMenu('production')}>
                  <AudioWaveform />
                  Production
                </button>
                <button onClick={() => projectMenu('mix')}>
                  <AudioWaveform />
                  Mix check
                </button>
                <button onClick={() => projectMenu('listen')}>
                  <Headphones />
                  ABX listening test
                </button>
                <button onClick={() => projectMenu('slots')}>
                  <Library />
                  Project slots
                </button>
                <button onClick={() => projectMenu('demo')}>
                  <Music2 />
                  Load demo
                </button>
                <hr />
                <button onClick={() => projectMenu('connect')}>
                  <Terminal />
                  Agent setup
                </button>
                <button className="update-entry" onClick={checkUpdates}>
                  <RefreshCw />
                  Check for updates
                  {updates.available && <i className="update-dot" />}
                </button>
                <button onClick={() => projectMenu('keyboard')}>
                  <Keyboard />
                  Keyboard shortcuts
                </button>
                <hr />
                <label className="language-picker">
                  <Languages aria-hidden="true" />
                  <span>Language</span>
                  <select
                    id="studio-language"
                    aria-label="Language"
                    value={language}
                    onChange={(e) => chooseLanguage(e.currentTarget.value as Language)}
                  >
                    {Object.entries(languages).map(([code, name]) => (
                      <option key={code} value={code} lang={code} dir="auto">
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <AppearancePicker appearance={appearance} set={setAppearance} />
              </div>
            )}
          </div>
          <span
            className="sync"
            title={connected ? 'Auto-saved locally · revision ' + s.revision : 'Reconnecting…'}
          >
            {connected && !sessionBusy ? (
              <CloudCheck size={16} />
            ) : (
              <LoaderCircle className="spin" size={15} />
            )}
          </span>
        </div>
        <div className="transport">
          <div className="transport-buttons">
            <button
              className="icon"
              aria-label="Back to start"
              title="Back to start (Home)"
              onClick={() => seek(0)}
            >
              <SkipBack fill="currentColor" size={15} />
            </button>
            <button
              className="play"
              aria-label={playing ? 'Pause' : 'Play'}
              title="Play / pause (Space)"
              onClick={toggle}
            >
              {playing ? <Pause fill="currentColor" size={17} /> : <Play fill="currentColor" size={17} />}
            </button>
            <button className="icon" aria-label="Stop" onClick={() => halt()} title="Stop">
              <Square fill="currentColor" size={14} />
            </button>
            <button
              className={'icon loop ' + (loop ? 'active' : '')}
              aria-label="Loop"
              aria-pressed={loop}
              title="Loop"
              onClick={() => setLoop(!loop)}
            >
              <Repeat2 size={18} />
            </button>
            <ClickTrack engine={engine} buttonRef={metronome} />
          </div>
          <div className="readouts">
            <div className="clock" ref={clock} title="Bar · Beat · Sixteenth">
              01.01.01
            </div>
            <i />
            <label onFocusCapture={() => tap.current?.cancel()}>
              {songTime ? (
                <SongTempo clock={songTime} engine={engine} playing={playing} step={step} />
              ) : (
                <NumberField
                  label="Tempo"
                  precision={4}
                  min={60}
                  max={200}
                  value={tapBpm ?? project.bpm}
                  save={(bpm) => apply({ op: 'project', bpm })}
                />
              )}
              BPM
            </label>
            <TapTempo
              ref={tap}
              bpm={project.bpm}
              revision={s.revision}
              disabled={tapDisabled}
              onPreview={setTapBpm}
              onCommit={(bpm, revision) =>
                send({ type: 'apply', edits: [{ op: 'project', bpm }], label: 'Tap tempo' }, revision)
              }
            />
            <i />
            <div className="time-sig">
              {barSize / stride}/{unit}
            </div>
          </div>
        </div>
        <div className="header-right">
          <button
            className="icon wl-open"
            title="Production"
            aria-label="Production"
            onClick={() => projectMenu('production')}
          >
            <AudioWaveform size={18} />
          </button>
          <button
            className="icon sound-toggle"
            title="Sound library"
            aria-label="Sound library"
            onClick={() => projectMenu('sounds')}
          >
            <AudioLines size={18} />
          </button>
          <button
            className="icon open-search"
            title="Command palette (⌘ / Ctrl K)"
            aria-keyshortcuts="Meta+k Control+k"
            aria-label="Command palette"
            onClick={() => showPalette(true)}
          >
            <Search size={18} />
          </button>
          {!modular && collapsed && (
            <button
              className="icon desktop-agent"
              onClick={toggleAgent}
              aria-label="Open agent"
              title="Open agent"
            >
              <PanelRightOpen />
            </button>
          )}
          <button className="icon mobile-agent" onClick={() => setShowAgent(true)} aria-label="Open agent">
            <Sparkles />
          </button>
          <button className="share-button" aria-label="Share" onClick={share}>
            <Share2 size={15} />
            <span>Share</span>
          </button>
          <div className="popup-parent">
            <button
              className="primary export"
              aria-label="Export"
              disabled={rendering}
              onClick={() => setMenu(menu === 'export' ? null : 'export')}
            >
              {rendering ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
              <span>{rendering ? 'Rendering' : 'Export'}</span>
              <ChevronDown size={13} />
            </button>
            {menu === 'export' && (
              <div className="menu export-menu">
                <button onClick={saveWav}>
                  <Headphones />
                  Stereo WAV <small>48 kHz</small>
                </button>
                <button onClick={saveJson}>
                  <FileJson />
                  Project JSON
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      <div
        className={
          'workspace' +
          (modular ? ' is-patch' : '') +
          (showAgent ? ' show-agent' : '') +
          (collapsed ? ' collapsed' : '')
        }
      >
        {modular ? (
          <PatchView
            seek={seek}
            region={region}
            setRegion={selectRegion}
            registerInsert={(fn) => {
              insert.current = fn
            }}
            {...{ step, project, s, engine, preview, playing, notify, undo, redo }}
            commit={(value, label, bpm, key) =>
              void send(
                {
                  type: 'apply',
                  edits: [
                    { op: 'patch', value },
                    ...(bpm == null && key == null ? [] : [{ op: 'project' as const, bpm, key }]),
                  ],
                  label,
                },
                s.revision,
              )
            }
            agent={() => setShowAgent(true)}
            restart={() => void play(project, engine.getStep())}
            back={() => setModular(false)}
          />
        ) : (
          <main>
            <Arrangement
              timeline={() => projectMenu('production')}
              reference={() => {
                location.hash = 'reference'
                projectMenu('production')
              }}
              openPatch={openPatch}
              loop={loop}
              region={hasRuler ? region : undefined}
              setRegion={hasRuler ? selectRegion : undefined}
              {...{ project, selected, select, patch, apply, preview, bar, undo, redo }}
              onPosition={seek}
              onEdit={(trackId, i) => {
                select(trackId)
                setBar(i)
                setPage('Notes')
              }}
              canUndo={s.canUndo}
              canRedo={s.canRedo}
            />
            <RackDivider />
            <Rack
              looping={!!(loop && region?.[0] === bar && region[1] === bar + 1)}
              setBarLoop={hasRuler ? selectRegion : undefined}
              {...{ project, track, patch, apply, page, preview, bar, setBar }}
              setPage={choosePage}
            />
          </main>
        )}
        {showAgent && (
          <button aria-label="Close panel" className="scrim" onClick={() => setShowAgent(false)} />
        )}
        <Agent
          {...{ s, send, notify, connected, preview, diff, omitted, setOmitted }}
          perNote={detailed}
          toggleDetail={() => {
            setPerNote(!detailed)
            setOmitted([])
          }}
          valid={draftProject !== null}
          staticMode={portable}
          current={selected}
          close={() => {
            setShowAgent(false)
            if (!modular && window.matchMedia('(min-width:1071px)').matches) collapse(true)
          }}
          listen={compare}
          mixCheck={() => projectMenu('mix')}
          openSettings={() => setDialog('connect')}
        />
      </div>
      <footer>
        <div className="lineup">
          <i className={'status-dot' + (connected ? ' ok' : '')} />
          {connected ? (portable ? 'Local project' : 'Studio online') : 'Reconnecting…'}
          <i className="divider" />
          <span>{project.key}</span>
          <i className="divider" />
          {recordingInput ? (
            <button className="mic" style={{ color: 'var(--warning)' }} onClick={stopInput}>
              ● Mic on<span> · turn off</span>
            </button>
          ) : (
            <span>1/16 grid</span>
          )}
          {!portable && (
            <button
              aria-label="External sync"
              disabled={!!songTime}
              className={external ? 'sync-option mint' : 'sync-option'}
              title="Follow local clock bridge after pressing Play once"
              aria-pressed={external}
              onClick={() => {
                setExtBpm(undefined)
                setExternal(!external)
                if (!external) notify('Following the local clock bridge. Press Play once to enable audio.')
              }}
            >
              <span>External </span>Sync {external ? 'on' : 'off'}
            </button>
          )}
          {s.draft && <b className="mint">{preview ? 'B · Draft' : 'A · Original'}</b>}
        </div>
        <div className="lineup end">
          <button
            className="check-mix"
            title="Mix check"
            aria-label="Mix check"
            onClick={() => projectMenu('mix')}
          >
            <AudioWaveform size={16} />
          </button>
          <OutputStatus engine={engine} />
          <button
            aria-label="Panic"
            className="panic"
            title="Panic · Stop audio and release MIDI (F8)"
            onClick={panic}
          >
            <OctagonX size={16} />
          </button>
          <button className="open-shortcuts" title="Keyboard shortcuts" onClick={() => setDialog('keyboard')}>
            <Keyboard size={15} />
            <span>Shortcuts</span>
          </button>
          <i className="divider" />
          <button
            className="vol-toggle"
            aria-label="Master mute"
            onClick={() => setMaster(master ? 0 : lastMaster.current)}
          >
            {master ? <Volume2 size={15} /> : <VolumeX size={15} />}
          </button>
          <Slider min={0} max={1} value={master} label="Master level" set={(v) => setMaster(v)} />
          <span>{Math.round(master * 100)}%</span>
        </div>
      </footer>
      {toast && (
        <div className="toast" role="status">
          {tr(toast)}
          <button aria-label="Dismiss" onClick={() => setToast('')}>
            <X size={14} />
          </button>
        </div>
      )}
      <input
        ref={file}
        hidden
        type="file"
        accept=".json,application/json"
        onChange={async (e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f) return
          try {
            if (f.size > 1048576) throw Error('File too large')
            setShared(validateProject(JSON.parse(await f.text())))
            setDialog('fork')
          } catch (err) {
            notify('Invalid project. ' + msg(err))
          }
        }}
      />
      {dialog && (
        <Modal
          title={
            {
              updates: 'Check for updates',
              new: 'New project',
              demo: 'Load Night Signal',
              rename: 'Rename project',
              share: 'Share this version',
              fork: 'Open project',
              connect: 'Connect an agent',
              production: 'Production',
              slots: 'Project slots',
              mix: 'Mix check',
              listen: 'ABX listening test',
              sounds: 'Sound library',
              keyboard: 'Keyboard shortcuts',
            }[dialog]
          }
          onClose={closeDialog}
        >
          {dialog === 'updates' ? (
            <Updates model={updates} paused={updatePaused} canReload={() => !!local.current?.canReload()} />
          ) : dialog === 'production' ? (
            <ProductionStudio
              {...{ s, engine, master, send, portable, playing }}
              start={(pos) => void play(s.project, pos)}
              stop={() => halt(false)}
              close={closeDialog}
            />
          ) : dialog === 'mix' ? (
            <MixCheck
              key={s.revision}
              project={s.project}
              comparison={draftProject ?? undefined}
              engine={engine}
              master={master}
              disabled={!!s.draft || sessionBusy || s.revision < 0}
              propose={async (edits) => {
                if (await send({ type: 'propose', edits, label: 'Mix check' }, s.revision)) closeDialog()
              }}
            />
          ) : dialog === 'listen' ? (
            <ListeningTest engine={engine} bpm={project.bpm} project={project} master={master} />
          ) : dialog === 'sounds' ? (
            <SoundLibrary
              compare={() => {
                closeDialog()
                projectMenu('listen')
              }}
              bpm={project.bpm}
              engine={engine}
              disabled={preview || sessionBusy}
              add={(kind, values) => {
                closeDialog()
                if (modular) insert.current?.(kind, values)
                else {
                  queuedSound.current = { kind, values }
                  openPatch()
                }
              }}
            />
          ) : dialog === 'slots' ? (
            <ProjectSlots project={project} load={load} busy={sessionBusy} />
          ) : dialog === 'connect' ? (
            <>
              <p>
                {portable
                  ? 'This portable copy supports manual changes and Quick edits. Run the Node studio to use agents.'
                  : 'Use the agent picker to send prompts and project notes to your signed-in CLI. This uses your provider account. Changes come back as drafts.'}
              </p>
              <h4>Terminal / MCP</h4>
              <p>
                Open the WIRELUDE folder in Codex or Claude Code and enable its project MCP server. For other
                clients, run this stdio command from the project folder.
              </p>
              <button className="command" onClick={() => copy('node --import tsx server/mcp.ts')}>
                node --import tsx server/mcp.ts <Copy size={14} />
              </button>
              <h4>Command line</h4>
              <button className="command" onClick={() => copy('npm run cli -- read')}>
                npm run cli -- read <Copy size={14} />
              </button>
              <p>
                Press Play once to allow remote playback. To enable the composer, install the Codex or Claude
                Code CLI, sign in, then restart the studio.
              </p>
            </>
          ) : dialog === 'keyboard' ? (
            <div className="shortcuts">
              {Object.entries({
                Panic: 'F8',
                'Command palette': 'Ctrl / ⌘ K',
                'Toggle agent': 'Ctrl / ⌘ /',
                'Tap tempo': 'T',
                'Loop bars': 'Drag ruler',
                'Clear bar loop': 'Double-click ruler',
                'Play / pause': 'Space',
                'Back to start': 'Home',
                Undo: 'Ctrl / ⌘ Z',
                Redo: 'Ctrl / ⌘ Shift Z',
                'Save project file': 'Ctrl / ⌘ S',
                'Open note editor': 'Double-click clip',
                'Find patch module': '/',
                'Fit patch': '0',
                'Fine-tune knob': 'Shift + drag',
                'Show shortcuts': '?',
              }).map(([label, k]) => (
                <div key={label}>
                  {tr(label)}
                  <kbd>{tr(k)}</kbd>
                </div>
              ))}
            </div>
          ) : dialog === 'share' ? (
            <>
              <h4>{s.draft ? 'Send both versions' : 'Send a playable project'}</h4>
              <p>
                {s.draft
                  ? 'Save the original, every proposed change and your selection in one file. Recipients can preview and keep individual changes offline.'
                  : 'Save your instruments, arrangement and a working copy of the studio in one file. Anyone can open and edit a copy offline.'}
              </p>
              <button className="primary" disabled={sharingFile} onClick={shareFile}>
                <Download size={15} />
                {s.draft ? 'Download review HTML' : 'Download playable HTML'}
              </button>
              <h4>Current sound only</h4>
              <p>
                Copy a link for this computer or move the project to another studio as JSON. Neither option
                includes the other version.
              </p>
              {link && (
                <input
                  aria-label="Local link"
                  className="text-input"
                  value={link}
                  readOnly
                  onFocus={(e) => e.target.select()}
                />
              )}
              <div className="row decisions">
                <button className="subtle" onClick={saveJson}>
                  Save JSON
                </button>
                <button className="primary" disabled={!link} onClick={() => copy(link)}>
                  <Link size={15} />
                  Copy local link
                </button>
              </div>
            </>
          ) : dialog === 'fork' && shared ? (
            <>
              <h3>{shared.name}</h3>
              <p>
                {shared.key} · {shared.bpm} BPM · {shared.patch?.bars ?? 8} bars. Open a copy in this studio.
                Your last project remains available via Undo.
              </p>
              <div className="row decisions">
                <button className="subtle" onClick={auditionCopy}>
                  {audition ? 'Stop' : 'Preview'}
                </button>
                <button className="primary" onClick={() => load(shared)}>
                  Open copy
                </button>
              </div>
            </>
          ) : dialog === 'demo' ? (
            <>
              <p>
                Restore the original 8-bar arrangement and its instruments. Use Undo to bring back your
                current project.
              </p>
              <button className="primary" onClick={() => load(demoProject())}>
                Load demo
              </button>
            </>
          ) : (
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (!title.trim()) return
                if (dialog === 'new') {
                  const blank = demoProject()
                  blank.name = title.trim()
                  blank.tracks.forEach((t) => (t.notes = []))
                  await load(blank)
                } else if (await send({ type: 'apply', edits: [{ op: 'project', name: title.trim() }] }))
                  closeDialog()
              }}
            >
              <input
                className="text-input"
                maxLength={80}
                value={title}
                placeholder="Project name"
                aria-label="Project name"
                onChange={(e) => setTitle(e.target.value)}
                autoFocus
                onFocus={(e) => e.target.select()}
              />
              {dialog === 'new' && (
                <p>
                  Start with four synth tracks and an empty timeline. Your last project can be restored with
                  Undo.
                </p>
              )}
              <button className="primary" type="submit" disabled={!title.trim()}>
                {dialog === 'new' ? 'Create project' : 'Save name'}
              </button>
            </form>
          )}
          {status && <small className="mint">{status}</small>}
        </Modal>
      )}
    </div>
  )
}

registerOfflineDSP(() => new OfflineDSP())
if (portable && location.hash === '#render') {
  Object.assign(window, {
    async studioAnalysis(
      raw: unknown,
      mode: string,
      options: {
        target?: number
        ceiling?: number
        profile?: boolean
        referenceStyle?: string
        variation?: 'balanced' | 'sparse' | 'driving'
        passes?: number
        feedbackLoop?: boolean
        director?: string
        shape?: boolean
      },
    ) {
      const p = validateProject(raw)
      if (mode === 'music' && options.referenceStyle)
        return referenceProposal(p, options.referenceStyle, options.variation, options.passes)
      if (mode === 'music' && options.director) return directMusic(p, options.director, options.shape)
      if (mode === 'music' && options.feedbackLoop) return checkRepair(p)
      if (mode === 'music') return musicReview(p, options)
      if (mode === 'diagnose') return diagnoseProject(p, options.profile)
      return labReport(await mixLab(p, options))
    },
    listenWirelude(raw: unknown, options: ListenOptions) {
      return renderCheck(validateProject(raw), options)
    },
    async printWirelude(raw: unknown, game?: GameOptions) {
      const p = validateProject(raw)
      const bridge = window as unknown as {
        printProgress: (done: number, total: number) => void
        printChunk: (data: string) => Promise<void>
      }
      const progress = bridge.printProgress
      let blob: Blob
      let summary = {}
      if (game) {
        const pack = await gameLayers(p, { ...game, archive: true, progress })
        blob = await exportGame(pack, defaultMatrix, 0.25, false)
        summary = {
          layers: pack.layers.length,
          seconds: pack.plan.duration,
          bars: pack.plan.bars.length,
          loopStartFrame: pack.loopStartFrame,
          loopEndFrameExclusive: pack.frames,
          tailSeconds: pack.tailSeconds,
          signalPath: pack.signalPath,
          processed: pack.processed,
        }
      } else blob = encodeWav(await renderMaster(p, 0.8, undefined, 48000, progress))
      // Bound protocol messages, including large uncompressed game packs.
      for (let i = 0; i < blob.size; i += 1048576)
        await bridge.printChunk(await wav64(blob.slice(i, i + 1048576)))
      return summary
    },
    async renderWirelude(raw: unknown) {
      return wav64(await exportWav(validateProject(raw)))
    },
  })
} else {
  const mount = async () => {
    if (intake.ready) await intake.ready()
    createRoot(document.getElementById('root')!).render(<App />)
  }
  if (languageReady) void languageReady.then(mount)
  else mount()
}
