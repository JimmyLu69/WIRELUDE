import { MatchedInsert, type OpenDeck } from './matched.tsx'
import { useEffect, useRef, useState } from 'react'
import { getLanguage, translate } from './i18n.ts'
import { processorNames, type Processor, type Lane } from './production.ts'
import { rooms, dynamics } from './studio-dsp.ts'
import { readRack } from './extensions.ts'
import { download } from './util.ts'
import { york } from './york.ts'
import { rooms as measured, installRoom, yorkImpulse } from './openair.ts'
import { storeSample } from './samples.ts'
import { Equalizer } from './Equalizer.tsx'
import { Minus, ArrowUp, Plus } from 'lucide-react'
export const word = (s: string, cn?: string) => (cn && getLanguage() === 'zh-Hans' ? cn : translate(s))
const names: Record<string, string> = {
  bandComp: 'Three-band compressor',
  grainDelay: 'Grain delay',
  modalBody: 'Modal resonator',
  modalKeys: 'Modal keys',
  djFilter: 'DJ filter',
  studioDrive: 'Studio drive · 4×',
  silicon: 'Silicon diode',
  deHum: 'Hum removal',
  spectralRepair: 'Spectral repair',
  multiband: 'Multiband mastering',
  breathControl: 'Breath control',
  spectralDuck: 'Spectral ducking',
  autoPhase: 'Dynamic phase alignment',
  console: 'Analog console',
  tapDelay: 'Multitap delay',
  irMorph: 'Convolution morph',
  fdn: 'Feedback delay network',
  deRoom: 'De-reverb',
  bandTransient: 'Multiband transient shaper',
  carve: 'Spectral carve',
  valve: 'Tube stage',
  oxide: 'Tape saturation',
  transformer: 'Console transformer',
  tapeDeck: 'Tape transport',
  cabStack: 'Amp & cabinet IR',
  spectralMatch: 'Dynamic spectral match',
  vocalShift: 'Pitch & formant',
  stereoBands: 'Three-band stereo',
  nyBus: 'New York parallel',
  adaptiveNotch: 'Dynamic resonance',
  matchEq: 'Match EQ',
  earlyRoom: 'Early reflections',
  palmMute: 'Palm mute',
  ghost: 'Ghost note',
  pop: 'String pop',
  finger: 'Fingerstyle',
}
export const title = (s: string) => word(names[s] ?? s[0].toUpperCase() + s.slice(1))
export function Numeric({
  name,
  value,
  min = 0,
  max = 1,
  step = 0.01,
  save,
}: {
  name: string
  value: number
  min?: number
  max?: number
  step?: number
  save: (n: number) => void
}) {
  const [draft, set] = useState(String(value))
  useEffect(() => set(String(value)), [value])
  return (
    <label>
      {name}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onBlur={() => {
          const n = step === 1 ? Math.round(Number(draft)) : Number(draft)
          if (!draft || !Number.isFinite(n) || n > max || n < min || n === value) set(String(value))
          else save(n)
        }}
      />
    </label>
  )
}
export function RackTools({
  open,
  run,
  chain,
  measure,
  lanes,
  save,
}: {
  open?: OpenDeck
  run?: (fn: () => Promise<void>) => void
  chain: Processor[]
  measure?: (before: number) => Promise<AudioBuffer>
  lanes: Lane[]
  save: (c: Processor[]) => void
}) {
  const [kind, set] = useState<Processor['kind']>('equalizer')
  const names = [
    '频谱均衡',
    '共振抑制',
    '瞬态塑形',
    '频段侧链',
    '动态饱和',
    '吉他音箱',
    '频谱冻结',
    '自适应混响',
    '相位对齐',
    '压缩',
    '母带',
    '线性相位均衡',
    '图示均衡',
    '动态均衡',
    'FET 压缩',
    '光电压缩',
    'VCA 压缩',
    '变偏压压缩',
    '板式混响',
    '弹簧混响',
    '大厅混响',
    '回声室',
    '泛音混响',
    '磁带饱和',
    '多段失真 · 4×',
    '去齿音',
    '频谱降噪',
    '去爆点',
    '去喷麦',
    '单声部音准',
    '中侧均衡',
    '低频单声道',
    '真峰值与响度',
    '电平微调',
    '硅二极管',
    '电子管',
    '去工频',
    '频谱修复',
    '共振峰',
    '多段母带',
    '呼吸声控制',
    '匹配均衡',
    '房间反射',
    '三段压缩',
    '颗粒延迟',
    'DJ 滤波',
    '模态共鸣',
    '录音室驱动 · 4×',
    '动态共振抑制',
    '频谱闪避',
    '动态相位对齐',
    '模拟调音台',
    '多抽头延迟',
    '卷积空间变形',
    '反馈延迟网络',
    '去混响',
    '多频段瞬态塑形',
    '动态频谱避让',
    '电子管放大',
    '磁带饱和',
    '调音台变压器',
    '磁带传动',
    '音箱与箱体卷积',
    '动态频谱匹配',
    '音高与共振峰',
    '三频段立体声',
    '纽约并行压缩',
  ]
  const caption = (n: Processor['kind']) => word(title(n), names[processorNames.indexOf(n)])
  return (
    <div className="wl-rack">
      <div className="wl-row">
        <select aria-label={word('Effect')} value={kind} onChange={(e) => set(e.target.value as typeof kind)}>
          {processorNames.map((k) => (
            <option key={k} value={k}>
              {caption(k)}
            </option>
          ))}
        </select>
        <button
          onClick={() =>
            save([...chain, { kind, amount: kind === 'phase' || kind === 'truePeak' ? 1 : 0.45 }])
          }
        >
          <Plus size={13} />
          {word('Add')}
        </button>
        {measure && open && run && chain.length > 1 && (
          <MatchedInsert
            key={'all' + JSON.stringify(chain)}
            whole
            index={chain.length}
            {...{ measure, open, run }}
            compensate={
              chain.length < 24 ? (gain) => save([...chain, { kind: 'trim', amount: 1, gain }]) : undefined
            }
          />
        )}
      </div>
      <details>
        <summary>{word('Exchange rack', '交换效果链')}</summary>
        <div className="wl-row">
          <label className="wl-file">
            {word('Import', '导入')}
            <input
              type="file"
              accept=".json"
              hidden
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file)
                  try {
                    if (file.size > 128 * 1024) throw Error('Rack file too large')
                    const r = readRack(JSON.parse(await file.text()))
                    if (r.effects.length + chain.length > 24) throw Error('Maximum 24 effects')
                    if (
                      window.confirm(
                        [r.name, r.author, r.license, r.effects.map((x) => x.kind).join(' → ')].join('\n'),
                      )
                    )
                      save([...chain, ...r.effects])
                  } catch (err) {
                    window.alert(String(err))
                  }
              }}
            />
          </label>
          <button
            disabled={!chain.length}
            onClick={() => {
              const name = window.prompt(word('Name', '名称'))
              if (!name) return
              const author = window.prompt(word('Author', '作者'))
              if (!author) return
              const license = window.prompt(word('License', '使用许可'))
              if (!license) return
              try {
                const data = readRack({ format: 'wirelude-rack/1', name, author, license, effects: chain })
                download(
                  new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
                  name + '.rack.json',
                )
              } catch (error) {
                window.alert(String(error))
              }
            }}
          >
            {word('Export')}
          </button>
        </div>
      </details>
      {chain.map((fx, i) => {
        const change = (fields: Partial<Processor>) =>
          save(chain.map((x, k) => (i === k ? { ...x, ...fields } : x)))
        return (
          <div className="wl-strip" key={i + fx.kind}>
            {fx.kind === 'grainDelay' && (
              <>
                <Numeric
                  name={word('Sync beats', '同步拍数')}
                  min={0}
                  max={8}
                  step={0.125}
                  value={fx.syncBeats ?? 0}
                  save={(v) => change({ syncBeats: v || undefined })}
                />
                <Numeric
                  name={word('Delay') + ' (s)'}
                  value={fx.at ?? 0.235}
                  min={0.01}
                  max={2}
                  step={0.001}
                  save={(at) => change({ at })}
                />
                <Numeric
                  name={word('Feedback')}
                  min={0}
                  max={1}
                  step={0.01}
                  value={fx.depth ?? 0.35}
                  save={(depth) => change({ depth })}
                />
              </>
            )}
            {fx.kind === 'grainDelay' && (
              <>
                <Numeric
                  name={word('Grain pitch', '颗粒音高')}
                  value={fx.grainPitch ?? -7.2}
                  min={-24}
                  max={24}
                  step={0.1}
                  save={(grainPitch) => change({ grainPitch })}
                />
                <Numeric
                  name={word('Density', '密度')}
                  value={fx.density ?? 1}
                  min={0.5}
                  max={4}
                  step={0.1}
                  save={(density) => change({ density })}
                />
                <Numeric
                  name={word('Scatter', '随机度')}
                  value={fx.scatter ?? 0}
                  save={(scatter) => change({ scatter })}
                />
                <Numeric
                  name={word('Shape', '形状')}
                  value={fx.shape ?? 0}
                  save={(shape) => change({ shape })}
                />
                <button aria-pressed={!!fx.freeze} onClick={() => change({ freeze: !fx.freeze })}>
                  {word('Freeze', '冻结')} {fx.freeze ? '●' : '○'}
                </button>
              </>
            )}
            {fx.kind === 'deClick' && (
              <>
                <Numeric
                  name={word('Jump threshold', '跳变阈值')}
                  min={0.01}
                  max={1.8}
                  value={fx.jump ?? 0.06}
                  save={(jump) => change({ jump })}
                />
                <Numeric
                  name={word('Repair (ms)', '修复（毫秒）')}
                  min={0}
                  max={12}
                  step={0.1}
                  value={fx.rampMs ?? 0}
                  save={(v) => change({ rampMs: v || undefined })}
                />
              </>
            )}
            {fx.kind === 'modalBody' && (
              <>
                <select
                  aria-label={word('Body', '共鸣体')}
                  value={fx.body ?? 'keys'}
                  onChange={(e) => change({ body: e.target.value as Processor['body'] })}
                >
                  {['keys', 'plate', 'tube'].map((v, i) => (
                    <option key={v} value={v}>
                      {word(title(v), ['琴键', '板', '管'][i])}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={word('Exciter', '激励方式')}
                  value={fx.exciter ?? 'input'}
                  onChange={(e) => change({ exciter: e.target.value as Processor['exciter'] })}
                >
                  {['input', 'strike', 'bow', 'air'].map((v, i) => (
                    <option key={v} value={v}>
                      {word(title(v), ['输入', '击打', '拉弦', '吹奏'][i])}
                    </option>
                  ))}
                </select>
              </>
            )}
            {['djFilter', 'grainDelay'].includes(fx.kind) && (
              <button
                onClick={() => {
                  const t = window.prompt(
                    word('Step,value pairs (−1 to 1)', '步数,数值（−1 至 1）'),
                    fx.motion?.map((x) => x.step + ',' + x.value).join(' ') ?? '0,0 8,1 16,-1',
                  )
                  if (t == null) return
                  const motion = t.trim()
                    ? t
                        .trim()
                        .split(/\s+/)
                        .map((v) => {
                          const [step, value] = v.split(',').map(Number)
                          return { step, value }
                        })
                    : undefined
                  if (
                    motion &&
                    (motion.length > 256 ||
                      motion.some(
                        (x) =>
                          !Number.isFinite(x.value + x.step) ||
                          Math.abs(x.value) > 1 ||
                          x.step < 0 ||
                          x.step > 16384,
                      ))
                  )
                    return window.alert(word('Invalid point', '控制点无效'))
                  change({ motion })
                }}
              >
                {word('Automation', '自动化')} · {fx.motion?.length ?? 0}
              </button>
            )}
            {fx.kind === 'djFilter' && (
              <>
                <Numeric
                  name={word('Sweep', '扫频')}
                  value={fx.sweep ?? ((fx.gain ?? -1) > 0 ? 1 : -1)}
                  min={-1}
                  max={1}
                  save={(sweep) => change({ sweep })}
                />
                <Numeric
                  name="Q"
                  value={fx.q ?? 0.8}
                  min={0.15}
                  max={18}
                  step={0.05}
                  save={(q) => change({ q })}
                />
              </>
            )}
            {fx.kind === 'djFilter' && (
              <button
                onClick={() => change({ sweep: undefined, gain: (fx.sweep ?? fx.gain ?? -1) > 0 ? -1 : 1 })}
              >
                {(fx.sweep ?? fx.gain ?? -1) > 0 ? 'HP' : 'LP'}
              </button>
            )}
            {['modalBody', 'djFilter'].includes(fx.kind) && (
              <Numeric
                name="Hz"
                value={fx.frequency ?? (fx.kind === 'modalBody' ? 220 : 1200)}
                min={20}
                max={15000}
                step={1}
                save={(frequency) => change({ frequency })}
              />
            )}
            {fx.kind === 'modalBody' && (
              <Numeric
                name="T60 (s)"
                value={fx.decay ?? 0.85}
                min={0.1}
                max={12}
                step={0.05}
                save={(decay) => change({ decay })}
              />
            )}
            {fx.kind === 'studioDrive' && (
              <Numeric
                name="Drive (dB)"
                min={-18}
                max={18}
                step={0.1}
                value={fx.gain ?? 9}
                save={(gain) => change({ gain })}
              />
            )}
            <div className="wl-row">
              <button
                className={fx.bypass ? '' : 'selected'}
                aria-pressed={!fx.bypass}
                onClick={() => change({ bypass: !fx.bypass })}
              >
                {caption(fx.kind)}
              </button>
              {!fx.bypass && measure && open && run && (
                <MatchedInsert
                  compensate={
                    chain.length < 24
                      ? (gain) => save(chain.toSpliced(i + 1, 0, { kind: 'trim', gain, amount: 1 }))
                      : undefined
                  }
                  key={JSON.stringify(chain)}
                  index={i}
                  {...{ measure, open, run }}
                />
              )}
              <button
                title={word('Move up')}
                disabled={!i}
                onClick={() => {
                  const a = chain.slice()
                  a.splice(i, 1)
                  a.splice(i - 1, 0, fx)
                  save(a)
                }}
              >
                <ArrowUp size={13} />
              </button>
              <button title={word('Remove')} onClick={() => save(chain.filter((_, k) => i !== k))}>
                <Minus size={13} />
              </button>
            </div>
            {['equalizer', 'dynamicEq', 'linearEq', 'graphicEq', 'matchEq'].includes(fx.kind) && (
              <Equalizer
                key={JSON.stringify(fx)}
                fx={fx}
                change={change}
                measure={measure ? () => measure(i) : undefined}
                after={measure ? () => measure(i + 1) : undefined}
              />
            )}
            <div className="wl-fields">
              <Numeric name={word('Mix')} value={fx.amount} save={(amount) => change({ amount })} />
              {[
                'equalizer',
                'transient',
                'saturation',
                'amp',
                'master',
                'dynamicEq',
                'linearEq',
                'multidrive',
                'tape',
                'midSide',
                'trim',
                'silicon',
                'tube',
                ...dynamics,
              ].includes(fx.kind) && (
                <Numeric
                  name="dB"
                  min={-18}
                  max={18}
                  value={
                    fx.gain ??
                    (
                      {
                        equalizer: -3,
                        master: 1,
                        linearEq: -3,
                        dynamicEq: -3,
                        midSide: -3,
                        tape: 4,
                        trim: 0,
                        opto: 0,
                        fet: 0,
                        vca: 0,
                        variMu: 0,
                      } as Record<string, number>
                    )[fx.kind] ??
                    6
                  }
                  save={(gain) => change({ gain })}
                />
              )}
              {[
                'equalizer',
                'amp',
                'sidechain',
                'dynamicEq',
                'linearEq',
                'monoBass',
                'deEss',
                'dePlosive',
                'deHum',
                'spectralRepair',
                'breathControl',
                'earlyRoom',
                ...rooms,
              ].includes(fx.kind) && (
                <Numeric
                  name="Hz"
                  min={20}
                  max={18000}
                  step={1}
                  value={
                    fx.frequency ??
                    (
                      {
                        equalizer: 1000,
                        dynamicEq: 1000,
                        linearEq: 1000,
                        deEss: 5100,
                        dePlosive: 125,
                        deHum: 50,
                        spectralRepair: 60,
                        breathControl: 2900,
                        earlyRoom: 6500,
                        spring: 3400,
                        plate: 9200,
                      } as Record<string, number>
                    )[fx.kind] ??
                    (rooms.includes(fx.kind) ? 5500 : 130)
                  }
                  save={(frequency) => change({ frequency })}
                />
              )}
              {fx.kind === 'amp' && (
                <Numeric
                  name={word('Mic angle', '话筒偏轴')}
                  value={fx.mic ?? 0.35}
                  save={(mic) => change({ mic })}
                />
              )}
              {(fx.kind === 'cabStack' || fx.kind === 'amp') && (
                <select
                  value={fx.cabinet ?? 'open'}
                  onChange={(e) => change({ cabinet: e.target.value as Processor['cabinet'] })}
                >
                  {['open', 'closed', 'bright'].map((n) => (
                    <option key={n} value={n}>
                      {title(n)}
                    </option>
                  ))}
                </select>
              )}
              {fx.kind === 'carve' && (
                <>
                  <Numeric
                    name={word('Threshold')}
                    value={fx.threshold ?? -36}
                    min={-70}
                    max={0}
                    save={(threshold) => change({ threshold })}
                  />
                  <Numeric
                    name={word('Attack')}
                    value={fx.attack ?? 6}
                    min={0.1}
                    max={250}
                    save={(attack) => change({ attack })}
                  />
                  <Numeric
                    name={word('Release')}
                    value={fx.release ?? 130}
                    min={1}
                    max={2000}
                    save={(release) => change({ release })}
                  />
                </>
              )}
              {['oxide', 'valve', 'transformer', 'carve'].includes(fx.kind) && (
                <Numeric
                  name={word('Depth')}
                  value={fx.depth ?? (fx.kind === 'carve' ? 0.68 : 0.5)}
                  save={(depth) => change({ depth })}
                />
              )}
              {['valve', 'oxide'].includes(fx.kind) && (
                <Numeric
                  name={word('Bias', '偏磁')}
                  value={fx.shape ?? 0.64}
                  save={(shape) => change({ shape })}
                />
              )}
              {['oxide', 'valve', 'transformer', 'tapeDeck', 'cabStack', 'nyBus'].includes(fx.kind) && (
                <Numeric
                  name={word('Gain') + ' dB'}
                  value={fx.gain ?? 6}
                  min={-18}
                  max={18}
                  save={(gain) => change({ gain })}
                />
              )}
              {['tapeDeck', 'oxide', 'valve', 'transformer'].includes(fx.kind) && (
                <Numeric
                  name={word('Crosstalk', '串音')}
                  value={fx.crosstalk ?? 0}
                  save={(crosstalk) => change({ crosstalk })}
                />
              )}
              {(fx.kind === 'cabStack' || fx.ir || fx.space) && (
                <>
                  <Numeric
                    name={word('Mic distance', '麦克风距离')}
                    value={fx.micDistance ?? 0}
                    save={(micDistance) => change({ micDistance })}
                  />
                  <Numeric
                    name={word('Off axis', '离轴')}
                    value={fx.micAngle ?? 0}
                    save={(micAngle) => change({ micAngle })}
                  />
                </>
              )}
              {['tapeDeck', 'vocalShift'].includes(fx.kind) && (
                <Numeric
                  name={fx.kind === 'tapeDeck' ? word('Bias', '偏磁') : word('Formant', '共振峰')}
                  value={fx.shape ?? 0.54}
                  save={(shape) => change({ shape })}
                />
              )}
              {['tapeDeck', 'vocalShift', 'cabStack', 'spectralMatch'].includes(fx.kind) && (
                <Numeric
                  name={fx.kind === 'tapeDeck' ? word('Wow & flutter', '抖晃') : word('Depth')}
                  value={fx.depth ?? (fx.kind === 'spectralMatch' ? 0.65 : 0.45)}
                  save={(depth) => change({ depth })}
                />
              )}
              {fx.kind === 'vocalShift' && (
                <Numeric
                  name={word('Pitch')}
                  value={fx.shift ?? 2}
                  min={-12}
                  max={12}
                  save={(shift) => change({ shift })}
                />
              )}
              {fx.kind === 'nyBus' && (
                <>
                  <Numeric
                    name={word('Threshold')}
                    value={fx.threshold ?? -24}
                    min={-70}
                    max={0}
                    save={(threshold) => change({ threshold })}
                  />
                  <Numeric
                    name={word('Ratio')}
                    value={fx.ratio ?? 8}
                    min={1}
                    max={30}
                    save={(ratio) => change({ ratio })}
                  />
                </>
              )}
              {['stereoBands', 'spectralMatch'].includes(fx.kind) &&
                (fx.kind === 'stereoBands'
                  ? ['Low', 'Mid', 'High']
                  : ['45', '92', '180', '380', '790', '1800', '4500', '10000']
                ).map((band, j) => {
                  const bands =
                    fx.bands?.slice() ??
                    (fx.kind === 'stereoBands'
                      ? [-10, 1, 4, 0, 0, 0, 0, 0]
                      : fx.key
                        ? Array(8).fill(0)
                        : [2, 1, -2, -1, 0, 1, 2, 1])
                  return (
                    <Numeric
                      key={j}
                      name={word(band) + ' dB'}
                      min={-18}
                      max={18}
                      value={bands[j]}
                      save={(v) => {
                        bands[j] = v
                        change({ bands })
                      }}
                    />
                  )
                })}
              {fx.kind === 'console' && (
                <>
                  <Numeric
                    name={word('Gain') + ' dB'}
                    min={-12}
                    max={18}
                    value={fx.gain ?? 6}
                    save={(gain) => change({ gain })}
                  />
                  <Numeric
                    name={word('Crosstalk', '串音')}
                    value={fx.width ?? 0.22}
                    save={(width) => change({ width })}
                  />
                </>
              )}
              {fx.kind === 'autoPhase' && (
                <Numeric
                  name="± ms"
                  min={0.1}
                  max={2.5}
                  value={fx.delay ?? 2}
                  save={(delay) => change({ delay })}
                />
              )}
              {fx.kind === 'tapDelay' && (
                <Numeric
                  name={word('Delay') + ' (s)'}
                  min={0.01}
                  max={2}
                  value={fx.at ?? 0.18}
                  save={(at) => change({ at })}
                />
              )}
              {fx.kind === 'fdn' && (
                <>
                  <Numeric
                    name="RT60"
                    min={0.1}
                    max={12}
                    value={fx.decay ?? 2.4}
                    save={(decay) => change({ decay })}
                  />
                  <Numeric
                    name="Hz"
                    min={80}
                    max={18000}
                    value={fx.frequency ?? 6300}
                    save={(frequency) => change({ frequency })}
                  />
                </>
              )}
              {['spectralDuck', 'deRoom', 'tapDelay', 'irMorph'].includes(fx.kind) && (
                <Numeric
                  name={
                    fx.kind === 'irMorph'
                      ? word('Room morph', '空间过渡')
                      : fx.kind === 'tapDelay'
                        ? word('Feedback')
                        : word('Depth')
                  }
                  value={fx.depth ?? (fx.kind === 'irMorph' ? 0.5 : fx.kind === 'tapDelay' ? 0.35 : 0.7)}
                  save={(depth) => change({ depth })}
                />
              )}
              {fx.kind === 'bandTransient' &&
                ['Low', 'Mid', 'High'].map((name, j) => (
                  <Numeric
                    key={name}
                    name={word(name) + ' dB'}
                    min={-18}
                    max={18}
                    value={fx.bands?.[j] ?? [3, 5, 2][j]}
                    save={(n) => {
                      const bands = fx.bands?.slice() ?? [3, 5, 2, 0, 0, 0, 0, 0]
                      bands[j] = n
                      change({ bands })
                    }}
                  />
                ))}
              {fx.kind === 'adaptiveNotch' && (
                <>
                  <Numeric
                    name={word('Frequency')}
                    min={20}
                    max={18000}
                    value={fx.frequency ?? 1200}
                    save={(frequency) => change({ frequency })}
                  />
                  <Numeric name="Q" min={2} max={18} value={fx.q ?? 6} save={(q) => change({ q })} />
                  <Numeric
                    name={word('Threshold')}
                    min={-70}
                    max={0}
                    value={fx.threshold ?? -38}
                    save={(threshold) => change({ threshold })}
                  />
                  <Numeric
                    name={word('Attack')}
                    min={0.1}
                    max={250}
                    value={fx.attack ?? 8}
                    save={(attack) => change({ attack })}
                  />
                  <Numeric
                    name={word('Release')}
                    min={1}
                    max={2000}
                    value={fx.release ?? 120}
                    save={(release) => change({ release })}
                  />
                </>
              )}
              {['linearEq', 'equalizer', 'dynamicEq'].includes(fx.kind) && (
                <Numeric
                  name="Q"
                  min={0.15}
                  max={18}
                  value={fx.q ?? (fx.kind === 'linearEq' ? 1 : 0.85)}
                  save={(q) => change({ q })}
                />
              )}
              {['graphicEq', 'matchEq'].includes(fx.kind) &&
                [63, 125, 250, 500, 1000, 2000, 4000, 8000].map((hz, k) => {
                  const bands =
                    fx.bands ??
                    (fx.kind === 'matchEq' ? [0, 1, 2, -1, 0, 1, -1, -2] : [0, 0, -3, 0, 0, 0, 0, 0])
                  return (
                    <Numeric
                      key={k}
                      name={hz + ' Hz'}
                      min={-18}
                      max={18}
                      value={bands[k]}
                      save={(v) => change({ bands: bands.with(k, v) })}
                    />
                  )
                })}
              {(rooms.includes(fx.kind) || fx.kind === 'earlyRoom') && (
                <Numeric
                  name="T60 (s)"
                  min={0.1}
                  max={12}
                  value={fx.decay ?? (fx.kind === 'plate' ? 1.8 : fx.kind === 'spring' ? 1.2 : 2.7)}
                  save={(decay) => change({ decay })}
                />
              )}
              {(rooms.includes(fx.kind) ||
                fx.kind === 'cabStack' ||
                fx.kind === 'amp' ||
                fx.kind === 'earlyRoom') &&
                !fx.ir && (
                  <label>
                    {word('Room')}
                    <select
                      value={fx.space ?? ''}
                      onChange={(e) => change({ space: (e.target.value as Processor['space']) || undefined })}
                    >
                      <option value="">{word('None')}</option>
                      {['booth', 'studio', 'gallery', 'chamber', 'hall', 'chapel'].map((k, j) => (
                        <option value={k} key={k}>
                          {word(
                            k[0].toUpperCase() + k.slice(1),
                            ['录音棚', '工作室', '展厅', '室内乐厅', '音乐厅', '礼拜堂'][j],
                          )}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              {(rooms.includes(fx.kind) ||
                fx.kind === 'cabStack' ||
                fx.kind === 'amp' ||
                fx.kind === 'earlyRoom') && (
                <label>
                  {word('Impulse response', '脉冲响应')}
                  {!fx.ir && (
                    <select
                      aria-label="OpenAIR"
                      value=""
                      onChange={async (e) => {
                        const el = e.currentTarget
                        if (el.value === '') return
                        const i = +el.value
                        el.disabled = true
                        try {
                          const id = await installRoom(i)
                          if (el.isConnected) change({ ir: id, space: undefined })
                        } catch (error) {
                          window.alert(String(error))
                        } finally {
                          el.disabled = false
                        }
                      }}
                    >
                      <option value="" disabled>
                        OpenAIR · CC BY 4.0 ↓
                      </option>
                      {measured.map(([name, credit], i) => (
                        <option key={name} value={i} title={credit}>
                          {name}
                        </option>
                      ))}
                    </select>
                  )}
                  {!fx.ir && (
                    <details>
                      <summary>OpenAIR · York</summary>
                      {york.map((r, i) => (
                        <div key={r.name} className="wl-row">
                          <a href={r.url} target="_blank" rel="noreferrer">
                            {r.name} ↗
                          </a>
                          {location.protocol !== 'file:' && (
                            <button
                              onClick={async () => {
                                try {
                                  change({ ir: await yorkImpulse(i), space: undefined })
                                } catch (e) {
                                  window.alert(String(e))
                                }
                              }}
                            >
                              {word('Load', '载入')}
                            </button>
                          )}
                        </div>
                      ))}
                    </details>
                  )}
                  {fx.ir ? (
                    <button onClick={() => change({ ir: undefined })}>{word('Remove')}</button>
                  ) : (
                    <input
                      type="file"
                      accept="audio/*"
                      onChange={async (e) => {
                        const f = e.currentTarget.files?.[0]
                        if (f)
                          try {
                            const ix = york.findIndex((r) => r.url.endsWith('/' + f.name))
                            change({
                              ir: ix < 0 ? await storeSample(f.name, f) : await yorkImpulse(ix, f),
                              space: undefined,
                            })
                          } catch (error) {
                            window.alert(String(error))
                          }
                      }}
                    />
                  )}
                </label>
              )}
              {[
                'dePlosive',
                'deEss',
                'denoise',
                'multiband',
                'sidechain',
                'compressor',
                'bandComp',
                'breathControl',
                'dynamicEq',
                ...dynamics,
              ].includes(fx.kind) && (
                <Numeric
                  name={word('Threshold')}
                  min={-70}
                  max={0}
                  value={
                    fx.threshold ??
                    (fx.kind === 'compressor'
                      ? (fx.gain ?? -15)
                      : fx.kind === 'multiband'
                        ? -20
                        : fx.kind === 'sidechain'
                          ? -32
                          : fx.kind === 'denoise'
                            ? -52
                            : dynamics.includes(fx.kind) || fx.kind === 'dynamicEq'
                              ? -18
                              : -24)
                  }
                  save={(threshold) => change({ threshold })}
                />
              )}
              {(dynamics.includes(fx.kind) ||
                ['multiband', 'bandComp', 'compressor', 'dynamicEq', 'sidechain'].includes(fx.kind)) && (
                <>
                  <Numeric
                    name={word('Attack')}
                    min={0.1}
                    max={250}
                    value={
                      fx.attack ??
                      [0.36, 13, 4, 25][dynamics.indexOf(fx.kind)] ??
                      (fx.kind === 'multiband' ? 8 : 3)
                    }
                    save={(attack) => change({ attack })}
                  />
                  <Numeric
                    name={word('Release')}
                    min={1}
                    max={2000}
                    value={
                      fx.release ??
                      [65, 420, 105, 275][dynamics.indexOf(fx.kind)] ??
                      (fx.kind === 'multiband' ? 150 : 98)
                    }
                    save={(release) => change({ release })}
                  />
                  <Numeric
                    name={word('Ratio')}
                    min={1}
                    max={30}
                    value={
                      fx.ratio ??
                      [8, 3, 4, 2][dynamics.indexOf(fx.kind)] ??
                      (fx.kind === 'multiband' ? 2.2 : 4)
                    }
                    save={(ratio) => change({ ratio })}
                  />
                </>
              )}
              {(fx.kind === 'truePeak' || fx.kind === 'multiband') && (
                <>
                  <Numeric
                    name="LUFS"
                    min={-36}
                    max={-6}
                    value={fx.target ?? -16}
                    save={(target) => change({ target })}
                  />
                  <Numeric
                    name="dBTP"
                    min={-18}
                    max={0}
                    value={fx.ceiling ?? -1.2}
                    save={(ceiling) => change({ ceiling })}
                  />
                </>
              )}
              {fx.kind === 'formant' && (
                <Numeric
                  name={word('Semitones', '半音')}
                  value={fx.shift ?? 3}
                  min={-12}
                  max={12}
                  step={0.1}
                  save={(shift) => change({ shift })}
                />
              )}
              {fx.kind === 'spectralRepair' && (
                <>
                  <Numeric
                    name={word('High', '上限') + ' Hz'}
                    min={30}
                    max={22000}
                    value={fx.high ?? 2000}
                    save={(high) => change({ high })}
                  />
                  <Numeric
                    name={word('Start') + ' (s)'}
                    max={600}
                    value={fx.at ?? 0}
                    save={(at) => change({ at })}
                  />
                  <Numeric
                    name={word('End') + ' (s)'}
                    max={1200}
                    value={fx.end ?? 1200}
                    save={(end) => change({ end })}
                  />
                </>
              )}
              {fx.kind === 'earlyRoom' && (
                <>
                  <Numeric
                    name={word('Width', '宽度')}
                    value={fx.width ?? 0.4}
                    save={(width) => change({ width })}
                  />
                  <Numeric
                    name={word('Depth', '深度')}
                    value={fx.depth ?? 0.5}
                    save={(depth) => change({ depth })}
                  />
                  <Numeric
                    name={word('Height', '高度')}
                    value={fx.height ?? 0.42}
                    save={(height) => change({ height })}
                  />
                  <Numeric
                    name={word('Position', '位置')}
                    value={fx.mic ?? 0.31}
                    save={(mic) => change({ mic })}
                  />
                </>
              )}
              {fx.kind === 'freeze' && (
                <Numeric
                  name={word('Hold at (s)', '冻结秒数')}
                  value={fx.at ?? 0.1}
                  max={300}
                  save={(at) => change({ at })}
                />
              )}
              {[
                'sidechain',
                'phase',
                'autoPhase',
                'carve',
                'spectralDuck',
                'spectralMatch',
                'compressor',
                'dynamicEq',
                'bandComp',
                ...dynamics,
              ].includes(fx.kind) && (
                <select
                  aria-label={word('Sidechain')}
                  value={fx.key ?? ''}
                  onChange={(e) =>
                    change({ key: e.target.value || undefined, delay: undefined, invert: undefined })
                  }
                >
                  <option value="">{word('Self', '自身')}</option>
                  {lanes.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              )}
              {fx.kind === 'phase' && !fx.key && (
                <>
                  <Numeric
                    name="ms"
                    value={fx.delay ?? 0}
                    min={-50}
                    max={50}
                    save={(delay) => change({ delay })}
                  />
                  <button onClick={() => change({ invert: !fx.invert })}>{fx.invert ? '− Ø' : '+ Ø'}</button>
                </>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
export function TakeRecorder({ done, fail }: { done: (b: Blob) => void; fail: (s: string) => void }) {
  const active = useRef<MediaRecorder | null>(null)
  const [recording, set] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      active.current?.stream.getTracks().forEach((t) => t.stop())
    }
  }, [])
  return (
    <button
      className={recording ? 'danger' : ''}
      onClick={async () => {
        if (active.current) {
          active.current.stop()
          return
        }
        let stream: MediaStream | undefined
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, autoGainControl: false, noiseSuppression: false },
          })
          if (!mounted.current || active.current) {
            stream.getTracks().forEach((t) => t.stop())
            return
          }
          const rec = new MediaRecorder(stream),
            parts: Blob[] = []
          rec.ondataavailable = (e) => parts.push(e.data)
          rec.onstop = () => {
            rec.stream.getTracks().forEach((t) => t.stop())
            active.current = null
            if (mounted.current) {
              set(false)
              done(new Blob(parts, { type: rec.mimeType }))
            }
          }
          rec.start()
          active.current = rec
          set(true)
        } catch (e) {
          stream?.getTracks().forEach((t) => t.stop())
          fail(String(e))
        }
      }}
    >
      {recording ? word('Stop recording') : word('Record take', '录一遍')}
    </button>
  )
}
