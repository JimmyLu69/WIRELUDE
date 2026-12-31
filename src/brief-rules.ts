import type { Project, TrackId } from './types.ts'
import type { Passage } from './passage.ts'
import type { Lane, MixMove } from './production.ts'

const concrete: [RegExp, string[]][] = [
  [/钢琴|鋼琴|\bpiano\b/i, ['piano', 'feltkeys', 'modalKeys']],
  [/大提琴|\bcello\b/i, ['cello']],
  [/小提琴|\bviolin\b/i, ['violin']],
  [/吉他|\bguitar\b/i, ['guitar', 'archtop']],
  [/长笛|\bflute\b/i, ['pipe', 'winds']],
  [/双簧管|\boboe\b/i, ['oboe']],
  [/单簧管|\bclarinet\b/i, ['clarinet']],
  [/竹笛|笛子|\bdizi\b/i, ['dizi']],
  [/古琴|\bguqin\b/i, ['guqin']],
  [/琵琶|\bpipa\b/i, ['pipa']],
  [/古筝|\bguzheng\b/i, ['guzheng']],
  [/二胡|\berhu\b/i, ['erhu']],
  [/小号|\btrumpet\b/i, ['trumpet']],
  [/竖琴|\bharp\b/i, ['harp']],
  [
    /萨克斯|人声|\b(?:sax(?:ophone)?|vocals?|voice|organ|viola|tuba|mandolin|ukulele|accordion|trombone|choir)\b/i,
    [],
  ],
]
export function partFor(l: Lane): TrackId {
  if (l.from) return l.from
  if (['drums', 'rustykit', 'membrane', 'drumRoom'].includes(l.source)) return 'drums'
  if (['bass', 'doubleBass', 'electricBass', 'pickedbass'].includes(l.source)) return 'bass'
  if (['strings', 'pad', 'choir'].includes(l.source)) return 'pad'
  return 'lead'
}
export function namedTarget(p: Project, s: string) {
  const chosen = s.match(/@\[([^\]]+)\]/)
  if (chosen) {
    const lane = p.production?.timeline?.lanes.find(
      (l) => l.id === chosen[1] && l.source !== 'group' && l.source !== 'mix',
    )
    if (!lane) throw Error('Unknown lane')
    return lane
  }
  const matches = concrete.filter(([re]) => re.test(s))
  const lanes = p.production?.timeline?.lanes ?? []
  const named = lanes.filter(
    (l) =>
      l.name.length > 1 &&
      s.toLowerCase().includes(l.name.toLowerCase()) &&
      !['bass', 'drums', 'lead', 'pad'].includes(l.name.toLowerCase()),
  )
  if (!matches.length && !named.length) return
  const selected = lanes.filter(
    (l) =>
      l.source !== 'group' &&
      l.source !== 'mix' &&
      (!named.length || named.includes(l)) &&
      (!matches.length || matches.some(([, ids]) => ids.includes(l.source))),
  )
  if (matches.length > 1 || selected.length !== 1)
    throw Error(
      'Choose one matching instrument lane. ' +
        (selected.length ? selected : lanes.filter((l) => l.source !== 'mix' && l.source !== 'group'))
          .slice(0, 16)
          .map((l) => l.name + ' @[' + l.id + ']')
          .join(' / '),
    )
  return selected[0]
}
export function normalizeBrief(text: string, bars: number) {
  const after = (_: string, n: string) => {
    if (+n < 1 || +n >= bars) throw Error('Choose a bar before the end')
    return ' 第' + (+n + 1) + '到第' + bars + '小节 '
  }
  return text
    .replace(/\bafter\s+(?:the\s+)?bar\s+(\d+)\b/gi, after)
    .replace(/第\s*(\d+)\s*小[节節]\s*(?:之[后後]|过后)/g, after)
    .replace(
      /\bexcept(?: for)?\s+((?:bars?\s+)[\d]+(?:\s*(?:-|to|through|and)\s*(?:bars?\s+)?\d+)?)\b/gi,
      ',protect $1,',
    )
    .replace(
      /除(?:了|去)?\s*(第\s*[\d一二三四五六七八九十两]+\s*(?:(?:至|到|-)\s*第?[\d一二三四五六七八九十两]+\s*)?小[节節])\s*(?:以?外|以?除外)?/g,
      ',保护$1,',
    )
    .replace(
      /(denser|sparser|busier|fewer hits|more hits|quieter|louder)\s+and\s+(?=(?:make\s+)?(?:the\s+)?(?:kick|snare|hi[- ]?hats?|drums?|lead|bass|pads?)\b)/gi,
      '$1, ',
    )
    .replace(
      /(密一点|稀一点|更密|更稀|加密|精简|渐密)\s*(?:同时|并且|和|而|并)\s*(?=底鼓|军鼓|踩镲|开镲|闭镲|贝斯)/g,
      '$1,',
    )
    .replace(
      /((?:starting at|from)\s+bar\s+\d+|第\s*[\d一二三四五六七八九十两]+\s*小节(?:起|开始))\s*[,，]\s*/gi,
      '$1 ',
    )
}
const amountOnly =
  /^(?:(?:降低|调低|提高|减少|压低|调高|增加|lower|raise|reduce|increase|turn down|turn up|boost|by)(?:\s+by)?\s*)?[+\-−]?\s*\d+(?:\.\d+)?\s*(?:db|分贝|分貝)[。.]?$/i
