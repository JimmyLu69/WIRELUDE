import type { Project, Edit } from './types.ts'
import { changes, noteView } from './cherry.ts'
import { applyEdits } from './core.ts'
import { scoreMap } from './score-map.ts'
import { scoped, type Scope } from './committee.ts'
import { type Passage, passage } from './passage.ts'
import { develop } from './develop.ts'
import { addVersion, type Version } from './versions.ts'
const labels = [
  ['intro', /intro|前奏/i],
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
  ['pad', 'pads?|strings|铺底|鋪底|弦乐|弦樂'],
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
  const body = text
    .trim()
    .toLowerCase()
    .replace(/[，。；]/g, ',')
    .replace(/\bbass drum\b/g, 'kick')
    .replace(/低音鼓/g, '底鼓')
  const sections = labels.filter(([, re]) => re.test(body))
  if (sections.length > 1) throw Error('Choose one section at a time')
  const section = sections[0]?.[0]
  const nth = body.match(
    /第\s*(\d+|[一二三四五六七八九十两兩]+)\s*(?:段|次|个|個)?\s*(?:前奏|主歌|副歌|桥段|橋段|尾奏|drop)/,
  )
  const occurrence = nth ? barCount(nth[1]) : /\bsecond\b/.test(body) ? 2 : /\bthird\b/.test(body) ? 3 : 1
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
  const db = body.match(/([+\-−]?\s*\d+(?:\.\d+)?)\s*(?:db|分贝|分貝)/)
  const down =
    /减小|减少|调低|降低|下降|减弱|下调|太抢|太响|压低|quieter|lower|turn down|reduce|decrease|cut\b/.test(
      body,
    )
  const up = /增大|增加|提高|调高|上调|大一点|louder|raise|boost|increase|turn up/.test(body)
  let gainDb: number | undefined
  let direction: Passage['direction']
  if (db || /太抢|太响|quieter|louder|音量/.test(body)) {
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
  } else if (/密一点|更密|密集|打密|密度增|denser|busier|more hits/.test(body)) direction = 'denser'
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
    throw Error('Specify a part, section or bar range')
  if (!parts.size && exclude.size && !/其他|其余|rest|others/.test(body))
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
export function previewBrief(p: Project, text: string) {
  const score = scoreMap(p),
    opts = readBrief(text, score.sections.length, score.music.form)
  const scope = passage(p, score, opts)
  return {
    ...scope,
    firstBar:
      opts.firstBar ??
      score.music.form.find((f) => f.label === opts.section && f.occurrence === opts.occurrence)?.from ??
      1,
    lastBar:
      opts.lastBar ??
      score.music.form.find((f) => f.label === opts.section && f.occurrence === opts.occurrence)?.to ??
      score.sections.length,
  }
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
  const intent = readBrief(brief, score.sections.length, score.music.form)
  const scope: Scope = passage(project, score, { ...intent, from: 0, seed: 3 })
  const selection = scoped(project, scope)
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
    const edits = develop(project, score, selection, { ...scope, seed: i + 3 }, idea)
    if (!edits.length) continue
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
    const version = applyEdits(project, edits)
    const rows = noteView(project, changes(project, version))
    if (!rows.length) continue
    if (rows.some((r) => r.step != null && (r.step < scope.from! - 1e-6 || r.step >= (scope.to ?? Infinity))))
      throw Error('Edit outside requested range')
    if (rows.some((r) => scope.exclude?.includes(r.track))) throw Error('Protected part')
    if (
      scope.drumKeys?.length &&
      rows.some((r) => r.track === 'drums' && !scope.drumKeys!.includes(r.pitch!))
    )
      throw Error('Protected drum')
    if (scope.direction === 'denser' || scope.direction === 'sparser') {
      if ((size(version) - initialSize) * (scope.direction === 'denser' ? 1 : -1) <= 0) continue
    }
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
        (scope.direction
          ? scope.direction + (scope.gainDb != null ? ' ' + scope.gainDb + ' dB' : ' ' + seen.size)
          : idea.replaceAll('_', ' ')),
    })
    feedback.push({
      label: next.at(-1)!.label,
      changes: rows.length,
      parts: [...new Set(rows.map((r) => (r.track === 'project' ? (r.lane ?? 'project') : r.track)))],
      notesDelta: size(version) - initialSize,
      gainDb: scope.gainDb,
    })
    if (seen.size === 3 || scope.direction === 'trim') break
  }
  if (!seen.size) throw Error('No editable passage for this request')
  return {
    tree: next,
    intent,
    feedback,
    branches: next.slice(tree.length + 1).map(({ project: _, ...info }) => info),
  }
}
