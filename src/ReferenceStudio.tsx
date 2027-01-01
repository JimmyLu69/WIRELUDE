import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  AudioLines,
  Download,
  FolderPlus,
  LockKeyhole,
  Play,
  RefreshCw,
  Square,
  X,
} from 'lucide-react'
import { intake } from './reference-early.ts'
import { chooseVoices, voiceFamily } from './reference-voices.ts'
import { melodyParts } from './reference-review.ts'
import { previewScore, streamPreview, type Continuation } from './reference-stream.ts'
import { sampleSession, type SampleProgress } from './sample-stream.ts'
import { refineReference, type Correction } from './reference-review.ts'
import { screen } from './reference-selection.ts'
import { hasEvidence } from './reference-distance.ts'
import { ReferenceImporter } from './reference-import.ts'
import { meters, type Rhythm } from './reference-rhythm.ts'
import { conductor } from './conductor.ts'
import { applyEdits } from './core.ts'
import { demoProject } from './demo.ts'
import { exportWav } from './audio.ts'
import { renderSong } from './song-render.ts'
import { word as w } from './StudioTools.tsx'
import { download } from './util.ts'
import {
  automatic,
  referenceBlend,
  unassigned,
  roleShares,
  hasRoleWeights,
  regions,
  type ReferenceRegion,
  maxSources,
  referenceClock,
  type Style,
  type Sources,
  type Reference,
} from './reference-style.ts'
import {
  directions,
  referenceSketch,
  restoreTake,
  songLengths,
  openStyle,
  styleFile,
  type SketchLength,
} from './reference-sketch.ts'
import type { Edit, Project } from './types.ts'
import './reference-studio.css'

type Props = {
  p: Project
  master: number
  draft: boolean
  busy: boolean
  aud: boolean
  visible: boolean
  idle: () => void
  stage: (edits: Edit[], label: string) => Promise<void>
  listen: (buf: AudioBuffer, done: () => void, tail?: Continuation) => void
  run: (job: () => Promise<void>) => void
}
const letter = (i: number) => 'ABCDEF'[i]
type Sketch = ReturnType<typeof referenceSketch>
type Audit = Awaited<ReturnType<typeof refineReference>> & { original: Sketch }
function Score({
  audit,
  revised,
  swap,
  disabled,
}: {
  audit: Audit
  revised: boolean
  swap: () => void
  disabled: boolean
}) {
  const { before, after, attempts, windows, timing } = audit.report
  const labels = {
    rhythm: w('Rhythm', '节奏'),
    harmony: w('Harmony', '和声'),
    tone: w('Tone', '音色'),
    structure: w('Form', '结构'),
    dynamics: w('Dynamics', '动态'),
    mix: w('Mix', '混音'),
  }
  const q = after.quality
  const controls: Record<Correction, string> = {
    balance: labels.mix,
    timbre: labels.tone,
    candidate: w('Alternate take', '备选版本'),
    pocket: w('Bass timing', '贝斯落点'),
    bass: w('Bass level', '低音音量'),
    width: w('Width', '声场'),
    bright: w('EQ', '均衡'),
    activity: w('Drum density', '鼓组密度'),
    melody: w('Melodic phrasing', '旋律疏密'),
    harmony: w('Chord voicings', '和弦配置'),
    orchestration: w('Instrument layers', '乐器层次'),
    contrast: w('Compression', '压缩'),
    headroom: w('Headroom', '余量'),
  }
  return (
    <div className="ref-score">
      <div className="ref-row">
        <strong>
          {w('Match', '匹配分')} {before.score} → {after.score}
        </strong>
        {audit.best !== audit.original ? (
          <button disabled={disabled} onClick={swap}>
            {revised ? w('Use original', '切回原版') : w('Use refined', '切到修正版')}
          </button>
        ) : (
          <small>{w('Original kept', '保留原版')}</small>
        )}
      </div>
      <small>
        {w('Measured excerpt', '实测片段')} ·{' '}
        {windows.map(({ start, seconds }) => time(start) + '–' + time(start + seconds)).join(' / ')} ·{' '}
        {w('Heuristic, out of 100', '指标估分，满分 100')}
      </small>
      <small>
        {w('Style match', '风格相似度')} {q.style} · {w('Before coverage adjustment', '覆盖率折算前')}{' '}
        {q.rawStyle} · {w('Melody independence', '旋律独立性')} {q.independence ?? '—'} ·{' '}
        {w('Musicality', '音乐性')} {q.musicality ?? '—'}
      </small>
      <small>
        {w('Drums', '鼓组')} {q.ensemble.drums ?? '—'} · {w('Bass', '贝斯')} {q.ensemble.bass ?? '—'} ·{' '}
        {w('Lead', '主音')} {q.ensemble.lead ?? '—'} · {labels.harmony} {q.ensemble.harmony ?? '—'} ·{' '}
        {labels.dynamics} {q.ensemble.dynamics ?? '—'}
      </small>
      {q.stems.map((stem, i) => (
        <small key={i}>
          {`${windows[i].start.toFixed(1)} s · RMS dBFS`} · {w('Drums', '鼓组')} {stem.drums ?? '—'} ·{' '}
          {w('Bass', '贝斯')} {stem.bass ?? '—'} · {w('Lead', '主音')} {stem.lead ?? '—'} · {labels.harmony}{' '}
          {stem.harmony ?? '—'}
        </small>
      ))}
      <small>
        {w('Notes screened', '查重音符覆盖率')} {q.references ? q.voiceCoverage + '%' : '—'} ·{' '}
        {w('Evidence coverage', '可比覆盖率')} {q.coverage}% · {w('Analysis confidence', '分析置信度')}{' '}
        {q.confidence}%
      </small>
      <small>
        {w('Arrangement', '编曲')} {before.arrangement} → {after.arrangement} · {w('Mix', '混音')}{' '}
        {before.mix} → {after.mix} · {after.scorecard.bars} {w('bars', '小节')} · {after.scorecard.notes}{' '}
        {w('notes', '音符')}
      </small>
      <small>
        {w('Repeated cells', '短句重复度')} {q.recurrence}% · {w('Theme and form fit', '主题与曲式匹配')}{' '}
        {q.developmentFit}% · {labels.structure} {q.structureFit}%
      </small>
      <small>
        {w('Last sample', '音源就绪')} {timing.lastSampleMs} ms · {w('Decode (sum)', '累计解码')}{' '}
        {timing.decodeWorkMs} ms · {w('Load & render', '加载与渲染')} {timing.renderMs} ms ·{' '}
        {w('Analysis', '分析')} {timing.analysisMs} ms · {(timing.bytes / 1e6).toFixed(2)} MB
      </small>
      <div className="ref-form">
        {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
          <span key={k}>
            <b>{labels[k]}</b>
            {before.components[k]} → {after.components[k]}
          </span>
        ))}
      </div>
      <small>
        {attempts
          .map(
            (a, i) =>
              controls[a.kind] +
              (a.kind === 'balance' && a.local != null && a.role && a.gainDb != null
                ? ' · ' +
                  {
                    lead: w('Lead', '主音'),
                    bass: w('Bass', '低音'),
                    harmony: labels.harmony,
                    drums: w('Drum feel', '鼓组律动'),
                  }[a.role] +
                  ' ' +
                  time(windows[a.local].start) +
                  ' ' +
                  a.gainDb.toFixed(1) +
                  ' dB'
                : '') +
              (a.instrument
                ? ' ' +
                  (a.role === 'harmony' ? labels.harmony : w('Lead', '主音')) +
                  ' · ' +
                  w(...instruments[a.instrument]) +
                  ' · ' +
                  a.score
                : '') +
              (a.kind === 'candidate' ? ' ' + (i + 2) + ' · ' + a.score : '') +
              (a.kept ? ' ✓' : ' ×'),
          )
          .join(' · ')}
      </small>
    </div>
  )
}
type LocalReference = Reference & (Awaited<ReturnType<ReferenceImporter['analyze']>> | { region: 'saved' })
const time = (seconds: number) =>
  Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
