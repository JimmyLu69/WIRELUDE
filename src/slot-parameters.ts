import type { Processor } from './production.ts'
type Param =
  'gain' | 'frequency' | 'q' | 'threshold' | 'ratio' | 'attack' | 'release' | 'decay' | 'at' | 'depth'
export type Settings = Partial<Record<Param, number>>
const dynamics = ['compressor', 'sidechain', 'dynamicEq', 'fet', 'opto', 'vca', 'variMu']
const eq = ['equalizer', 'dynamicEq', 'linearEq']
const available: Record<Param, string[]> = {
  gain: eq,
  frequency: [...eq, 'fdn', 'deEss', 'adaptiveNotch'],
  q: eq,
  threshold: [...dynamics, 'bandComp', 'deEss', 'carve', 'nyBus'],
  ratio: [...dynamics, 'bandComp'],
  attack: dynamics,
  release: dynamics,
  at: ['tapDelay'],
  depth: ['tapDelay', 'carve', 'irMorph'],
  decay: ['fdn'],
}
export function sameSettings(a?: Settings, b?: Settings) {
  const keys = (o?: Settings) => Object.entries(o ?? {}).sort(([x], [y]) => x.localeCompare(y))
  return JSON.stringify(keys(a)) === JSON.stringify(keys(b))
}
export function compatible(f: Processor, settings: Settings) {
  return (
    Object.keys(settings).length > 0 &&
    Object.keys(settings).every((k) => available[k as Param].includes(f.kind))
  )
}
const units = {
  gain: 'dB',
  frequency: 'Hz',
  q: '',
  threshold: 'dB',
  ratio: ':1',
  attack: 'ms',
  release: 'ms',
  at: 's',
  decay: 's',
  depth: '',
}
export function parametersText(params: Settings) {
  return Object.entries(params)
    .map(([k, v]) => k + ' ' + v + units[k as Param])
    .join(' · ')
}
export function parseSettings(text: string) {
  const settings: Settings = {}
  const specs: [Param, string, string, number, number][] = [
    ['gain', 'gain|增益', 'db|分贝', -18, 18],
    ['threshold', 'threshold|阈值|閾值', 'db|分贝', -70, 0],
    ['attack', 'attack|起音', 'ms|毫秒|s|秒', 0.1, 250],
    ['release', 'release|释放|釋放', 'ms|毫秒|s|秒', 1, 2000],
    ['frequency', 'frequency|freq|频率|頻率|中心频率', 'khz|hz|千赫兹|赫兹', 20, 18000],
    ['q', '\\bq(?:值)?|品质因数', '', 0.15, 18],
    ['ratio', 'ratio|压缩比', '(?:[:：]\\s*\\d+(?:\\.\\d+)?)?', 1, 30],
    ['at', 'delay time|delay|延迟时间|延迟', 'ms|毫秒|s|秒', 0.001, 2],
    ['decay', 'decay|衰减时间', 'ms|毫秒|s|秒', 0.1, 12],
    ['depth', 'depth|深度|feedback|反馈', '%', 0, 1],
  ]
  for (const [field, pattern, unit, min, max] of specs) {
    const name = '(?:' + pattern + ')\\s*(?:(?:to|at|设为|调到|设置为|为)\\s*)?(?:[:：=]\\s*)?'
    const number = '[+\\-−]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)'
    const mentioned = [...text.matchAll(new RegExp(name + '(?=' + number + ')', 'gi'))]
    if (!mentioned.length) {
      if (new RegExp('(?:' + pattern + ')\\s*[:：=]', 'i').test(text))
        throw Error('Missing ' + field + ' value')
      continue
    }
    const hits = [...text.matchAll(new RegExp(name + '(' + number + ')\\s*(' + unit + ')', 'gi'))]
    if (mentioned.length !== 1 || hits.length !== 1)
      throw Error('Specify one ' + field + ' value' + (units[field] ? ' in ' + units[field] : ''))
    const [_, raw, u] = hits[0]
    const rest = text.slice(hits[0].index! + hits[0][0].length)
    if (
      /^\.\d/.test(rest) ||
      (field === 'ratio' && /^\s*[:：]/.test(rest)) ||
      (/^[a-z%]/i.test(rest) && !/\s$/.test(hits[0][0]))
    )
      throw Error('Invalid ' + field + ' unit')
    const n =
      Number(raw.replace('−', '-')) *
      (field === 'ratio' && u
        ? 1 / Number(u.slice(1).trim())
        : /^(attack|release)$/.test(field) && /^(s|秒)$/i.test(u)
          ? 1000
          : 1) *
      (/^(?:k|千)/i.test(u)
        ? 1000
        : /^(?:at|decay)$/.test(field) && /ms|毫秒/i.test(u)
          ? 0.001
          : u === '%'
            ? 0.01
            : 1)
    if (!Number.isFinite(n) || n < min || n > max)
      throw Error('Choose one valid ' + field + ' value in ' + units[field])
    settings[field] = n
  }
  return Object.keys(settings).length ? settings : undefined
}
