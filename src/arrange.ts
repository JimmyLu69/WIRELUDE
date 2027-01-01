import { plainRequest, laneRequest, settingEdits, actionLabel } from './plain-brief.ts'
import { scopedClauses, checkInstruction, mixRequest, namedTarget, normalizeBrief } from './brief-rules.ts'
import { auditWords } from './intent-check.ts'
import { automate, needsEnvelope } from './mix-moves.ts'
import type { Project, Edit } from './types.ts'
import { changes, noteView } from './cherry.ts'
import { applyEdits } from './core.ts'
import { scoreMap } from './score-map.ts'
import { conductor } from './conductor.ts'
import { scoped, type Scope } from './committee.ts'
import { type Passage, passage } from './passage.ts'
import { develop } from './develop.ts'
import { addVersion, type Version } from './versions.ts'
const labels = [
  ['intro', /\bintro\b|前奏/i],
  ['verse', /verse|主歌/i],
  ['chorus', /chorus|副歌/i],
  ['bridge', /bridge|桥段|橋段/i],
  ['outro', /outro|尾奏/i],
  ['drop', /\bdrop\b/i],
] as const
const voices = [
  [
    'drums',
    'kick(?: drum)?|snare(?: drum)?|open hi[- ]?hats?|closed hi[- ]?hats?|hi[- ]?hats?|drums?|底鼓|大鼓|军鼓|軍鼓|小鼓|开镲|開鈸|闭镲|閉鈸|踩镲|踩鈸|鼓组|鼓組|鼓',
  ],
  ['bass', 'bass|贝斯|貝斯|低音'],
  ['pad', 'pads?|strings|accompaniment|伴奏|铺底|鋪底|弦乐|弦樂'],
  ['lead', '(?:main )?melody|lead|主?旋律'],
] as const
const englishCounts =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen'.split(
    ' ',
  )
