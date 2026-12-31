import { useEffect, useRef, useState } from 'react'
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
import { applyEdits } from './core.ts'
import { demoProject } from './demo.ts'
import { exportWav } from './audio.ts'
import { renderSong } from './song-render.ts'
import { word as w } from './StudioTools.tsx'
import { download } from './util.ts'
import {
  automatic,
  blendReferences,
  describeReference,
  fileLimit,
  maxSources,
  tempo,
  type Style,
  type Sources,
  type Reference,
} from './reference-style.ts'
import { directions, referenceSketch } from './reference-sketch.ts'
import type { Edit, Project } from './types.ts'
import './reference-studio.css'

type Props = {
  p: Project
  draft: boolean
  busy: boolean
  aud: boolean
  visible: boolean
  idle: () => void
  stage: (edits: Edit[], label: string) => Promise<void>
  listen: (buf: AudioBuffer, done: () => void) => void
  run: (job: () => Promise<void>) => void
}
const letter = (i: number) => 'ABCDEF'[i]
type Sketch = ReturnType<typeof referenceSketch>
const instruments: Record<string, [string, string]> = {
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
function Pattern({ notes }: Pick<Sketch, 'notes'>) {
  return (
    <svg className="ref-pattern" viewBox="0 0 256 62" preserveAspectRatio="none" aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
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

export function ReferenceStudio({ p, draft, busy, aud, visible, idle, stage, listen, run }: Props) {
  const [refs, setRefs] = useState<Reference[]>([])
  const [pins, pin] = useState<Sources>(automatic)
  const [offset, override] = useState<number>()
  const [errors, setErrors] = useState<string[]>([])
  const [loading, loadingFile] = useState('')
  const [hover, setHover] = useState(false)
  const [sketches, show] = useState<Sketch[]>([])
  const [listening, mark] = useState<number>()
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
    }
  }, [])
  useEffect(() => {
    if (!aud) mark(undefined)
  }, [aud])
  const locked = p.tracks.some((t) => t.locked) || p.production?.timeline?.lanes.some((l) => l.locked)
  const unavailable = draft || !!locked
  const style =
    refs.length && (refs.some((r) => r.weight > 0) || Object.values(pins).every(Boolean))
      ? blendReferences(refs, pins)
      : null
  const [bars, lengthen] = useState<8 | 16 | 32>(8)
  const bpm = offset ?? (style ? tempo(style) : 100)
  const titles = [w('Balanced', '均衡'), w('Stripped back', '留白'), w('More drive', '推进')]
  function reset() {
    if (aud && listening !== undefined) idle()
    show([])
  }
  function upload(files: File[]) {
    if (!files.length || busy) return
    run(async () => {
      const problems: string[] = []
      let accepted = refs
      setErrors([])
      try {
        for (const file of files) {
          if (!alive.current) return
          if (accepted.length >= maxSources) {
            problems.push(w('Use up to six tracks at once.', '一次最多分析 6 首参考曲。'))
            break
          }
          loadingFile(file.name)
          try {
            if (file.size > fileLimit) throw Error('large')
            const context = new OfflineAudioContext(2, 1, 24000)
            const audio = await context.decodeAudioData(await file.arrayBuffer())
            if (!alive.current) return
            const profile = describeReference(audio)
            const item = { ...profile, id: crypto.randomUUID(), weight: 50, name: file.name }
            accepted = [...accepted, item]
            reset()
            setRefs(accepted)
            override(undefined)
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
  function remove(id: string) {
    reset()
    const remaining = refs.filter((r) => r.id !== id)
    setRefs(remaining.length === 1 ? [{ ...remaining[0], weight: 50 }] : remaining)
    pin({
      groove: pins.groove === id ? '' : pins.groove,
      tone: pins.tone === id ? '' : pins.tone,
      mood: pins.mood === id ? '' : pins.mood,
    })
    override(undefined)
    setErrors([])
  }
  function generate() {
    if (!style) return
    reset()
    const seed = crypto.getRandomValues(new Uint32Array(1))[0]
    show(directions.map((d) => referenceSketch({ ...style, bpm }, seed, d, bars)))
  }
  const preview = (s: Sketch) => applyEdits(unavailable ? demoProject() : p, s.edits)
  const sourceNames = { groove: w('Groove', '律动'), tone: w('Instruments', '配器'), mood: w('Mood', '情绪') }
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
              accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.aac"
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
                  <small>
                    {Math.floor(r.seconds / 60)}:{String(Math.floor(r.seconds % 60)).padStart(2, '0')}
                  </small>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={w('Remove', '移除') + ' ' + r.name}
                    onClick={() => remove(r.id)}
                  >
                    <X size={14} />
                  </button>
                </div>
                <div className="ref-row">
                  <Wave levels={r.levels} />
                  {refs.length > 1 && (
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
                          override(undefined)
                        }}
                      />
                      <output>{r.weight}</output>
                    </label>
                  )}
                </div>
                <div className="ref-tags">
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
                    : w('Drop audio here or choose files', '把音频拖到这里，或点击选择文件')}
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
                  {(Object.keys(sourceNames) as (keyof Sources)[]).map((k) => (
                    <label key={k}>
                      {sourceNames[k]}
                      <select
                        value={pins[k]}
                        disabled={busy}
                        aria-label={sourceNames[k]}
                        onChange={(e) => {
                          reset()
                          pin({ ...pins, [k]: e.currentTarget.value })
                          if (k === 'groove') override(undefined)
                        }}
                      >
                        <option value="">{w('Auto blend', '自动混合')}</option>
                        {refs.map((r, i) => (
                          <option value={r.id} key={r.id}>
                            {letter(i)} · {r.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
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
                      max="180"
                      value={bpm}
                      onChange={(e) => {
                        reset()
                        override(+e.target.value)
                      }}
                    />
                    <output>{bpm} BPM</output>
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
                  <div className="ref-row">
                    <label htmlFor="ref-bars">{w('Length', '长度')}</label>
                    <select
                      id="ref-bars"
                      disabled={busy}
                      value={bars}
                      onChange={(e) => {
                        reset()
                        lengthen(Number(e.target.value) as 8 | 16 | 32)
                      }}
                    >
                      {[8, 16, 32].map((n) => (
                        <option key={n} value={n}>
                          {n} {w('bars', '小节')}
                        </option>
                      ))}
                    </select>
                    <small>
                      {bars === 8
                        ? w('Theme', '主题')
                        : bars === 16
                          ? w('Theme + variation', '主题与变奏')
                          : w('Theme · variation · bridge · return', '主题 · 变奏 · 桥段 · 再现')}
                    </small>
                  </div>
                  {!style.bpm && offset == null && (
                    <small>
                      {w(
                        'No clear beat. Try this suggested tempo or adjust it.',
                        '未检测到稳定节拍，已给出建议速度，可自行调整。',
                      )}
                    </small>
                  )}
                  <button className="primary ref-create" disabled={busy} onClick={generate}>
                    {sketches.length ? <RefreshCw size={15} /> : <ArrowRight size={15} />}
                    {sketches.length
                      ? w('Try three more', '再来三版')
                      : w('Create three sketches', '生成三版配乐')}
                  </button>
                </>
              ) : (
                <small role="alert">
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
              {w('Three takes', '三版试听')}{' '}
              <small>
                {bars} {w('bars · 4 editable tracks', '小节 · 4 条可编辑音轨')}
              </small>
            </h4>
            <div className="ref-grid">
              {sketches.map((s, i) => {
                const playing = listening === i && aud
                return (
                  <div className={'ref-take' + (playing ? ' is-playing' : '')} key={s.direction}>
                    <div className="ref-row">
                      <strong>{titles[i]}</strong>
                      <small>
                        {s.bpm} BPM · {s.key.split(' ')[0]}{' '}
                        {s.key.endsWith('minor') ? w('minor', '小调') : w('major', '大调')}
                      </small>
                    </div>
                    <Pattern notes={s.notes} />
                    <small>{s.instruments.map((id) => w(...instruments[id])).join(' · ')}</small>
                    <div className="ref-actions">
                      <button
                        disabled={busy}
                        aria-label={(playing ? w('Stop', '停止') : w('Listen', '试听')) + ' ' + titles[i]}
                        onClick={() => {
                          if (playing) {
                            idle()
                            return
                          }
                          run(async () => {
                            if (aud) idle()
                            const audio = await renderSong(preview(s))
                            if (!alive.current || !active.current) return
                            listen(audio, () => mark(undefined))
                            mark(i)
                          })
                        }}
                      >
                        {playing ? <Square size={13} /> : <Play size={13} />}
                        {playing ? w('Stop', '停止') : w('Listen', '试听')}
                      </button>
                      <button
                        disabled={busy}
                        title={w('Export WAV', '导出 WAV')}
                        aria-label={'WAV ' + titles[i]}
                        onClick={() =>
                          run(async () =>
                            download(await exportWav(preview(s)), 'WIRELUDE-' + s.direction + '.wav'),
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