export function bindClauses(clauses: string[]) {
  const items: string[] = []
  for (const s of clauses) {
    const prev = items.at(-1)
    if (
      prev &&
      amountOnly.test(s) &&
      !/(?:db|分贝|不要|别|保留|保护|keep|leave|do not|don't|protect|denser|sparser|密|稀)/i.test(prev)
    )
      items[items.length - 1] += ' ' + s
    else items.push(s)
  }
  return items
}
export function mixRequest(s: string): Passage['mixer'] {
  const level = s.match(/(\d+(?:\.\d+)?)\s*%/)
  const amount = Number(level?.[1] ?? 0) / 100
  if (amount > 1) throw Error('Use 0–100%')
  const slot = s.match(/(?:插槽|效果器|\b(?:slot|insert))\s*#?\s*(\d+)/i)
  if (slot) {
    if (
      !level ||
      +slot[1] < 1 ||
      +slot[1] > 24 ||
      /\b(?:gain|pan|frequency|threshold)\b|增益|声像|阈值|频率/i.test(s)
    )
      throw Error('Specify one insert number and its wet amount, e.g. slot 2 wet 35%')
    return { kind: 'insert', slot: Number(slot[1]) - 1, amount }
  }
  if (
    /(?:\b(?:wet|send|insert|slot)\b|发送|湿声|插槽)/i.test(s) &&
    !/混响|混響|\breverb\b|延迟|延遲|\bdelay\b/i.test(s)
  )
    throw Error('Name an existing slot number or reverb/delay')
  const kinds: MixMove['kind'][] = []
  if (/静音|靜音|\bmute\b|\bsilence\b/i.test(s) && !/drop to silence/i.test(s)) kinds.push('mute')
  if (/\bpan(?:ning)?\b|声像|聲像|向[左右](?:平移|移动|偏)/i.test(s)) kinds.push('pan')
  if (/混响|混響|\breverb\b/i.test(s)) kinds.push('room')
  if (/饱和|飽和|失真|\b(?:saturat(?:e|ion)|distortion)\b/i.test(s)) kinds.push('saturation')
  if (/延迟|延遲|回声|\b(?:delay|echo)\b/i.test(s)) kinds.push('delay')
  if (/低通|\blow[- ]?pass\b/i.test(s)) kinds.push('filter')
  if (/立体声宽度|\bstereo width\b/i.test(s)) kinds.push('width')
  if (
    kinds.length > 1 ||
    /混音效果|压缩器?|均衡器|混音插件|移调|半音|\b(?:compression|compressor|eq|phaser|flanger|sidechain|transpose|semitones?|pitch shift|chorus effect|limiter|distort|detune)\b/i.test(
      s,
    )
  )
    throw Error('Separate these controls or use a dedicated effects lane. No notes changed.')
  if (!kinds.length) return
  const kind = kinds[0]
  if (kind === 'pan') {
    const left = /左|\bleft\b/i.test(s),
      right = /右|\bright\b/i.test(s)
    if (left === right) throw Error('Specify left or right')
    return { kind, amount: (level ? amount : 0.35) * (left ? -1 : 1) }
  }
  return { kind, amount: kind === 'mute' ? 1 : level ? amount : kind === 'room' ? 0.18 : 0.25 }
}
export function checkInstruction(s: string, o: Passage) {
  if (
    o.direction === 'trim' &&
    !o.parts?.length &&
    !o.targetLane &&
    !/整首|全曲|全部|所有|整体|主输出|安静|克制|restrained|quiet|whole|all parts|everything|full mix|drop to silence/i.test(
      s,
    )
  )
    throw Error('Specify a known part or the whole mix for gain')
  if (
    !o.direction &&
    !o.mixer &&
    !(
      o.parts?.length &&
      /只改.*(?:鼓|军鼓|踩镲|镲|贝斯|貝斯|主旋律|旋律|铺底|弦乐|钢琴|提琴|笛子|吉他)[。.]?$/.test(s)
    ) &&
    !/variations?|versions?|arrang|编曲|版本|变奏|變奏|变化|改编|加花|过渡|演奏|vary|redo|change|fill|transition|humanize|rewrite|more drums/i.test(
      s,
    )
  )
    throw Error('Specify a supported musical action. No fallback note variation.')
  if (o.mixer && (o.direction || o.parts?.length !== 1)) throw Error('Choose one part and one mix operation')
  if (o.mixer && o.parts?.some((t) => o.exclude?.includes(t))) throw Error('Protected part')
}