function clockOf(s: Sketch) {
  const production = s.edits.find((e) => e.op === 'production')
  return conductor(production?.value?.timeline ?? { bars: s.bars }, s.bpm)
}
async function audition(
  project: Project,
  s: Sketch,
  part: number,
  signal: AbortSignal,
  notify: (p: SampleProgress) => void,
) {
  const samples = sampleSession(signal, notify)

  const clock = clockOf(s),
    rate = 48000
  const frame = (i: number) => Math.round(clock.at(clock.markers[i * 8]?.start ?? clock.span) * rate)
  const start = frame(part),
    end = frame(part + 1)
  const warm = Math.min(start, Math.round(rate * 0.6))
  const buffer = await renderSong(project, {
    rate,
    window: { start: start - warm, frames: end - start + warm, mix: true },
    signal,
    samples,
  })
  if (!warm) return buffer
  const out = new AudioBuffer({ length: end - start, numberOfChannels: 2, sampleRate: rate })
  for (let c = 0; c < 2; c++) out.getChannelData(c).set(buffer.getChannelData(c).subarray(warm))
  return out
}
const instruments: Record<string, [string, string]> = {
  pad: ['Pad', '铺底'],
  lead: ['Synth lead', '合成主音'],
  bass: ['Synth bass', '合成贝斯'],
  drums: ['Drum kit', '鼓组'],
  guzheng: ['Guzheng', '古筝'],
  modalKeys: ['Synth keys', '合成键盘'],
  rustykit: ['Vintage kit', '复古鼓组'],
  trumpet: ['Trumpet', '小号'],
  violin: ['Violin', '小提琴'],
  cello: ['Cello', '大提琴'],
  drumRoom: ['Room drums', '原声鼓'],
  membrane: ['Synth drums', '合成鼓'],
  doubleBass: ['Upright bass', '低音提琴'],
  electricBass: ['Electric bass', '电贝斯'],
  pickedbass: ['Picked bass', '拨弦贝斯'],
  strings: ['Strings', '弦乐'],
  piano: ['Piano', '钢琴'],
  feltkeys: ['Felt piano', '毛毡钢琴'],
  clarinet: ['Clarinet', '单簧管'],
  harp: ['Harp', '竖琴'],
  archtop: ['Jazz guitar', '爵士吉他'],
  guitar: ['Guitar', '吉他'],
  winds: ['Woodwinds', '木管'],
}
function qualities(p: Style) {
  return [
    p.bpm ? '≈ ' + p.bpm + ' BPM' : w('Free pulse', '节拍不明显'),
    p.syncopation > 0.34
      ? w('Offbeat', '切分感强')
      : p.activity > 0.65
        ? w('Driving', '律动密集')
        : p.activity > 0.29
          ? w('Steady', '节奏平稳')
          : w('Spacious', '节奏舒缓'),
    p.bright > 0.34 ? w('Bright', '明亮') : p.bass > 0.58 ? w('Bass forward', '低音突出') : w('Warm', '温暖'),
    p.minor > 0.5 ? w('Reflective', '内敛') : p.minor < 0.5 ? w('Open', '明朗') : w('Neutral', '中性'),
    p.contrast > 0.55 ? w('Dynamic', '起伏明显') : w('Even', '力度均匀'),
  ]
}
function issue(reason: unknown) {
  const code = reason instanceof Error ? reason.message : ''
  if (code === 'style') return w('Choose a valid WIRELUDE style file.', '请选择有效的 WIRELUDE 风格文件。')
  if (code === 'short') return w('Use at least 3 seconds.', '请使用至少 3 秒的音频。')
  if (code === 'long') return w('Choose a file up to 10 minutes.', '请使用不超过 10 分钟的音频。')
  if (code === 'large') return w('Choose a file up to 100 MiB.', '请使用不超过 100 MiB 的文件。')
  if (code === 'quiet')
    return w('Too little audible material. Try a louder section.', '有效声音太少，请换一段有明显声音的片段。')
  return w('Cannot decode. Try a WAV or MP3 file.', '无法解码，请尝试 WAV 或 MP3。')
}
function Wave({ levels }: { levels: number[] }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 192 36" preserveAspectRatio="none" className="ref-wave">
      {levels.map((v, i) => (
        <rect key={i} x={3 * i} width="2" rx="1" y={17 - v * 16} height={2 + v * 32} fill="currentColor" />
      ))}
    </svg>
  )
}
function FeatureReadout({ style, bpm }: { style: Style; bpm: number }) {
  if (!style.rhythm || !style.detail) return null
  const {
    rhythm: r,
    detail: { harmony: h, mix: m, form, palette: p },
  } = style
  const pc = (v: number) => Math.round(v * 100) + '%'
  const tags = {
    opening: w('Opening', '开场'),
    rest: w('Rest', '休止'),
    build: w('Build', '渐强'),
    break: w('Break', '间奏'),
    peak: w('Peak', '高潮'),
    return: w('Return', '回归'),
    flow: w('Flow', '延续'),
    outro: w('Outro', '尾声'),
  }
  const labels = {
    drums: w('Drums', '鼓组'),
    bass: w('Bass', '低音'),
    guitar: w('Guitar', '吉他'),
    keys: w('Keys', '键盘'),
    strings: w('Strings', '弦乐'),
    synth: w('Synth', '合成器'),
    winds: w('Winds', '管乐'),
  }
  return (
    <>
      <small>
        {w('Swing ratio', '长拍占比')} {pc(r.swing)} · {w('Syncopation', '切分')} {pc(style.syncopation)} ·{' '}
        {w('Alternate pulse', '备选拍速')} {r.alternative ?? '—'}
      </small>
      <small>
        {w('Sevenths', '七和弦')} {pc(h.seventh)} · {w('Extensions', '扩展音')} {pc(h.extension)} ·{' '}
        {w('Harmonic rhythm', '和声变化')} {pc(h.rate)} · {w('Key shifts', '转调倾向')} {pc(h.modulation)}
      </small>
      <small>
        {w('Sub / bass / low mids', '超低频 / 低音 / 低中频')} · {[m.sub, m.low, m.body].map(pc).join(' / ')}
      </small>
      <small>
        {w('Space / compression / drive', '空间 / 压缩 / 饱和')} ·{' '}
        {[m.space, m.compression, m.drive].map(pc).join(' / ')}
      </small>
      <small>
        {w('Likely families', '可能的乐器')} ·{' '}
        {(Object.keys(labels) as (keyof typeof labels)[])
          .sort((a, b) => p[b] - p[a])
          .slice(0, 3)
          .map((k) => labels[k] + ' ' + pc(p[k]))
          .join(' · ')}
      </small>
      <small>
        {w('Subdivisions per pulse', '每拍细分')} {r.division ?? '—'} · {w('Bass offset', '低音偏移')}{' '}
        {Math.round(((r.feel?.bassDelay ?? 0) * 60000) / bpm)} ms
      </small>
      <small>
        {(['major7', 'minor7', 'dominant7', 'sus2', 'sus4', 'ninth'] as const)
          .map((k, i) =>
            (h[k] ?? 0) > 0.05 ? ['maj7', 'm7', '7', 'sus2', 'sus4', '9'][i] + ' ' + pc(h[k]!) : '',
          )
          .filter(Boolean)
          .join(' · ')}
      </small>
      <div className="ref-form">
        {(style.detail.sections ?? form).map((s, i) => (
          <span key={i}>
            <b>
              {'start' in s ? pc(Number(s.start)) : i + 1} · {tags[s.role]}
            </b>
            {s.role === 'rest'
              ? '—'
              : Math.min(
                  r.meter === '6/8' ? 160 : 240,
                  Math.round(bpm * r.speed['start' in s ? Math.floor(Number(s.start) * 8) : i]),
                ) + ' BPM'}
            {'color' in s && s.role !== 'rest' && <small>{labels[s.color as keyof typeof labels]}</small>}
          </span>
        ))}
      </div>
      <small>
        {w(
          'These estimates guide the arrangement. A low meter score means the accents are ambiguous.',
          '这些估计用于指导编曲。拍号分数低时，建议手动选择。',
        )}
      </small>
    </>
  )
}