function barCount(word?: string) {
  if (!word) return 1
  if (/^\d+$/.test(word)) return Number(word)
  const digits = '零一二三四五六七八九',
    cn = word.replace(/[两兩]/g, '二')
  if (cn.length === 1 && digits.includes(cn)) return digits.indexOf(cn)
  const tens = cn.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/)
  return tens
    ? (digits.indexOf(tens[1]) || 1) * 10 + digits.indexOf(tens[2])
    : englishCounts.indexOf(word.toLowerCase())
}
function drumKeys(word: string) {
  if (/底鼓|大鼓|kick/i.test(word)) return [36]
  if (/军鼓|軍鼓|小鼓|snare/i.test(word)) return [38]
  if (/开镲|開鈸|open/i.test(word)) return [46]
  if (/闭镲|閉鈸|closed/i.test(word)) return [42]
  return /hat|踩镲|踩鈸/i.test(word) ? [42, 46] : []
}
type Form = ReturnType<typeof scoreMap>['music']['form']
export function readBrief(text: string, bars: number, form?: Form): Passage {
  const body = normalizeRanges(text)
    .trim()
    .toLowerCase()
    .replace(/[，。；]/g, ',')
    .replace(/\bbass drum\b/g, 'kick')
    .replace(/低音鼓/g, '底鼓')
    .replace(/不要改变|不要修改|不要變動|不要改變/g, '不要动')
    .replace(/打击乐|打擊樂|percussion/g, 'drums')
    .replace(/克制|收敛|安静|安靜|restrained|quiet\b/g, 'quieter')
  const sections = labels.filter(([, re]) => re.test(body))
  if (sections.length > 1) throw Error('Choose one section at a time')
  const section = sections[0]?.[0]
  const nth = body.match(
    /第\s*(\d+|[一二三四五六七八九十两兩]+)\s*(?:段|次|个|個)?\s*(?:前奏|主歌|副歌|桥段|橋段|尾奏|drop)/,
  )
  const finalSection =
    section &&
    /(?:最后(?:一[次段个])?|最後(?:一[次段個])?|\b(?:final|last)\s+)(?:副歌|主歌|桥段|verse|chorus|bridge)/i.test(
      body,
    )
  const occurrence = finalSection
    ? (form?.findLast((x) => x.label === section)?.occurrence ?? 1)
    : nth
      ? barCount(nth[1])
      : /\bsecond\b/.test(body)
        ? 2
        : /\bthird\b/.test(body)
          ? 3
          : 1
  const span = section && form?.find((f) => f.label === section && f.occurrence === occurrence)
  const start = span?.from ?? 1,
    end = span?.to ?? bars
  const parts = new Set<NonNullable<Passage['parts']>[number]>(),
    exclude = new Set<string>()
  const keys = new Set<number>(),
    protect = new Set<number>()
  // Conjoined targets share the same prefix or suffix, e.g. "leave bass
  // and lead alone" and "贝斯和旋律都别动". A new clause starts a new group.
  const targets = voices
    .flatMap(([part, expr]) =>
      Array.from(body.matchAll(new RegExp('(?<![a-z])(?:' + expr + ')(?![a-z])', 'gi')), (m) => ({
        part,
        name: m[0],
        from: m.index!,
        to: m.index! + m[0].length,
      })),
    )
    .sort((a, b) => a.from - b.from)
  for (let i = 0; i < targets.length;) {
    let end = i + 1
    while (
      end < targets.length &&
      /^\s*(?:、|和|与|與|及|跟|还有|以及|and|&)\s*(?:the )?$/.test(
        body.slice(targets[end - 1].to, targets[end].from),
      )
    )
      end++
    const before = body.slice(0, targets[i].from),
      after = body.slice(targets[end - 1].to)
    const hold =
      /(?:保留|不改|保持|保护|保護|不要动|别动|别改|不动|不要改|不要改动|保留原有的?|keep|preserve|protect|leave|don't (?:change|touch)|do not (?:change|touch)|except|without (?:changing|touching))\s*(?:the )?$/.test(
        before,
      ) ||
      /^\s*(?:都|全都|全部)?(?:不[动動變改变]|不要[动動改]|别[动改]|別[動改]|保持|unchanged|alone|intact)/.test(
        after,
      )
    for (const { part, name } of targets.slice(i, end)) {
      const k = part === 'drums' ? drumKeys(name) : []
      if (hold && !k.length) exclude.add(part)
      else if (!hold) parts.add(part)
      for (const n of k) (hold ? protect : keys).add(n)
    }
    i = end
  }
  if ([...parts].some((k) => exclude.has(k)) || [...keys].some((k) => protect.has(k)))
    throw Error('Conflicting part instructions')
  if (keys.size && parts.size > 1 && /只改|only/.test(body)) throw Error('Choose one part')
  const cn = '(\\d+|[零一二三四五六七八九十两兩]+)'
  const word = '(\\d+|[零一二三四五六七八九十两兩]+|[a-z]+)'
  const range = body
    .replace(/[+\-−]?\s*\d+(?:\.\d+)?\s*(?:db|分贝|分貝)/g, '')
    .match(
      new RegExp(
        '(?:bars?\\s*|第\\s*)' +
          word +
          '\\s*(?:小[节節])?\\s*(?:[-–—~到至]|to\\b|through\\b)\\s*第?\\s*' +
          word,
      ),
    )
  const last = body.match(
    new RegExp('(?:\\b(?:last|final)|最后|最後|末尾|后|後)\\s*' + word + '?\\s*(?:bars?\\b|小节|小節)'),
  )
  const first = body.match(new RegExp('(?:\\bfirst|开头|開頭|前)\\s*' + word + '?\\s*(?:bars?\\b|小节|小節)'))
  const single =
    body.match(new RegExp('\\bbar\\s+' + word + '\\b')) ??
    body.match(new RegExp('第\\s*' + cn + '\\s*小[节節]'))
  if ([range, first, last].filter(Boolean).length > 1) throw Error('Choose one bar range')
  let firstBar: number | undefined, lastBar: number | undefined
  if (range) {
    firstBar = barCount(range[1])
    lastBar = barCount(range[2])
  } else if (first || last) {
    const count = barCount((first ?? last)![1])
    if (count < 1 || count > end - start + 1) throw Error('Choose a shorter range')
    firstBar = last ? end - count + 1 : start
    lastBar = last ? end : start + count - 1
  } else if (single) firstBar = lastBar = barCount(single[1])
  else if (/小[节節]|\bbars?\b/.test(body)) throw Error('Specify a bar range such as bars 9-12')
  if (firstBar != null && (firstBar < 1 || lastBar! < firstBar || lastBar! > bars))
    throw Error('Choose bars inside the song')
  if ((body.match(/\d+(?:\.\d+)?\s*(?:db|分贝|分貝)/g)?.length ?? 0) > 1)
    throw Error('Separate each gain and part with a comma')
  const db = body.match(/([+\-−]?\s*\d+(?:\.\d+)?)\s*(?:db|分贝|分貝)/)
  const down =
    /小声|小聲|轻一点|减小|减少|调低|降低|下降|减弱|下调|太抢|太响|压低|quieter|lower|turn down|reduce|decrease|cut\b/.test(
      body,
    )
  const up = /增大|增加|提高|调高|上调|大一点|louder|raise|boost|increase|turn up/.test(body)
  let gainDb: number | undefined
  let direction: Passage['direction']
  if (db || /小声|小聲|轻一点|太抢|太响|quieter|louder|音量/.test(body)) {
    const raw = db?.[1].replace(/\s/g, '').replace('−', '-') ?? '2'
    if (
      (down && up) ||
      (!down && !up && !/^[+-]/.test(raw)) ||
      (down && raw.startsWith('+')) ||
      (up && raw.startsWith('-'))
    )
      throw Error('Specify gain as +3 dB or -3 dB')
    gainDb = Number(raw) * (down && !raw.startsWith('-') ? -1 : 1)
    if (!gainDb || Math.abs(gainDb) > 18) throw Error('Choose a gain change within ±18 dB')
    direction = 'trim'
  } else if (/对位|對位|副旋律|counter(?:point|[ -]?melody|line)/.test(body)) {
    if (!parts.size) parts.add('pad')
    direction = 'counterline'
  } else if (
    /渐密|渐加密|渐密集|漸密|逐渐.*密|渐强|递进|层层|crescendo|gradually.*(?:dense|busy|hits)|build(?: up)?\b/.test(
      body,
    )
  )
    direction = 'build'
  else if (/收束|收尾|落稳|自然结束|收拢|resolve\b|wind down|settle/.test(body)) direction = 'resolve'
  else if (/松弛|松驰|舒展|放松|relax|laid.back|ease off/.test(body)) direction = 'release'
  else if (/紧张|緊張|tension|tense|suspense/.test(body)) direction = 'tension'
  else if (/推进|推進|驱动|propulsi|momentum|driving/.test(body)) direction = 'drive'
  else if (/留白|呼吸感|more space|breathing room/.test(body)) direction = 'space'
  else if (/重写|重寫|重新写|\brewrite\b/i.test(body)) direction = 'rewrite'
  else if (/密一点|更密|密集|打密|密度增|加密|denser|busier|more hits/.test(body)) direction = 'denser'
  else if (/稀|疏|精简|简化|少一点|sparser|fewer hits|less busy|simplif/.test(body)) direction = 'sparser'
  else if (/groov|律动|律動|swing/.test(body)) direction = 'groove'
  else if (/冲击|有力|punch/.test(body)) direction = 'punch'
  else if (/空灵|空靈|airy|ethereal/.test(body)) direction = 'air'
  if (
    !body ||
    (!parts.size &&
      !section &&
      !firstBar &&
      !/variations?|versions?|arrang|编曲|版本|变奏|變奏/.test(body) &&
      !direction)
  )
    throw Error(
      /[\u4e00-\u9fff]/.test(body)
        ? '请指定声部、段落或小节范围，例如「第1到4小节让鼓更密」。'
        : 'Specify a part, section or bar range',
    )
  if (!parts.size && exclude.size && !direction && !/其他|其余|rest|others/.test(body))
    throw Error('Specify a part to edit')
  return {
    section,
    occurrence,
    firstBar,
    lastBar,
    parts: parts.size ? [...parts] : undefined,
    preserveMelody: exclude.has('lead'),
    exclude: [...exclude],
    drumKeys: [...keys],
    protectedKeys: [...protect],
    direction,
    gainDb,
  }
}
// Parse explicit closed intervals before open-ended entrances, including a
// standalone time prefix followed by a comma and its associated action.
function normalizeRanges(text: string) {
  return text
    .replace(
      /(?:第\s*([\d一二三四五六七八九十两兩]+)\s*小[节節](?:之|以)前|before\s+(?:the\s+)?bar\s+(\d+|[a-z]+)\b)/gi,
      (_, a, b) => '前' + (barCount(a ?? b) - 1) + '小节 ',
    )
    .replace(
      /\b(?:from\s+|starting\s+(?:at|from)\s+)?bars?\s+(\d+|[a-z]+)\s*(?:to\b|through\b|[-–—])\s*(?:bars?\s+)?(?!the end\b)(\d+|[a-z]+)\b/gi,
      (m, a, b) => (barCount(b) > 0 ? 'bars ' + a + '-' + b : m),
    )
    .replace(
      /(?:从|從|自)?第\s*([\d一二三四五六七八九十两兩]+)\s*(?:小[节節])?\s*(?:开始|開始|起)?\s*(?:至|到|[-–—])\s*第?\s*([\d一二三四五六七八九十两兩]+)\s*小[节節]/g,
      '第$1到第$2小节',
    )
    .replace(
      /(^|[,，;；])\s*((?:第[\d一二三四五六七八九十两兩]+到第[\d一二三四五六七八九十两兩]+小节|bars?\s+[\da-z]+-[\da-z]+))\s*[,，]\s*/gi,
      '$1$2 ',
    )
}
const openStart = (s: string) =>
  s.match(
    /(?:从|從|自)?第\s*(\d+|[一二三四五六七八九十两兩]+)\s*小[节節]\s*(?:开始|開始|起|以[后後]|及以[后後])\s*(加入|进入|進入|引入|加上)?/,
  ) ??
  s.match(
    /\b(?:starting (?:at|from)|from|starting in|beginning (?:at|in))\s+bar\s+(\d+)(?:\s+(?:onwards?|to the end))?/i,
  ) ??
  s.match(/\bbar\s+(\d+)\s+(?:onwards?|to the end)\b/i)

