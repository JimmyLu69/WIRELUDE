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
import { melodyChoice, resolvePart } from './melodic-role.ts'
export function partFor(l: Lane, peers?: Lane[]): TrackId {
  return resolvePart(l, peers ? melodyChoice(peers) : undefined)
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
export function normalizeBrief(text: string, bars: number, count: (n: string) => number) {
  const after = (_: string, n: string) => {
    const index = count(n)
    if (index < 1 || index >= bars) throw Error('Choose a bar before the end')
    return ' 第' + (index + 1) + '到第' + bars + '小节 '
  }
  return text
    .replace(/\bafter\s+(?:the\s+)?bar\s+(\d+|[a-z]+)\b/gi, after)
    .replace(/第\s*([\d一二三四五六七八九十两兩]+)\s*小[节節]\s*(?:之|过|過)?[后後]/g, after)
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
// A leading time expression scopes a coordinated sentence. A new sentence,
// an explicit time, or a guard starts a separate scope.
export function scopedClauses(raw: string) {
  return raw.split(/[。;；\n]|(?:\.\s+)|(?:\s+then\s+)|然后|接着/i).flatMap((sentence) => {
    const clauses = bindClauses(
      sentence
        .split(/[,，]/)
        .map((x) => x.trim())
        .filter(Boolean),
    )
    let prefix = ''
    return clauses.map((s) => {
      if (
        /^(?:最后|最後)[\d一二两三四五六七八]+拍|^(?:leave|keep) (?:the )?(?:last|final) \w+ beats?/i.test(s)
      )
        return s
      const relative = s.match(
        /^(?:in\s+|only\s+|只在|在)?((?:(?:the\s+)?(?:first|last|final)\s+(?:[\da-z]+\s+)?bars?\b|(?:最后|最後|开头|開頭|前|后|後)\s*[\d一二三四五六七八九十两兩]*\s*小[节節]|第[\d一二三四五六七八九十两兩]+小[节節](?:[、和与及]第?[\d一二三四五六七八九十两兩]+小[节節])+|bars?\s+\d+(?:\s+(?:and|&)\s+(?:bar\s+)?\d+)+))/i,
      )
      const next =
        relative ??
        s.match(
          /^(?:(?:只(?:把|给|改)?|仅|把|在|从|從|only\s+|in\s+|from\s+)\s*)*(第\s*[\d一二三四五六七八九十两兩]+(?:到第?[\d一二三四五六七八九十两兩]+)?小[节節](?:开始|開始|起)?|bars?\s+[\da-z]+(?:-[\da-z]+)?\b)/i,
        )
      if (
        /不想|不需要|不希望|不要|别|別|不动|不改|不变|保留|保持原[样樣]|保[护護]|\b(?:leave|protect|preserve|keep|never|do not|don['’]t|unchanged|alone|intact)\b/i.test(
          s,
        )
      )
        prefix = ''
      else if (next) prefix = next[1]
      else if (
        /小[节節]|\bbars?\b|主歌|副歌|桥段|尾奏|前奏|\b(verse|chorus|bridge|intro|outro|whole|global|entire)\b|全曲|整首/i.test(
          s,
        )
      )
        prefix = ''
      else if (prefix) return prefix + ' ' + s
      return s
    })
  })
}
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
import { parseSettings } from './slot-parameters.ts'
export function mixRequest(s: string): Passage['mixer'] {
  const level = s.match(/(\d+(?:\.\d+)?)\s*%/)
  const amount = Number(level?.[1] ?? 0) / 100
  const absoluteWidth =
    !/\bby\s*[\d.]+\s*%/i.test(s) &&
    /立体声宽度|\bstereo width\b/i.test(s) &&
    /(?:设为|设置为|设成|调到|设到|調到|为|\bto\b|\bat\b|\bset\b|\bmake\b|width\s*\d)/i.test(s)
  if (amount > (absoluteWidth ? 2 : 1)) throw Error('Use 0–100%')
  const remove =
    /取消(?:.*?静音|.*?靜音)|撤销|移除|关掉|关闭|關閉|關掉|去掉|去除|拿掉|禁用|旁通|\b(?:unmute|remove|disable|bypass|turn off|switch off|off|without|no reverb|no delay)\b/i.test(
      s,
    )
  const reducing =
    /缩小|縮小|收窄|变窄|減少|减少|降低|减小|调低|\b(?:narrow(?:er)?|reduce|less|decrease|lower|turn down)\b/i.test(
      s,
    )
  const slot = s.match(/(?:插槽|效果器|\b(?:slot|insert))\s*#?\s*(\d+)/i)
  if (slot) {
    const settings = parseSettings(s)
    if (settings) {
      if (remove || reducing || +slot[1] < 1 || +slot[1] > 24 || /\bwet\b|湿声|\bby\s+\d/i.test(s))
        throw Error('Set absolute insert parameters separately from wet amounts')
      return { kind: 'insert', amount: 1, slot: +slot[1] - 1, settings }
    }
    if (
      remove ||
      reducing ||
      /[-−]\s*\d+(?:\.\d+)?\s*%/.test(s) ||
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
  if (!kinds.length) {
    if (remove && /\bunmute\b/i.test(s)) throw Error('Choose the existing mute to remove. No changes made.')
    return
  }
  const kind = kinds[0]
  if (remove) throw Error('Choose the existing automation or insert to remove. No effect added.')
  if (kind === 'width' && absoluteWidth && level) return { kind, amount: amount - 1 }
  if (kind === 'width' && (reducing || /[-−]\s*\d+(?:\.\d+)?\s*%/.test(s)))
    return { kind, amount: -(level ? amount : 0.25) }
  if (kind === 'filter' && /(?:hz|赫兹|赫茲)/i.test(s)) {
    const values = [...s.matchAll(/(?<![-−.\d])(\d+(?:\.\d+)?)\s*(k|千)?(?:hz|赫兹|赫茲)/gi)].map(
      (x) => Number(x[1]) * (x[2] ? 1000 : 1),
    )
    if (
      !values.length ||
      values.some((x) => x < 20 || x > 20000) ||
      level ||
      values.length > 2 ||
      /(?:\bby\s+\d|提高|降低|升高|减少|增加|加上|减去)/i.test(s)
    )
      throw Error('Choose an absolute cutoff between 20 and 20000 Hz')
    const frequency = values.at(-1)!
    if (values.length === 2 && !/调到|调至|改为|改到|升至|降至|扫到|掃到|到|\bto\b/i.test(s))
      throw Error('Choose one destination frequency')
    if (/扫频|掃頻|渐变|\b(?:sweep|ramp)\b/i.test(s)) {
      if (values.length !== 2) throw Error('Supply both cutoff frequencies for a sweep')
      return { kind, amount: 1, frequency, startHz: values[0] }
    }
    return { kind, amount: 1, frequency }
  }
  if (reducing || /[-−]\s*\d+(?:\.\d+)?\s*%|\d\s*(?:ms|khz|hz|毫秒|赫兹|秒)/i.test(s))
    throw Error('Specify a supported absolute mix value or choose an existing insert')
  if (kind === 'pan') {
    const left = /左|\bleft\b/i.test(s),
      right = /右|\bright\b/i.test(s)
    if (left === right) throw Error('Specify left or right')
    return { kind, amount: (level ? amount : 0.35) * (left ? -1 : 1) }
  }
  return { kind, amount: kind === 'mute' ? 1 : level ? amount : kind === 'room' ? 0.18 : 0.25 }
}
export function checkInstruction(s: string, o: Passage, p: Project) {
  const variation = /\b(?:variations?|vary|versions?|rewrite|redo)\b|重写|重寫|重新写|变奏|變奏|变化/i.test(s)
  const joined = /\band\s+(?:the\s+)?[a-z]+|[和与及、]/i.test(s)
  if (
    !o.targetLane &&
    (!o.parts?.length || joined) &&
    (o.direction === 'denser' || o.direction === 'sparser' || variation)
  ) {
    const unknown = s
      .toLowerCase()
      .replace(
        /\b(?:kick|open|closed|drums?|snare|hi[- ]?hats?|bass|lead|main|melody|strings|pads?|give|add|create|generate|write|another|different|new|some|me|variations?|vary|versions?|rewrite|redo|and|of|for|with|only|final|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen)\b|底鼓|军鼓|踩镲|开镲|闭镲|鼓组|鼓|贝斯|铺底|主旋律|旋律|重写|重寫|重新写|变奏|變奏|变化|版本|一些|想要|生成|来点|来|多点|加点|三个|个|和|都|与|及|、|只改/g,
        '',
      )
      .replace(
        /(?:第|前|后|最后)?[\d一二三四五六七八九十两兩]+(?:到第?[\d一二三四五六七八九十两兩]+)?小[节節]|主歌|副歌|桥段|前奏|尾奏|整首|全曲|整体|所有声部|编曲|密一点|更密|稀一点|更稀|密集|加密|精简|简化|稀疏|少一点|节奏|把|让|请|变得|更|的|在|给|再/g,
        '',
      )
      .replace(
        /\b(?:bars?|first|last|verse|chorus|intro|bridge|outro|in|from|to|through|all|parts|tracks|whole|entire|mix|rhythm|song|arrangement|it|this|everything|please|make|the|a|bit|little|more|less|dense|denser|busier|sparser|busy|hits|fewer|simplify|one|two|three|four|five|six|seven|eight)\b/g,
        '',
      )
      .replace(/[\d\s.,!？?–—-]/g, '')
    if (unknown) {
      const choices = p.production?.timeline?.lanes
        .filter((l) => !['mix', 'group'].includes(l.source))
        .slice(0, 16)
        .map((l) => l.name + ' @[' + l.id + ']')
      throw Error(
        'Unknown target. Choose a part or instrument lane: ' +
          (choices?.length ? choices.join(' / ') : p.tracks.map((t) => t.id).join(' / ')),
      )
    }
  }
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
    throw Error(
      /[\u4e00-\u9fff]/.test(s)
        ? '未听懂动作，请写明声部和操作，例如「第1到4小节让鼓更密」或「贝斯降低2dB」。'
        : 'Specify a supported musical action, for example “rewrite the melody in bars 1-4”. No fallback note variation.',
    )
  if (o.mixer && (o.direction || o.parts?.length !== 1)) throw Error('Choose one part and one mix operation')
  if (o.mixer && o.parts?.some((t) => o.exclude?.includes(t))) throw Error('Protected part')
}