function Pattern({ take, part }: { take: Sketch; part: number }) {
  const phrases = part < 0 ? take.phrases : [take.phrases[part]]
  const scale = 16 / clockOf(take).markers[0].end
  const collect = (id: keyof Sketch['notes']) =>
    phrases.flatMap((q, i) =>
      q[id].map((n) => ({ ...n, step: n.step * scale + i * 128, length: n.length * scale })),
    )
  const notes = { lead: collect('lead'), bass: collect('bass'), drums: collect('drums') }
  const bars = phrases.length * 8
  return (
    <svg
      className="ref-pattern"
      data-bars={bars}
      viewBox={`0 0 ${bars * 32} 62`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {Array.from({ length: bars }, (_, i) => (
        <rect
          key={i}
          x={32 * i}
          y="0"
          width="31"
          height="62"
          rx="3"
          fill="currentColor"
          opacity={i % 2 ? 0.05 : 0.09}
        />
      ))}
      {notes.lead.map((n) => (
        <rect
          key={n.step}
          x={n.step * 2}
          y={3 + (82 - n.pitch) * 1.25}
          height={3}
          rx="1.5"
          width={n.length * 2 - 0.4}
          fill="currentColor"
        />
      ))}
      {notes.bass.map((n) => (
        <rect
          key={n.step}
          x={n.step * 2}
          y={43 - (n.pitch - 34) * 0.47}
          height={2.6}
          rx="1"
          width={n.length * 2 - 0.35}
          fill="currentColor"
          opacity=".66"
        />
      ))}
      {notes.drums
        .filter((n) => n.pitch <= 38)
        .map((n) => (
          <rect
            key={n.step + '-' + n.pitch}
            x={n.step * 2}
            y={n.pitch === 36 ? 54 : 49}
            width={2.5}
            height={3}
            rx="1"
            fill="currentColor"
            opacity=".85"
          />
        ))}
    </svg>
  )
}

export function ReferenceStudio({ p, draft, busy, aud, visible, idle, stage, listen, run, master }: Props) {
  const [importer] = useState(() => new ReferenceImporter())
  const [meter, setMeter] = useState<Rhythm['meter'] | ''>('')
  const [align, setAlign] = useState(true)
  const [steady, setSteady] = useState(false)
  const [refs, setRefs] = useState<LocalReference[]>([])
  const [pins, pin] = useState<Sources>(automatic)
  const [offset, override] = useState<number>()
  const [errors, setErrors] = useState<string[]>([])
  const [loading, loadingFile] = useState('')
  const [hover, setHover] = useState(false)
  const [audits, saveAudits] = useState<Record<number, Audit>>({})
  const [progress, reportProgress] = useState<SampleProgress>()
  const [checking, check] = useState<number>()
  const [sketches, show] = useState<Sketch[]>([])
  const [listening, mark] = useState<number | string>()
  const [part, section] = useState(-1)
  const hosted = !!document.querySelector('meta[name="wirelude-build"]')
  const [quick, setQuick] = useState(hosted)
  const [preparing, prepare] = useState<number>()
  const last = useRef<{ sketch: Sketch; p: Project; part: number; audio: AudioBuffer } | undefined>(undefined)
  const streaming = useRef<{ sketch: Sketch; p: Project; parts: AudioBuffer[] } | undefined>(undefined)
  const jobId = useRef(0)
  const abort = useRef<AbortController | undefined>(undefined)
  const priming = useRef<
    | {
        sketch: Sketch
        p: Project
        controller: AbortController
        parts: AudioBuffer[]
        task: Promise<Awaited<ReturnType<typeof streamPreview>> | undefined>
      }
    | undefined
  >(undefined)
  function cancelPrime() {
    priming.current?.controller.abort()
    priming.current = undefined
  }
  function stopAudition() {
    cancelPrime()
    jobId.current++
    abort.current?.abort()
    if (aud && listening !== undefined) idle()
    mark(undefined)
    prepare(undefined)
  }
  useEffect(() => {
    if (!visible) {
      cancelPrime()
      check(undefined)
      abort.current?.abort()
      jobId.current++
      mark(undefined)
      prepare(undefined)
    }
  }, [visible])
  const input = useRef<HTMLInputElement>(null)
  const alive = useRef(true)
  const result = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (sketches.length) result.current?.scrollIntoView({ block: 'nearest' })
  }, [sketches])
  const active = useRef(visible)
  active.current = visible
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      cancelPrime()
      abort.current?.abort()
      importer.close()
    }
  }, [])
  useEffect(() => {
    if (!aud) mark(undefined)
  }, [aud])
  const locked = p.tracks.some((t) => t.locked) || p.production?.timeline?.lanes.some((l) => l.locked)
  const unavailable = draft || !!locked
  const missing = unassigned(refs, pins)
  const blend = useMemo(
    () => (!missing ? referenceBlend(refs, pins, align) : null),
    [refs, pins, align, missing],
  )
  const raw = blend?.profile
  const toneShares = roleShares(refs, pins, 'tone')
  const predictions = useMemo(
    () =>
      refs.map(({ profile: p }) =>
        p.detail && p.rhythm
          ? {
              voice: chooseVoices(p, p.detail, 'balanced', p.rhythm).lead,
              classified: !!voiceFamily(p.detail),
            }
          : undefined,
      ),
    [refs],
  )
  const originals = sketches.map((s, i) => audits[i]?.original ?? s)
  const audioRefs = refs.filter((r) => r.region !== 'saved' && blend?.used.has(r.id))
  const guards = audioRefs.flatMap((r) =>
    r.region !== 'saved' && r.guard && hasEvidence(r.guard) ? [r.guard] : [],
  )
  const results = useMemo(
    () => sketches.map((t) => importer.checked.get(t) ?? screen(t, guards)),
    [sketches, refs, pins],
  )
  const comparable = results.length > 0 && results.every((x) => !x.hits.size && x.independence != null)
  const clock = raw && referenceClock(raw, p)
  const style = raw?.rhythm
    ? {
        ...raw,
        rhythm: {
          ...raw.rhythm,
          meter: meter || clock?.meter || raw.rhythm.meter,
          manualMeter: meter ? true : raw.rhythm.manualMeter,
          certainty: meter ? 1 : raw.rhythm.certainty,
          speed: steady ? Array(8).fill(1) : raw.rhythm.speed,
        },
      }
    : raw
  const [bars, lengthen] = useState<SketchLength>(8)
  const compound = style?.rhythm?.meter === '6/8'
  const suggestion = meter && style ? referenceClock(style, p).bpm : clock?.bpm
  const bpm = Math.min(compound ? 160 : 200, offset ?? suggestion ?? 100)
  const alternate = style?.rhythm?.alternative
  const estimate = Array.from({ length: bars }, (_, i) => {
    const ratio = style?.rhythm?.speed[Math.floor((i * 8) / bars)] ?? 1
    const quarter = Math.max(40, Math.min(240, Math.round(bpm * ratio * (compound ? 1.5 : 1))))
    return ((compound || style?.rhythm?.meter === '3/4' ? 3 : 4) * 60) / quarter
  }).reduce((a, b) => a + b, 0)
  const titles = sketches.map(
    (s) =>
      [w('Balanced', '均衡'), w('Stripped back', '留白'), w('More drive', '推进')][
        directions.indexOf(s.direction)
      ],
  )
  function reset() {
    stopAudition()
    last.current = undefined
    streaming.current = undefined
    section(-1)
    saveAudits({})
    show([])
  }
  useEffect(() => {
    if (!visible || busy || !intake.files.length) return
    upload(intake.files.splice(0))
  }, [visible, busy])
  function upload(files: File[]) {
    if (!files.length || busy) return
    run(async () => {
      const problems: string[] = []
      let accepted = refs
      setErrors([])
      try {
        loadingFile(files[0].name)
        const batch = files.length <= maxSources - refs.length ? await importer.batch(files) : undefined
        for (const [fileIndex, file] of files.entries()) {
          if (!alive.current) return
          if (accepted.length >= maxSources) {
            problems.push(w('Use up to six tracks at once.', '一次最多分析 6 首参考曲。'))
            break
          }
          loadingFile(file.name)
          try {
            if (file.name.toLowerCase().endsWith('.json')) {
              if (file.size > 32768) throw Error('style')
              const saved = openStyle(await file.text())
              const { profile, bars: count } = saved
              if (!alive.current) return
              const item: LocalReference = {
                id: crypto.randomUUID(),
                name: w('Saved style', '已保存的风格'),
                weight: intake.weights.get(file) ?? 50,
                profile,
                levels: profile.energy.flatMap((e) => Array(8).fill(Math.sqrt(e))),
                seconds: 0,
                region: 'saved',
              }
              accepted = [...accepted, item]
              reset()
              setRefs(accepted)
              if (accepted.length === 1 && files.length === 1) {
                override(undefined)
                lengthen(count)
                show(directions.map((d) => restoreTake(saved, d)))
              }
              continue
            }
            const analyzed = batch?.[fileIndex]
            if (analyzed?.status === 'rejected') throw analyzed.reason
            const profile = analyzed?.value ?? (await importer.analyze(file))
            if (!alive.current) return
            const item = {
              ...profile,
              id: crypto.randomUUID(),
              weight: intake.weights.get(file) ?? 50,
              name: file.name,
            }
            accepted = [...accepted, item]
            reset()
            setRefs(accepted)
          } catch (e) {
            problems.push(file.name + ' · ' + issue(e))
          }
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
      } finally {
        if (alive.current) {
          loadingFile('')
          setErrors(problems)
        }
      }
    })
  }
  function selectRegion(r: LocalReference, region: ReferenceRegion) {
    if (r.region === 'saved' || region === r.region || busy) return
    run(async () => {
      setErrors([])
      loadingFile(r.name)
      stopAudition()
      try {
        const profile = await importer.analyze(r.file, region)
        if (!alive.current) return
        setRefs((list) => list.map((item) => (item.id === r.id ? { ...item, ...profile } : item)))
        reset()
      } catch (e) {
        if (alive.current) setErrors([r.name + ' · ' + issue(e)])
      } finally {
        if (alive.current) loadingFile('')
      }
    })
  }
  function remove(id: string) {
    reset()
    const removed = refs.find((r) => r.id === id)
    if (removed && removed.region !== 'saved') importer.remove(removed.file)
    const remaining = refs.filter((r) => r.id !== id)
    if (remaining.length === 1) {
      const only = remaining[0]
      remaining[0] = {
        ...only,
        weight: only.weight || 50,
        weights: Object.fromEntries(Object.entries(only.weights ?? {}).filter(([, v]) => v > 0)),
      }
    }
    setRefs(remaining)
    pin(
      remaining.length < 2
        ? automatic
        : (Object.fromEntries(Object.entries(pins).map(([k, v]) => [k, v === id ? '' : v])) as Sources),
    )
    if (!remaining.length) {
      setMeter('')
      setAlign(true)
      setSteady(false)
    }
    if (!remaining.length) override(undefined)
    setErrors([])
  }
  async function generate() {
    if (!style) return
    reset()
    const seed = crypto.getRandomValues(new Uint32Array(1))[0]
    const selected = await importer.select({ ...style, bpm }, bars, seed, guards, true)
    if (!alive.current) return
    if (!selected.length) {
      setErrors([w('Repeated phrases detected. Try again.', '检测到相似乐句，请重新生成。')])
      return
    }
    setErrors(
      selected.length === 3
        ? []
        : [w('Some takes were blocked by the melody check.', '部分版本未通过旋律查重。')],
    )
    show(selected)
  }
  const preview = (s: Sketch) => applyEdits(unavailable ? demoProject() : p, s.edits)
  // Opt in by selecting Full, or pointing at Full while listening to a
  // quick take. Do not request other candidates, or speculate on save-data.
  function prime(i: number) {
    const s = sketches[i]
    if (
      !hosted ||
      part >= 0 ||
      !s ||
      busy ||
      !active.current ||
      (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
    )
      return
    if (priming.current?.sketch === s && priming.current.p === p) return
    cancelPrime()
    const controller = new AbortController(),
      parts: AudioBuffer[] = []
    const task = streamPreview(
      preview(s),
      controller,
      (step) => {
        if (!controller.signal.aborted && alive.current && abort.current === controller) reportProgress(step)
      },
      parts,
      'full',
    ).catch(() => undefined)
    priming.current = { sketch: s, p, parts, controller, task }
  }
  const sourceNames = {
    phrasing: w('Phrases', '乐句'),
    groove: w('Groove', '律动'),
    tone: w('Instruments', '配器'),
    mood: w('Mood', '情绪'),
    drums: w('Drum feel', '鼓组律动'),
    bass: w('Bass', '低音'),
    harmony: w('Harmony', '和声'),
    structure: w('Structure', '曲式'),
    mix: w('Mix', '混音'),
  }
  function choice(k: keyof Sources) {
    const shares = roleShares(refs, pins, k)
    return (
      <div key={k} className="ref-blend">
        <label>
          {sourceNames[k]}
          <select
            value={pins[k] ?? ''}
            disabled={busy}
            aria-label={sourceNames[k]}
            onChange={(e) => {
              reset()
              pin({ ...pins, [k]: e.currentTarget.value })
            }}
          >
            <option value="">
              {hasRoleWeights(refs, pins, k)
                ? w('Weighted mean', '加权平均')
                : k === 'drums'
                  ? w('Follow groove', '跟随律动')
                  : k === 'bass' || k === 'mix'
                    ? w('Follow instruments', '跟随配器')
                    : k === 'harmony' || k === 'structure' || k === 'phrasing'
                      ? w('Follow mood', '跟随情绪')
                      : w('Auto blend', '自动混合')}
            </option>
            {refs.map((r, i) => (
              <option value={r.id} key={r.id}>
                {letter(i)} · {r.name}
              </option>
            ))}
          </select>
        </label>
        {!pins[k] && refs.length > 1 && (
          <details>
            <summary>
              {w('Weight', '权重')}
              {blend
                ? ' · ' + w('Source', '原音') + ' ' + letter(refs.findIndex((r) => r.id === blend.leads[k]))
                : ''}
            </summary>
            <small>
              {shares.map((v, i) => letter(i) + ' ' + Math.round(v * 1000) / 10 + '%').join(' · ')}
            </small>
            {refs.map((r, i) => (
              <label key={r.id}>
                {letter(i)}
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  disabled={busy}
                  aria-label={sourceNames[k] + ' · ' + w('Weight', '权重') + ' ' + letter(i)}
                  value={r.weights?.[k] ?? r.weight}
                  onChange={(e) => {
                    const weight = Number(e.currentTarget.value)
                    reset()
                    setRefs(refs.map((x) => (x === r ? { ...x, weights: { ...x.weights, [k]: weight } } : x)))
                  }}
                />
                <output>{r.weights?.[k] ?? r.weight}</output>
              </label>
            ))}
            <button
              type="button"
              disabled={busy || !refs.some((x) => x.weights?.[k] != null)}
              onClick={() => {
                reset()
                setRefs(
                  refs.map((x) => {
                    const weights = { ...x.weights }
                    delete weights[k]
                    return { ...x, weights }
                  }),
                )
              }}
            >
              {w('Auto blend', '自动混合')}
            </button>
          </details>
        )}
      </div>
    )
  }
  return (
    <div className="wl-page ref-page" hidden={!visible}>
      <section>
        <div className="ref-head">
          <div>
            <h3>{w('Create from references', '用参考曲创作')}</h3>
            <p>
              {w(
                'Blend up to six tracks and try three editable arrangements of 8, 16 or 32 bars.',
                '选一首喜欢的歌，或混合最多六首的风格。生成三版可编辑的 8、16 或 32 小节配乐。',
              )}
            </p>
          </div>
          <span className="ref-privacy">
            <LockKeyhole size={13} />
            {w('Audio stays in this browser', '音频只在本机分析')}
          </span>
        </div>
        <div className={'ref-layout' + (refs.length ? ' has-files' : '')}>
          <div className="ref-files">
            <input
              type="file"
              accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.aac,.json"
              multiple
              hidden
              ref={input}
              onChange={(e) => {
                upload(Array.from(e.currentTarget.files ?? []))
                e.currentTarget.value = ''
              }}
            />
            {refs.map((r, i) => (
              <div className="ref-file" key={r.id}>
                <div className="ref-row">
                  <span className="ref-letter">{letter(i)}</span>
                  <strong title={r.name}>{r.name}</strong>
                  {r.region !== 'saved' && (
                    <>
                      <button
                        type="button"
                        className={listening === r.id && aud ? 'selected' : ''}
                        aria-label={
                          (listening === r.id && aud
                            ? w('Stop source', '停止原音')
                            : w('Listen to source', '试听原音')) +
                          ' ' +
                          r.name
                        }
                        title={
                          w('Source excerpt', '原音片段') +
                          ' · ' +
                          time(r.cue) +
                          '–' +
                          time(r.cue + r.excerpt.duration)
                        }
                        disabled={busy}
                        onClick={() => {
                          if (listening === r.id && aud) {
                            stopAudition()
                            return
                          }
                          stopAudition()
                          listen(r.excerpt, () => mark(undefined))
                          mark(r.id)
                        }}
                      >
                        {listening === r.id && aud ? <Square size={13} /> : <Play size={13} />}{' '}
                        {w('Source', '原音')}
                      </button>
                      <small>{time(r.seconds)}</small>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={w('Remove', '移除') + ' ' + r.name}
                    onClick={() => remove(r.id)}
                  >
                    <X size={14} />
                  </button>
                </div>
                {r.region !== 'saved' && r.seconds > 3.1 && (
                  <div className="ref-row ref-region">
                    <label>
                      {w('Analyze', '分析范围')}
                      <select
                        disabled={busy}
                        aria-label={w('Analyze', '分析范围') + ' ' + r.name}
                        value={r.region}
                        onChange={(e) => selectRegion(r, e.target.value as ReferenceRegion)}
                      >
                        {regions.map((id, k) => (
                          <option value={id} key={id}>
                            {
                              [
                                w('Full track', '整首'),
                                w('Opening', '前段'),
                                w('Middle', '中段'),
                                w('Ending', '后段'),
                              ][k]
                            }
                          </option>
                        ))}
                      </select>
                    </label>
                    <small>
                      {time(r.range.start)}–{time(r.range.end)}
                    </small>
                  </div>
                )}
                <div className="ref-row">
                  <Wave levels={r.levels} />
                  <label>
                    {w('Weight', '权重')}
                    <input
                      type="range"
                      disabled={busy}
                      min="0"
                      max="100"
                      step="5"
                      value={r.weight}
                      aria-label={w('Weight', '权重') + ' ' + r.name}
                      onChange={(e) => {
                        reset()
                        const weight = +e.currentTarget.value
                        setRefs(refs.map((x) => (x === r ? { ...r, weight } : x)))
                      }}
                    />
                    <output>
                      {Math.round((100 * r.weight) / (refs.reduce((sum, item) => sum + item.weight, 0) || 1))}
                      %
                    </output>
                  </label>
                </div>
                <div className="ref-tags">
                  {predictions[i] && (
                    <span>
                      {w('Instruments', '配器')} {Math.round(1000 * toneShares[i]) / 10}% ·{' '}
                      {w('Lead', '主音')} {w(...instruments[predictions[i].voice])}
                      {predictions[i].classified ? '' : ' ?'}
                    </span>
                  )}
                  {qualities(r.profile).map((s) => (
                    <span key={s}>{s}</span>
                  ))}
                </div>
              </div>
            ))}
            <button
              type="button"
              className={'ref-drop' + (hover ? ' hovering' : '')}
              disabled={busy || refs.length >= maxSources}
              onDragOver={(e) => {
                e.preventDefault()
                setHover(true)
              }}
              onDragLeave={() => setHover(false)}
              onDrop={(e) => {
                e.preventDefault()
                setHover(false)
                upload(Array.from(e.dataTransfer.files))
              }}
              onClick={() => input.current?.click()}
            >
              <FolderPlus size={refs.length ? 16 : 28} />
              <b>
                {refs.length >= maxSources
                  ? w('Six references added', '已添加 6 首')
                  : refs.length
                    ? w('Add another track', '再加一首')
                    : w('Drop audio or a saved style here', '拖入音频或风格文件，也可以点击选择')}
              </b>
              {!refs.length && (
                <small>
                  {w(
                    '1–6 files · WAV, MP3 and other browser audio · 3 s to 10 min · up to 100 MiB each',
                    '支持 WAV、MP3 等浏览器可解码的格式 · 1 至 6 首 · 每首 3 秒至 10 分钟，最大 100 MiB',
                  )}
                </small>
              )}
            </button>
            {loading && (
              <div role="status">
                {w('Analyzing', '正在分析')} · {loading}
              </div>
            )}
            {errors.map((e, i) => (
              <div key={i} role="alert" className="danger">
                {e}
              </div>
            ))}
          </div>
          {!!refs.length && (
            <div className="ref-settings">
              <h4>
                <AudioLines size={16} />
                {refs.length > 1 ? w('Blend styles', '混合风格') : w('Musical direction', '创作方向')}
              </h4>
              {refs.length > 1 ? (
                <>
                  <small>
                    {w(
                      'Use the weights or choose a source for each aspect. Instrument choices follow the tone of the audio.',
                      '默认按权重混合。指定来源后，这一项只参考选中的曲子。配器根据音色特征推荐。',
                    )}
                  </small>
                  {choice('groove')}
                  {choice('tone')}
                  {choice('mood')}
                  <details className="ref-inspect">
                    <summary>{w('Fine-tune sources', '按声部分配参考曲')}</summary>
                    {choice('drums')}
                    {choice('bass')}
                    {choice('harmony')}
                    {choice('structure')}
                    {choice('mix')}
                    {choice('phrasing')}
                    <label>
                      {w('Half / double time', '半速或倍速')}
                      <select
                        disabled={busy}
                        value={align ? 'align' : 'mean'}
                        onChange={(e) => {
                          reset()
                          setAlign(e.target.value === 'align')
                        }}
                      >
                        <option value="align">{w('Auto blend', '自动混合')}</option>
                        <option value="mean">{w('Weighted mean', '加权平均')}</option>
                      </select>
                    </label>
                    {blend && (
                      <small>
                        {w('Groove', '律动')} {letter(refs.findIndex((r) => r.id === blend.leads.groove))} ·{' '}
                        {w('Meter', '拍号')}{' '}
                        {meter || !blend.meterSource
                          ? style?.rhythm?.meter
                          : letter(refs.findIndex((r) => r.id === blend.meterSource)) +
                            ' ' +
                            style?.rhythm?.meter}
                      </small>
                    )}
                    <small>
                      {refs
                        .map(
                          (r, i) =>
                            letter(i) +
                            ' · ' +
                            (r.profile.bpm ?? '—') +
                            ' BPM (' +
                            Math.round(100 * r.profile.confidence) +
                            '%)',
                        )
                        .join(' / ')}
                    </small>
                  </details>
                </>
              ) : (
                <small>
                  {w(
                    'We estimate the pulse, tone and energy of the music. Add another track to mix influences.',
                    '从节拍、音色和强弱变化估算风格。再加一首就可以混合两首的特点。',
                  )}
                </small>
              )}
              {style ? (
                <>
                  <div className="ref-row">
                    <label htmlFor="ref-bpm">{w('Tempo', '速度')}</label>
                    <input
                      disabled={busy}
                      id="ref-bpm"
                      type="range"
                      min="60"
                      max={compound ? 160 : 200}
                      value={bpm}
                      onChange={(e) => {
                        reset()
                        override(+e.target.value)
                      }}
                    />
                    <output>
                      {bpm} BPM
                      {compound ? w(' · dotted quarter (max 160)', ' · 附点四分音符（上限 160）') : ''}
                    </output>
                    {alternate &&
                      alternate >= 60 &&
                      alternate <= (compound ? 160 : 200) &&
                      Math.abs(alternate - bpm) > 2 && (
                        <button
                          type="button"
                          className="ref-auto"
                          disabled={busy}
                          onClick={() => {
                            reset()
                            override(alternate)
                          }}
                        >
                          {w('Alternate pulse', '备选拍速')} {alternate}
                        </button>
                      )}
                    {offset != null && (
                      <button
                        disabled={busy}
                        className="ref-auto"
                        onClick={() => {
                          reset()
                          override(undefined)
                        }}
                      >
                        {w('Auto', '自动')}
                      </button>
                    )}
                  </div>
                  {style.rhythm && style.detail && (
                    <>
                      <div className="ref-row">
                        <label htmlFor="ref-meter">{w('Meter', '拍号')}</label>
                        <select
                          id="ref-meter"
                          value={meter}
                          disabled={busy}
                          onChange={(e) => {
                            reset()
                            setMeter(e.target.value as Rhythm['meter'] | '')
                          }}
                        >
                          <option value="">
                            {w('Estimated', '估计')} · {(raw?.rhythm?.certainty ?? 0) <= 0.24 ? '≈ ' : ''}
                            {clock?.meter} · {Math.round((raw?.rhythm?.certainty ?? 0) * 100)}%
                          </option>
                          {meters.map((m) => (
                            <option key={m}>{m}</option>
                          ))}
                        </select>
                      </div>
                      <details className="ref-inspect">
                        <summary>
                          {w('Style analysis', '风格分析')} ·{' '}
                          {style.rhythm.triplet > 0.5
                            ? w('Triplets', '三连音')
                            : style.rhythm.swing > 0.55
                              ? w('Swing', '摇摆')
                              : w('Straight', '直拍')}{' '}
                          · {Math.round(style.confidence * 100)}%
                        </summary>
                        <label>
                          {w('Fixed tempo', '固定速度')}
                          <input
                            disabled={busy}
                            type="checkbox"
                            checked={steady}
                            onChange={(e) => {
                              reset()
                              setSteady(e.target.checked)
                            }}
                          />
                        </label>
                        <FeatureReadout style={style} bpm={bpm} />
                      </details>
                    </>
                  )}
                  <div className="ref-row">
                    <label htmlFor="ref-bars">{w('Length', '长度')}</label>
                    <select
                      id="ref-bars"
                      disabled={busy}
                      value={bars}
                      onChange={(e) => {
                        reset()
                        lengthen(Number(e.target.value) as SketchLength)
                      }}
                    >
                      {songLengths.map((n) => (
                        <option key={n} value={n}>
                          {n} {w('bars', '小节')}
                        </option>
                      ))}
                    </select>
                    <small data-reference-clock>
                      {style.rhythm?.meter ?? '4/4'} · {compound ? '♩.' : '♩'} = {bpm} · ≈{' '}
                      {estimate.toFixed(1)} s
                    </small>
                    <small>
                      {bars === 8
                        ? w('Theme', '主题')
                        : bars === 16
                          ? w('Theme + variation', '主题与变奏')
                          : w('Theme · variation · bridge · return', '主题 · 变奏 · 桥段 · 再现')}
                    </small>
                  </div>
                  {style.detail?.identity?.players?.length ? (
                    <small className="ref-phrasing">
                      {w('Lead', '主音')} · {w('Weight', '权重')} ·{' '}
                      {style.detail.identity.players
                        .map((v) => w(...instruments[v.voice]) + ' ' + Math.round(v.share * 1000) / 10 + '%')
                        .join(' · ')}
                    </small>
                  ) : null}
                  {style.detail?.phrasing && (
                    <small className="ref-phrasing">
                      {w('Phrases', '乐句')} · {w('Short-note tendency', '短音倾向')}{' '}
                      {Math.round(style.detail.phrasing.short * 100)}% · {w('Leap tendency', '跳进倾向')}{' '}
                      {Math.round(style.detail.phrasing.leaps * 100)}%
                    </small>
                  )}
                  {refs.length > 1 && (
                    <div className="ref-tags ref-blend" aria-label={w('Combined style', '混合结果')}>
                      {qualities({ ...style, bpm })
                        .slice(1)
                        .map((tag) => (
                          <span key={tag}>{tag}</span>
                        ))}
                    </div>
                  )}
                  {style.bpm && offset == null && style.confidence < 0.62 ? (
                    <small>
                      {w(
                        'Uncertain beat. Check the tempo against the source.',
                        '节拍不够明确，请试听原音并核对速度。',
                      )}
                    </small>
                  ) : null}
                  {!style.bpm && offset == null && (
                    <small>
                      {w(
                        'No clear beat. Try this suggested tempo or adjust it.',
                        '未检测到稳定节拍，已给出建议速度，可自行调整。',
                      )}
                    </small>
                  )}
                  <small>
                    {w(
                      'Only style traits guide the new melody and backing.',
                      '只提取风格特征，重新创作旋律和伴奏。',
                    )}
                  </small>
                  <button className="primary ref-create" disabled={busy} onClick={() => run(generate)}>
                    {sketches.length ? <RefreshCw size={15} /> : <ArrowRight size={15} />}
                    {sketches.length
                      ? w('Try three more', '再来三版')
                      : w('Create three sketches', '生成三版配乐')}
                  </button>
                </>
              ) : (
                <small role="alert">
                  {missing && <strong>{sourceNames[missing]} · </strong>}
                  {w('Raise at least one weight for auto blend.', '请把至少一首的权重调高，再自动混合。')}
                </small>
              )}
            </div>
          )}
        </div>
        {!refs.length && (
          <small className="ref-tip">
            {w(
              'Try the groove of one song, the instrumental color of another and the mood of a third.',
              '比如选第一首的律动、第二首的配器和第三首的情绪。',
            )}
          </small>
        )}
        {!!sketches.length && (
          <div className="ref-output" ref={result}>
            <h4>
              {sketches.length === 3 ? w('Three takes', '三版试听') : w('Listen', '试听')}{' '}
              <small>
                {bars} {w('bars · editable timeline', '小节 · 可编辑时间线')}
              </small>
              {style && originals.length === 3 && (
                <button
                  className="ref-save-style"
                  disabled={busy}
                  title={w(
                    'Restore the three original takes. Audio, names and optional mix corrections are excluded.',
                    '导入后可恢复三版原始编曲。不包含原音、文件名及可选的试听修正。',
                  )}
                  onClick={() =>
                    run(async () =>
                      download(
                        new Blob(
                          [
                            styleFile(
                              { ...style, bpm },
                              bars,
                              originals[0].seed,
                              {
                                sparse: originals[1].seed,
                                driving: originals[2].seed,
                              },
                              {
                                balanced: originals[0].repairs,
                                sparse: originals[1].repairs,
                                driving: originals[2].repairs,
                              },
                              originals.some((t) => t.repairBacking),
                            ),
                          ],
                          {
                            type: 'application/json',
                          },
                        ),
                        'WIRELUDE-style.json',
                      ),
                    )
                  }
                >
                  <Download size={14} />
                  {w('Save style', '保存风格')}
                </button>
              )}
            </h4>
            {audioRefs.length > 0 && (
              <small className="ref-match" role="status">
                {w('References checked for repeated phrases', '已比对相似乐句的参考曲')} · {guards.length}/
                {audioRefs.length}
                {' · '}
                {results.some((r) => r.hits.size)
                  ? w('Some takes were blocked by the melody check.', '部分版本未通过旋律查重。')
                  : guards.length === audioRefs.length && comparable
                    ? w('No match in the analyzed passages', '分析片段中未发现匹配')
                    : w('Too few clear notes to compare', '清晰音符不足，无法充分比对')}
              </small>
            )}
            <div className="ref-row ref-sections" role="group" aria-label={w('Listen', '试听')}>
              {[true, false].map((fast) => (
                <button
                  key={String(fast)}
                  type="button"
                  disabled={busy}
                  aria-pressed={quick === fast}
                  className={quick === fast ? 'selected' : ''}
                  onPointerEnter={() => {
                    if (!fast && quick && aud && typeof listening === 'number') prime(listening)
                  }}
                  onClick={() => {
                    if (quick === fast) return
                    const selected = typeof listening === 'number' ? listening : 0
                    const pending = fast ? undefined : priming.current
                    if (pending) priming.current = undefined
                    stopAudition()
                    if (pending) priming.current = pending
                    if (!fast) prime(selected)
                    streaming.current = undefined
                    last.current = undefined
                    setQuick(fast)
                  }}
                >
                  {fast
                    ? w('Quick · modeled sound', '快速试听 · 模拟音色')
                    : w('Full quality · original instruments', '原音质 · 原始乐器')}
                </button>
              ))}
            </div>
            {bars > 8 && (
              <div className="ref-row ref-sections" role="group" aria-label={w('Audition range', '试听范围')}>
                <span>{w('Listen', '试听')}</span>
                {[-1, ...sketches[0].phrases.map((_, i) => i)].map((i) => (
                  <button
                    type="button"
                    key={i}
                    aria-pressed={part === i}
                    disabled={busy}
                    className={i === part ? 'selected' : ''}
                    onClick={() => {
                      stopAudition()
                      section(i)
                    }}
                  >
                    {i < 0 ? w('Full song', '全曲') : 1 + 8 * i + '–' + 8 * (i + 1)}
                  </button>
                ))}
                <small>
                  {w('WAV and draft always include the full song.', '导出 WAV 和设为草稿始终包含全曲。')}
                </small>
              </div>
            )}
            <div className="ref-grid">
              {sketches.map((s, i) => {
                const playing = listening === i && aud
                const players = melodyParts(s)
                return (
                  <div className={'ref-take' + (playing ? ' is-playing' : '')} key={s.direction}>
                    <div className="ref-row">
                      <strong>{titles[i]}</strong>
                      <small>
                        {s.bpm} BPM · {s.key.split(' ')[0]}{' '}
                        {s.key.endsWith('minor') ? w('minor', '小调') : w('major', '大调')}
                      </small>
                    </div>
                    <Pattern take={s} part={part} />
                    {audioRefs.length > 0 && (
                      <small className="ref-coverage">
                        {w('Notes screened', '查重音符覆盖率')} {results[i].coverage}% ·{' '}
                        {guards.length < audioRefs.length || results[i].independence == null
                          ? w('Too few clear notes to compare', '清晰音符不足，无法充分比对')
                          : w('Melody independence', '旋律独立性') + ' ' + results[i].independence}
                      </small>
                    )}
                    <small>
                      {s.instruments.length} {w('lanes', '轨')} ·{' '}
                      {s.instruments.map((id) => w(...instruments[id])).join(' · ')}
                    </small>
                    {players.length > 0 && (
                      <small>
                        {w('Lead', '主音')} ·{' '}
                        {players
                          .map(
                            (v) =>
                              w(...instruments[v.source]) +
                              (refs.length > 1
                                ? ' [' +
                                  predictions
                                    .flatMap((p, j) =>
                                      p?.voice === v.source && toneShares[j] > 0 ? [letter(j)] : [],
                                    )
                                    .join('+')
                                    .replace(/^$/, '—') +
                                  ']'
                                : '') +
                              ' × ' +
                              v.notes +
                              ' (' +
                              v.seconds +
                              ' s) ' +
                              w('bars', '小节') +
                              ' ' +
                              v.entries.join(', '),
                          )
                          .join(' · ')}
                      </small>
                    )}
                    {audits[i] ? (
                      <Score
                        disabled={busy}
                        audit={audits[i]}
                        revised={audits[i].best === s}
                        swap={() => {
                          stopAudition()
                          last.current = undefined
                          show((list) =>
                            list.map((t, j) =>
                              i !== j ? t : t === audits[i].original ? audits[i].best : audits[i].original,
                            ),
                          )
                        }}
                      />
                    ) : (
                      style && (
                        <button
                          className="ref-check"
                          disabled={busy && checking !== i}
                          onClick={() => {
                            if (checking === i) {
                              abort.current?.abort()
                              return
                            }
                            run(async () => {
                              stopAudition()
                              const controller = (abort.current = new AbortController())
                              reportProgress(undefined)
                              check(i)
                              try {
                                const result = await refineReference(
                                  unavailable ? demoProject() : p,
                                  { ...style, bpm },
                                  s,
                                  2,
                                  controller.signal,
                                  (step) => {
                                    if (alive.current && !controller.signal.aborted) reportProgress(step)
                                  },
                                  guards,
                                )
                                if (!alive.current || !active.current || controller.signal.aborted) return
                                if (guards.length < audioRefs.length) {
                                  result.report.before.quality.independence = null
                                  result.report.after.quality.independence = null
                                }
                                saveAudits((a) => ({ ...a, [i]: { original: s, ...result } }))
                                show((list) => list.map((t, j) => (i === j ? result.best : t)))
                              } catch (e) {
                                if (!controller.signal.aborted) throw e
                              } finally {
                                if (alive.current) check(undefined)
                              }
                            })
                          }}
                        >
                          {checking === i
                            ? w('Cancel analysis', '取消分析')
                            : w('Listen & refine', '测听并优化')}
                        </button>
                      )
                    )}
                    {(checking === i || preparing === i) && progress && (
                      <small role="status">
                        {progress.done < progress.total
                          ? w('Loading samples', '加载音源') +
                            ' ' +
                            progress.active +
                            ' · ' +
                            progress.done +
                            '/' +
                            progress.total
                          : w('Measuring', '测听中')}{' '}
                        · {(progress.bytes / 1e6).toFixed(2)} MB
                      </small>
                    )}
                    <div className="ref-actions">
                      <button
                        disabled={busy && preparing !== i}
                        aria-label={
                          preparing === i
                            ? w('Cancel', '取消') + ' ' + titles[i]
                            : (playing ? w('Stop', '停止') : w('Listen', '试听')) + ' ' + titles[i]
                        }
                        onClick={() => {
                          if (playing || preparing === i) {
                            stopAudition()
                            return
                          }
                          run(async () => {
                            if (aud) idle()
                            const token = ++jobId.current
                            reportProgress(undefined)
                            prepare(i)
                            try {
                              const cached = last.current
                              const warm =
                                !quick && part < 0 && priming.current?.sketch === s && priming.current.p === p
                                  ? priming.current
                                  : undefined
                              if (warm) priming.current = undefined
                              else cancelPrime()
                              const controller = (abort.current = warm?.controller ?? new AbortController())
                              if (part < 0) {
                                if (warm || streaming.current?.sketch !== s || streaming.current.p !== p)
                                  streaming.current = { sketch: s, p, parts: warm?.parts ?? [] }
                                const { opening, continuation } =
                                  (await warm?.task) ??
                                  (await streamPreview(
                                    preview(s),
                                    controller,
                                    (step) => {
                                      if (!controller.signal.aborted && alive.current) reportProgress(step)
                                    },
                                    streaming.current.parts,
                                    quick ? 'quick' : hosted ? 'full' : 'local',
                                  ))
                                if (!alive.current || !active.current || token !== jobId.current) {
                                  controller.abort()
                                  return
                                }
                                listen(opening, () => mark(undefined), continuation)
                                mark(i)
                                return
                              }
                              const audio =
                                cached?.sketch === s && cached.p === p && cached.part === part
                                  ? cached.audio
                                  : await audition(
                                      quick ? previewScore(preview(s)) : preview(s),
                                      s,
                                      part,
                                      controller.signal,
                                      (step) => {
                                        if (!controller.signal.aborted && alive.current) reportProgress(step)
                                      },
                                    )
                              if (!alive.current || !active.current || token !== jobId.current) return
                              last.current = { sketch: s, p, part, audio }
                              listen(audio, () => mark(undefined))
                              mark(i)
                            } catch (e) {
                              if (!abort.current?.signal.aborted) throw e
                            } finally {
                              if (alive.current && jobId.current === token) prepare(undefined)
                            }
                          })
                        }}
                      >
                        {playing || preparing === i ? <Square size={13} /> : <Play size={13} />}
                        {preparing === i
                          ? w('Cancel', '取消')
                          : playing
                            ? w('Stop', '停止')
                            : w('Listen', '试听')}
                      </button>
                      <button
                        disabled={busy}
                        title={w('Export WAV', '导出 WAV')}
                        aria-label={'WAV ' + titles[i]}
                        onClick={() =>
                          run(async () =>
                            download(await exportWav(preview(s), master), 'WIRELUDE-' + s.direction + '.wav'),
                          )
                        }
                      >
                        <Download size={14} />
                      </button>
                      <button
                        className="primary"
                        disabled={busy || unavailable}
                        aria-label={w('Use as draft', '设为草稿') + ' ' + titles[i]}
                        onClick={() =>
                          run(() => stage(s.edits, w('Reference sketch', '参考创作') + ' · ' + titles[i]))
                        }
                      >
                        {w('Use as draft', '设为草稿')}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
            <small role="status">
              {draft
                ? w('Review your existing draft before staging another one.', '请先审阅已有草稿。')
                : locked
                  ? w(
                      'Unlock protected tracks first. You can still preview or export.',
                      '当前有锁定音轨。可以试听和导出，解锁后才能设为草稿。',
                    )
                  : w(
                      'A draft replaces the tempo, key, four patterns, mute and solo states, timeline and master chain only if you accept it.',
                      '接受草稿后会替换速度、调性、四轨音符、静音与独奏状态、时间线和母带链。试听与导出不会修改工程。',
                    )}
            </small>
          </div>
        )}
      </section>
    </div>
  )
}