import { melodyChoice, resolvePart } from './melodic-role.ts'
export function auditPlan(p: Project, plan: Passage[], rows: ReturnType<typeof noteView>) {
  const clock = conductor(p.production?.timeline ?? { bars: p.patch?.bars ?? 8 }, p.bpm)
  const guarded = new Set(plan.flatMap((o) => o.protectedBars ?? []))
  const choice = melodyChoice(p.production?.timeline?.lanes ?? [], p)
  const owners = plan.some((o) => o.preserveMelody || o.exclude?.includes('lead'))
    ? scoreMap(p).music.leadByBar
    : undefined
  const expected =
    plan.length === 1 && plan[0].setting ? applyEdits(p, settingEdits(p, plan[0])).production : undefined
  const offending = rows.filter((r) => {
    if (expected)
      return r.edit.op !== 'production' || JSON.stringify(r.edit.value) !== JSON.stringify(expected)
    const lane = p.production?.timeline?.lanes.find((l) => l.id === r.lane)
    const role = r.track !== 'project' ? r.track : lane ? resolvePart(lane, choice) : r.track
    if (r.lane && plan.some((o) => o.heldLanes?.includes(r.lane!))) return true
    const bar = r.step == null ? undefined : clock.barAt(r.step) + 1
    if (
      owners &&
      bar != null &&
      r.lane &&
      owners[bar - 1]?.includes(r.lane) &&
      plan.some(
        (o) =>
          (o.preserveMelody || o.exclude?.includes('lead')) &&
          r.step! >= (o.from ?? 0) &&
          r.step! < (o.to ?? Infinity),
      )
    )
      return true
    if (r.mixMove) {
      const m = r.mixMove
      if (
        !plan.some(
          (o) =>
            o.mixer?.kind === m.kind &&
            o.mixer.slot === m.slot &&
            o.mixer.amount === m.amount &&
            o.mixer.frequency === m.frequency &&
            o.mixer.startHz === m.startHz &&
            sameSettings(o.mixer.settings, m.settings) &&
            m.from === (o.from ?? 0) &&
            m.to === (o.to ?? clock.span) &&
            o.parts?.includes(m.part) &&
            (!o.targetLane || o.targetLane === r.lane) &&
            JSON.stringify(m.keys ?? []) === JSON.stringify(o.drumKeys ?? []),
        )
      )
        return true
      if (clock.markers.some((x, i) => guarded.has(i + 1) && x.end > m.from && x.start < m.to)) return true
    }
    if (
      plan[0]?.guards?.some(
        (g) =>
          (bar == null || (bar >= g.first && bar <= g.last)) &&
          (g.voices.includes(role) || (role === 'drums' && g.keys.includes(r.pitch!))),
      )
    )
      return true
    if (
      plan.some(
        (o) =>
          (r.step == null || (r.step >= (o.from ?? 0) && r.step < (o.to ?? Infinity))) &&
          (o.exclude?.includes(role) ||
            (role === 'drums' && r.pitch != null && o.protectedKeys?.includes(r.pitch))),
      )
    )
      return true
    if (r.step == null)
      return (
        plan.some((o) => o.strict) ||
        guarded.size > 0 ||
        plan.every((o) => o.firstBar != null || o.section != null)
      )
    if (guarded.has(clock.barAt(r.step) + 1)) return true
    return !plan.some(
      (o) =>
        r.step! >= (o.from ?? 0) - 1e-6 &&
        r.step! < ((o.protectEnding ? o.responseEnd : undefined) ?? o.to ?? Infinity) &&
        (!o.targetLane || o.targetLane === r.lane) &&
        !!r.mixMove === !!o.mixer &&
        (!o.parts?.length || o.parts.some((part) => part === role)) &&
        (role !== 'drums' || !o.drumKeys?.length || o.drumKeys.includes(r.pitch!)),
    )
  })
  return {
    clauses: plan.length,
    edits: rows.length,
    protectedChanges: offending.length,
    protectedBars: [...guarded],
    violations: offending.slice(0, 8).map((x) => x.id),
  }
}
// Plan against the original bar map so earlier edits cannot move the scope of later clauses.
import { sameSettings } from './slot-parameters.ts'
import { thematicContext } from './music-context.ts'
export function automaticBrief(text: string, score: ReturnType<typeof scoreMap>) {
  if (!/^(?:auto|auto arrange|自动创作|自動創作)$/i.test(text.trim())) return
  const context = thematicContext(score)
  if (!score.parts.some((l) => l.notes > 0)) throw Error('Auto arrangement requires a scored phrase')
  const focus =
    context.flags.find((f) => f.code === 'repeated bars') ??
    context.flags.find((f) => f.code === 'rigid attacks') ??
    context.flags[0]
  const brief =
    score.sections.length < 2
      ? 'more variation'
      : focus?.code === 'rigid attacks'
        ? 'humanize performance in the last two bars'
        : 'more variation in the last two bars'
  return { brief, focus: focus ?? null, partial: context.partial }
}
export function directorPlan(p: Project, text: string, score = scoreMap(p)) {
  const bars = score.sections.length
  // Resolve from the end before the generic 第N小节 parser sees the ordinal.
  text = text.replace(/倒[数數]\s*第?\s*([\d一二三四五六七八九十两兩]+)\s*(?:个|個)?小[节節]/g, (_, word) => {
    const n = barCount(word)
    if (n < 1 || n > bars) throw Error('倒数小节超出工程范围，没有改动。')
    return '第' + (bars + 1 - n) + '小节'
  })
  if (
    /第[\d一二三四五六七八九十两兩]+(?:小[节節])?(?:至|到|-|–)第?[\d一二三四五六七八九十两兩]+小[节節](?:以|之)[前后後]/.test(
      text,
    )
  )
    throw Error('时间范围不明确，请指定要修改的起止小节。')
  const plain = plainRequest(text, bars)
  text = plain.text
  const lane = laneRequest(p, text, score.melodySelection)
  if (lane) return [lane]
  text = automaticBrief(text, score)?.brief ?? text
  const repeat = text.match(/前\s*([\d一二三四五六七八九十两兩]+)\s*小[节節]|first\s+([\da-z]+)\s+bars?/i)
  const heldLanes = new Set<string>()
  let preserveCadence = false
  let lastBeats = 0,
    protectEnding = false
  const raw = normalizeRanges(
    normalizeBrief(text, score.sections.length, barCount).replace(
      /half (?:a )?bar before bar (\d+)/gi,
      '第$1小节前留半小节',
    ),
  )
    .replace(/\bkeep\s+((?:the\s+)?(?:first|last)\s+[\da-z]+\s+bars?)\s+(restrained|quiet)\b/gi, '$1 $2')
    .replace(/第二遍(?:出现时|时)?|second (?:pass|time)/gi, () => {
      const size = repeat
        ? barCount(repeat[1] ?? repeat[2])
        : score.sections.length % 2 === 0 && /回应|應答|应答|answer|respond/i.test(text)
          ? score.sections.length / 2
          : 0
      if (size < 1 || size * 2 > score.sections.length)
        throw Error('Specify the bar range of the second pass')
      return '第' + (size + 1) + '到第' + 2 * size + '小节 '
    })
    .replace(/主题旋律/g, '主旋律')
    .replace(/副旋律/g, '对位')
    .replace(/(?:但)?不要抢(?:主)?旋律/g, '保留主旋律')
    .trim()
    .replace(/\bbass drum\b/gi, 'kick')
    .replace(/低音鼓/g, '底鼓')
  const clauses = scopedClauses(raw)
  // A prohibition is never a requested edit. Resolve protected time intervals
  // independently, then subtract them from every allowed passage.
  const blocks: string[] = [],
    holds: string[] = [],
    steps: string[] = []
  for (const phrase of clauses) {
    const ending = phrase.match(
      /^(?:最后|最後)([\d一二两三四五六七八]+)拍(?:留白|不动|保留)$|^(?:leave|keep) (?:the )?(?:last|final) (\w+) beats? (?:empty|clear|unchanged|free)$/i,
    )
    if (ending) {
      if (lastBeats) throw Error('Specify one ending instruction')
      protectEnding = /不动|保留|unchanged/i.test(phrase)
      lastBeats = barCount(ending[1] ?? ending[2])
      if (lastBeats < 1) throw Error('Choose the number of final beats')
      continue
    }
    if (/^(保留(?:原来|原本)?的?(?:旋律)?动机|preserve (?:the )?(?:original )?motif)$/i.test(phrase)) {
      if (!/回应|应答|answer|respond/i.test(text)) throw Error('Name the source and responding instrument')
      continue
    }
    if (/^(?:保留|保持|保护|keep |preserve )(?:原有的?|the )?(?:终止式|終止式|cadence)$/i.test(phrase)) {
      preserveCadence = true
      continue
    }
    if (
      /\bno\s+(?:more\s+)?(?:saturation|distortion|filter|low[- ]?pass|reverb|delay|echo|pan|mute|compression|fx|effects?)\b/i.test(
        phrase,
      )
    )
      throw Error('No effect added. Select an existing processor to bypass it.')
    const negative =
      /(?:不想|不希望|不需要|不必|不打算|不愿|不願|不准|不允许|不要|别|別|禁止|不许|不用|不改|不动|不動|不变|不變|do not\b|don['’]t\b|never\b|without\b)/i.test(
        phrase,
      )
    const hold =
      negative ||
      /^(?:保留|保持原|保护|保護|keep\b|preserve\b|protect\b|leave\b)|(?:unchanged|untouched|alone|intact|保持原样|保持原樣)$/i.test(
        phrase,
      )
    if (!hold) {
      steps.push(phrase)
      continue
    }
    if (/只改|只动|except|only/i.test(phrase))
      throw Error('Separate protected parts and requested edits with a comma')
    const timed = /小[节節]|\bbars?\b|主歌|副歌|桥段|尾奏|前奏|\b(verse|chorus|bridge|intro|outro)\b/i.test(
      phrase,
    )
    const locked = namedTarget(p, phrase)
    if (locked && !timed) {
      heldLanes.add(locked.id)
      continue
    }
    if (locked) throw Error('Use a separate protected lane or a protected bar range')
    if (timed) {
      blocks.push(phrase)
    } else {
      const targets = voices.flatMap(([, expr]) =>
        [...phrase.matchAll(new RegExp('(?<![a-z])(?:' + expr + ')(?![a-z])', 'gi'))].map((m) => m[0]),
      )
      if (!targets.length) throw Error('Specify protected bars or parts')
      for (const name of targets) {
        // A strings lane can also be the melody. Its inferred role must
        // never override an explicit request to leave the instrument alone.
        if (/^(?:strings|弦乐|弦樂)$/i.test(name))
          for (const l of p.production?.timeline?.lanes ?? []) if (l.source === 'strings') heldLanes.add(l.id)
        holds.push('保留' + name)
      }
    }
  }
  if (!steps.length)
    throw Error(
      /[\u4e00-\u9fff]/.test(text)
        ? '只有保护要求，没有改动。可以说「鼓别动，贝斯降低2dB」。'
        : 'Only protection was requested. No changes made.',
    )
  const plan: Passage[] = []
  const prefix = holds.length ? holds.join(',') + ',' : ''
  const parse = (s: string) => readBrief(prefix + s, score.sections.length, score.music.form)
  const barItems = (s: string) => {
    const list = s.match(
      /(?:第\s*[\d一二三四五六七八九十两兩]+\s*小[节節](?:\s*(?:和|、|及|与|與)\s*第?\s*[\d一二三四五六七八九十两兩]+\s*小[节節])+)|(?:第\s*[\d一二三四五六七八九十两兩]+(?:\s*(?:和|、|及|与|與)\s*第?\s*[\d一二三四五六七八九十两兩]+)+\s*小[节節])|(?:\bbars?\s+\d+(?:\s*(?:and|&)\s*(?:bars?\s+)?\d+)+)/i,
    )
    return list
      ? [...new Set(list[0].match(/\d+|[一二三四五六七八九十两兩]+/g)?.map(barCount))].map((n) =>
          s.replace(list[0], '第' + n + '小节'),
        )
      : [s]
  }
  const guarded = new Set<number>()
  const guards: NonNullable<Passage['guards']> = []
  for (const word of blocks.flatMap(barItems)) {
    const open = openStart(word)
    const clean = voices.reduce(
      (s, [, expr]) => s.replace(new RegExp('(?<![a-z])(?:' + expr + ')(?![a-z])', 'gi'), ''),
      word,
    )
    const b = readBrief(
      open ? '第' + barCount(open[1]) + '到' + score.sections.length + '小节' : clean,
      score.sections.length,
      score.music.form,
    )
    const span =
      b.section && score.music.form.find((f) => f.label === b.section && f.occurrence === b.occurrence)
    if (b.section && !span) throw Error('Unknown protected section')
    const first = b.firstBar ?? (span ? span.from : undefined),
      last = b.lastBar ?? (span ? span.to : first)
    if (!first || !last) throw Error('Choose protected bars')
    const targets = voices.flatMap(([part, expr]) =>
      [...word.matchAll(new RegExp('(?<![a-z])(?:' + expr + ')(?![a-z])', 'gi'))].map((m) => ({
        part,
        keys: drumKeys(m[0]),
      })),
    )
    if (targets.length)
      guards.push({
        first,
        last,
        voices: targets.filter((t) => !t.keys.length).map((t) => t.part),
        keys: targets.flatMap((t) => t.keys),
      })
    else for (let i = first; i <= last; i++) guarded.add(i)
  }
  for (let s of steps) {
    const entry = openStart(s)
    if (entry) {
      const start = barCount(entry[1])
      if (start < 1 || start > score.sections.length) throw Error('Choose bars inside the song')
      const part = s.replace(entry[0], '').trim()
      if (!part) throw Error('Specify the edit after the starting bar')
      const end = part + ' 第' + start + '到' + score.sections.length + '小节'
      if (entry[2] || /(?:加入|引入|进入|進入|bring in|introduce|enter[s]?|come in)/i.test(part)) {
        if (!parse(part).parts?.length || /dB|分贝|分貝/i.test(part))
          throw Error('Specify the entering part separately')
        if (start > 1) plan.push({ ...parse(part + ' 前' + (start - 1) + '小节'), direction: 'rest' })
        plan.push({ ...parse(end), direction: 'enter' })
        continue
      }
      s = end
    }
    const items = barItems(s)
    for (const item of items) {
      if (
        (item.match(/第\s*[\d一二三四五六七八九十两]+\s*小节/g)?.length ?? 0) > 1 &&
        !/至|到|–|-/.test(item)
      )
        throw Error('Separate bar ranges with a comma')
      if (/(?:密一点|打密|denser|sparser|稀一点|稀疏)/i.test(item) && /(?:dB|分贝)/i.test(item))
        throw Error('Separate density and gain changes with a comma')
      const breath = item.match(
        /(?:副歌前|主歌前|第\s*(\d+)\s*小节前).*半小节|half (?:a )?bar.*before (?:the )?(chorus|verse|bar (\d+))/i,
      )
      if (breath) {
        const section = /副歌|chorus/i.test(item) ? 'chorus' : 'verse'
        const start = Number(
          breath[1] ?? breath[3] ?? score.music.form.find((f) => f.label === section)?.from,
        )
        const clock = conductor(p.production?.timeline ?? { bars: 8 }, p.bpm)
        const bar = clock.markers[start - 2]
        if (!bar) throw Error('Choose a section with a preceding bar')
        const named = namedTarget(p, item)
        const content = item.replace(
          /(?:副歌前|主歌前|第\s*\d+\s*小节前|半小节|half (?:a )?bar|before (?:the )?(chorus|verse|bar \d+))/gi,
          '',
        )
        const voice = parse(
          (named ? resolvePart(named, score.melodySelection) + ' ' : '') +
            content +
            ' 第' +
            (start - 1) +
            '小节',
        )
        const targets = voice.parts ?? (['drums', 'bass', 'lead', 'pad'] as const)
        for (const k of targets)
          if (!voice.exclude?.includes(k)) {
            const lanes = p.production?.timeline?.lanes.filter(
              (l) =>
                l.source !== 'group' &&
                (named
                  ? l.id === named.id
                  : l.source === 'mix' || resolvePart(l, score.melodySelection) === k) &&
                !heldLanes.has(l.id),
            )
            for (const l of lanes ?? [])
              plan.push({
                ...voice,
                request: item,
                parts: [k],
                targetLane: l.id,
                from: (bar.start + bar.end) / 2,
                to: bar.end,
                mixer: { kind: 'mute', amount: 1 },
              })
          }
        continue
      }
      const call = item.match(/^(.*?)(?:回应|应答|應答|\banswer(?:s)?\s+|\brespond(?:s)?\s+to\s+)(.+)$/i)
      const explicitSource = call && namedTarget(p, call[2])
      const lane = namedTarget(p, explicitSource ? call![1] : item)
      if (lane && heldLanes.has(lane.id)) throw Error('Protected lane')
      const echo = /回应|應答|应答|answer|respond/i.test(item)
      const tonic =
        /回到(?:原来|原本)?的?(?:调性|主调|原调)|回归主调|(?:return|back) to (?:the )?(?:home key|tonic|original key)/i.test(
          item,
        )
      let body = item.replace(/@\[[^\]]+\]/g, '')
      if (echo) body += ' 对位'
      if (tonic) body += ' 收束' + (/小[节節]|\bbars?\b/i.test(body) ? '' : ' 最后1小节')
      if (/(?:插槽|效果器|\b(?:slot|insert))\s*#?\s*\d+/i.test(body))
        body = body.replace(/[+\-−]?\s*\d+(?:\.\d+)?\s*(?:db|分贝)/gi, '')
      const o = parse(lane ? resolvePart(lane, score.melodySelection) + ' ' + body : body)
      if (lane && o.parts?.some((k) => k !== resolvePart(lane, score.melodySelection)))
        throw Error('Choose one lane and its matching part')
      if (echo) {
        if (!lane || resolvePart(lane, score.melodySelection) === 'drums')
          throw Error('Choose a melodic instrument lane to respond')
        const sources = score.music.melody.filter(
          (x) =>
            x.id !== lane.id &&
            (explicitSource ? x.id === explicitSource.id : !heldLanes.size || heldLanes.has(x.id)),
        )
        if (sources.length !== 1) throw Error('Protect one theme lane and name the responding instrument')
        o.answer = sources[0].id
        if (lastBeats) {
          const grid = conductor(p.production!.timeline!, p.bpm)
          const range = passage(p, score, o)
          const end = range.to ?? grid.span
          const bar = grid.markers[grid.barAt(end - 1e-6)]
          const limit = end - (lastBeats * 16) / bar.unit
          if (limit < bar.start || limit <= (range.from ?? 0))
            throw Error('Leave fewer beats in the response')
          o.responseEnd = limit
          o.protectEnding = protectEnding
        }
        heldLanes.add(o.answer)
      }
      if (tonic) {
        if (!score.inferredKey) throw Error('Insufficient key evidence')
        o.returnHome = true
      }
      if (lane) {
        o.parts = [resolvePart(lane, score.melodySelection)]
        o.targetLane = lane.id
      }
      const move = mixRequest(item)
      if (move) o.mixer = move
      o.request = item
      checkInstruction(item, o, p)
      if (/突然安静|突然安靜|drop to silence/i.test(item))
        Object.assign(o, { direction: 'trim', gainDb: -16 })
      plan.push(o)
    }
  }
  if (!plan.length || plan.length > 12) throw Error('Use 1–12 instructions')
  if (lastBeats && !plan.some((o) => o.answer)) throw Error('Specify a responding lane for the final beats')
  const result = plan.flatMap((o) => {
    const scope = passage(p, score, { ...o, from: o.from ?? 0 })
    if (!guarded.size && !guards.length) return [scope]
    const span = score.music.form.find((f) => f.label === o.section && f.occurrence === o.occurrence)
    const lo = Math.max(o.firstBar ?? 1, span?.from ?? 1),
      hi = Math.min(o.lastBar ?? score.sections.length, span?.to ?? score.sections.length)
    const parts: Passage[] = []
    for (let i = lo; i <= hi;) {
      if (guarded.has(i)) {
        i++
        continue
      }
      const firstBar = i
      const active = guards.filter((g) => g.first <= i && i <= g.last)
      const limit = Math.min(
        hi + 1,
        ...guards.flatMap((g) => [g.first, g.last + 1]).filter((n) => n > firstBar),
      )
      while (i < limit && !guarded.has(i)) i++
      const exclude = [...new Set([...(o.exclude ?? []), ...active.flatMap((g) => g.voices)])]
      const protectedKeys = [...new Set([...(o.protectedKeys ?? []), ...active.flatMap((g) => g.keys)])]
      if (
        o.parts?.length &&
        o.parts.every(
          (v) =>
            exclude.includes(v) ||
            (v === 'drums' && o.drumKeys?.length && o.drumKeys.every((k) => protectedKeys.includes(k))),
        )
      )
        continue
      parts.push(
        passage(p, score, {
          ...o,
          exclude,
          protectedKeys,
          guards,
          from: o.from ?? 0,
          firstBar,
          lastBar: i - 1,
        }),
      )
    }
    if (!parts.length) throw Error('Requested range is protected')
    return parts
  })
  if (result.length > 48) throw Error('Too many split passages')
  for (const o of result) {
    if (heldLanes.size) o.heldLanes = [...heldLanes]
    if (preserveCadence) {
      if (o.mixer) throw Error('Separate cadence protection and mix tasks')
      o.preserveCadence = true
    }
    if (needsEnvelope(p, o, guarded.size > 0)) o.mixer = { kind: 'gain', amount: o.gainDb! }
    if (o.mixer && o.drumKeys?.some((k) => o.protectedKeys?.includes(k))) throw Error('Protected drum')
    if (o.mixer && o.parts?.includes('drums') && o.protectedKeys?.length && !o.drumKeys?.length)
      throw Error('Choose an unprotected drum')
  }
  // Coalesce redundant mutes before generating review rows. Broader mutes
  // already cover their children even when the clauses arrive in reverse order.
  const unique = result.filter(
    (x, i) =>
      x.mixer?.kind !== 'mute' ||
      !result.some(
        (y, j) =>
          j !== i &&
          y.mixer?.kind === 'mute' &&
          x.targetLane === y.targetLane &&
          x.parts?.[0] === y.parts?.[0] &&
          (y.from ?? 0) <= (x.from ?? 0) &&
          (y.to ?? Infinity) >= (x.to ?? Infinity) &&
          (!y.drumKeys?.length ||
            (!!x.drumKeys?.length && x.drumKeys.every((k) => y.drumKeys!.includes(k)))) &&
          (j < i ||
            x.from !== y.from ||
            x.to !== y.to ||
            (y.drumKeys?.length ?? 128) > (x.drumKeys?.length ?? 128)),
      ),
  )
  for (const o of unique) {
    if (plain.strict) {
      if (!o.parts?.length && !o.targetLane && !o.drumKeys?.length && !o.firstBar && !o.section)
        throw Error('请指定要改动的声部或小节')
      o.strict = true
    }
    if (plain.inferred) o.inferred = true
    if (o.direction === 'rewrite' && (!o.parts?.length || o.parts.includes('drums')))
      throw Error('请指定要重写的旋律声部')
  }
  return guarded.size ? unique.map((p) => ({ ...p, protectedBars: [...guarded] })) : unique
}
export function previewPlan(p: Project, text: string) {
  const score = scoreMap(p)
  return directorPlan(p, text, score).map((opts) => {
    const span = score.music.form.find((f) => f.label === opts.section && f.occurrence === opts.occurrence)
    return {
      ...opts,
      firstBar: opts.firstBar ?? span?.from ?? 1,
      lastBar: opts.lastBar ?? span?.to ?? score.sections.length,
    }
  })
}
export function previewBrief(p: Project, text: string) {
  return previewPlan(p, text)[0]
}
export function branchSet(
  tree: Version[],
  project: Project,
  revision: number,
  author: string,
  label: string,
  brief: string,
) {
  const score = scoreMap(project)
  const plan = directorPlan(project, brief, score)
  const intent = plan[0]
  const scope: Scope = passage(project, score, { ...intent, from: intent.from ?? 0, seed: 3 })

  const feedback: { label: string; changes: number; parts: string[]; notesDelta: number; gainDb?: number }[] =
    []
  const size = (p: Project) => scoreMap(p).sections.reduce((a, x) => a + x.notes, 0)
  const initialSize = score.sections.reduce((a, x) => a + x.notes, 0)
  const seen = new Set<string>()
  let next = addVersion(tree, project, { revision, author, label: label.slice(0, 91) + ' · Base' })
  const parent = next.at(-1)!.id
  const ideas = /fill|过渡|加花/i.test(brief)
    ? (['generate_transition', 'pulse', 'create_variations', 'humanize_performance'] as const)
    : /soft|quiet|轻|轻柔|舒缓/i.test(brief)
      ? (['layers', 'humanize_performance', 'create_variations', 'generate_transition'] as const)
      : ([
          'layers',
          'pulse',
          'create_variations',
          'generate_transition',
          'humanize_performance',
          'answer',
        ] as const)
  for (const [i, idea] of ideas.entries()) {
    let version = project
    let complete = true
    for (const scope of plan) {
      const before = version
      const selection = scoped(before, scope)
      const edits = scope.setting
        ? settingEdits(before, scope)
        : scope.mixer
          ? automate(before, scope)
          : develop(
              before,
              before === project ? score : scoreMap(before),
              selection,
              { ...scope, seed: i + 3 },
              idea,
            )
      if (!edits.length) {
        if (scope.direction === 'rest') continue
        complete = false
        break
      }
      if (scope.direction === 'air' && !scope.firstBar && !scope.lastBar && !scope.section) {
        // Keep the shared mix insert untouched if only a subset of it was selected.
        const tracks = new Set(edits.flatMap((e) => (e.op === 'replace' ? [e.track] : [])))
        if (!project.production?.timeline)
          for (const t of project.tracks)
            if (tracks.has(t.id))
              edits.push({
                op: 'track',
                track: t.id,
                set: {
                  cutoff: Math.min(16000, t.cutoff * 1.22),
                  delay: Math.max(t.delay, 0.22),
                  release: Math.max(t.release, 0.45),
                },
              } as Edit)
      }
      version = applyEdits(before, edits)
      const rows = noteView(before, changes(before, version))
      if (!rows.length) {
        complete = false
        break
      }
      if (
        rows.some((r) => r.step != null && (r.step < scope.from! - 1e-6 || r.step >= (scope.to ?? Infinity)))
      )
        throw Error('Edit outside requested range')
      if (rows.some((r) => scope.exclude?.includes(r.track))) throw Error('Protected part')
      if (rows.some((r) => r.track === 'drums' && scope.protectedKeys?.includes(r.pitch!)))
        throw Error('Protected drum')
      if (
        scope.drumKeys?.length &&
        rows.some((r) => r.track === 'drums' && !scope.drumKeys!.includes(r.pitch!))
      )
        throw Error('Protected drum')
      if (scope.direction === 'denser' || scope.direction === 'sparser') {
        if ((size(version) - size(before)) * (scope.direction === 'denser' ? 1 : -1) <= 0) {
          complete = false
          break
        }
      }
    }
    if (!complete) continue
    const rows = noteView(project, changes(project, version))
    if (!rows.length) {
      continue
    }
    const issue = auditWords(project, brief, rows).violations[0]
    if (issue) throw Error('Bar ' + issue.bar + ' · ' + issue.reason + ' · ' + issue.id)
    if (auditPlan(project, plan, rows).protectedChanges) throw Error('Candidate violates the requested scope')
    if (JSON.stringify(version) === JSON.stringify(project)) continue
    const key = JSON.stringify(version)
    if (seen.has(key)) continue
    seen.add(key)
    next = addVersion(next, version, {
      revision,
      parent,
      author,
      label:
        label.slice(0, 69) +
        ' · ' +
        (scope.setting
          ? actionLabel(scope, false)
          : plan.length > 1
            ? 'Plan ' + seen.size
            : scope.direction
              ? scope.direction + (scope.gainDb != null ? ' ' + scope.gainDb + ' dB' : ' ' + seen.size)
              : idea.replaceAll('_', ' ')),
    })
    feedback.push({
      label: next.at(-1)!.label,
      changes: rows.length,
      parts:
        scope.setting && scope.targetLane
          ? [scope.targetLane]
          : [...new Set(rows.map((r) => (r.track === 'project' ? (r.lane ?? 'project') : r.track)))],
      notesDelta: size(version) - initialSize,
      gainDb: plan.length === 1 ? scope.gainDb : undefined,
    })
    if (seen.size === 3 || plan.every((x) => x.direction === 'trim' || x.mixer || x.setting)) break
  }
  if (!seen.size) throw Error('No editable passage for this request')
  return {
    tree: next,
    intent,
    plan,
    feedback,
    branches: next.slice(tree.length + 1).map(({ project: _, ...info }) => info),
  }
}
