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
    .replace(/不要改变|不要修改|不要變動|不要改變/g, '不要动')
    .replace(/打击乐|打擊樂|percussion/g, 'drums')
    .replace(/克制|收敛|安静|安靜|restrained|quiet\b/g, 'quieter')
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
  if ((body.match(/\d+(?:\.\d+)?\s*(?:db|分贝|分貝)/g)?.length ?? 0) > 1)
    throw Error('Separate each gain and part with a comma')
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
  } else if (/密一点|更密|密集|打密|密度增|加密|denser|busier|more hits/.test(body)) direction = 'denser'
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
// Plan against the original bar map so earlier edits cannot move the scope of later clauses.
export function directorPlan(p: Project, text: string, score = scoreMap(p)) {
  const raw = text
    .trim()
    .replace(/\bbass drum\b/gi, 'kick')
    .replace(/低音鼓/g, '底鼓')
  const clauses = raw
    .split(/[,，。;；\n]|(?:\.\s+)|(?:\s+then\s+)|然后|接着/i)
    .map((v) => v.trim())
    .filter(Boolean)
  // A prohibition is never a requested edit. Resolve protected time intervals
  // independently, then subtract them from every allowed passage.
  const blocks: string[] = [],
    holds: string[] = [],
    steps: string[] = []
  for (const phrase of clauses) {
    const negative =
      /(?:不要|别|別|禁止|不许|不准|不用|不改|不动|不動|不变|不變|do not\b|don['’]t\b|never\b|without\b)/i.test(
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
    if (timed) {
      if (voices.some(([, re]) => new RegExp('(?<![a-z])(?:' + re + ')(?![a-z])', 'i').test(phrase)))
        throw Error('Separate protected bars and protected parts')
      blocks.push(phrase)
    } else {
      const targets = voices.flatMap(([, expr]) =>
        [...phrase.matchAll(new RegExp('(?<![a-z])(?:' + expr + ')(?![a-z])', 'gi'))].map((m) => m[0]),
      )
      if (!targets.length) throw Error('Specify protected bars or parts')
      for (const name of targets) holds.push('保留' + name)
    }
  }
  if (!steps.length) throw Error('Only protection was requested. No changes made.')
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
  for (const word of blocks.flatMap(barItems)) {
    const b = readBrief(word, score.sections.length, score.music.form)
    const span =
      b.section && score.music.form.find((f) => f.label === b.section && f.occurrence === b.occurrence)
    if (b.section && !span) throw Error('Unknown protected section')
    const first = b.firstBar ?? (span ? span.from : undefined),
      last = b.lastBar ?? (span ? span.to : first)
    if (!first || !last) throw Error('Choose protected bars')
    for (let i = first; i <= last; i++) guarded.add(i)
  }
  for (let s of steps) {
    const entry =
      s.match(
        /(?:从|從|自)?第\s*(\d+|[一二三四五六七八九十两兩]+)\s*小[节節]\s*(?:开始|開始|起)\s*(加入|进入|進入|引入|加上)?/,
      ) ??
      s.match(
        /\b(?:starting (?:at|from)|from|starting in|beginning (?:at|in))\s+bar\s+(\d+)(?:\s+(?:onwards?|to the end))?/i,
      )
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
      const o = parse(item)
      if (/静音|靜音|\bmute\b|\bsilence\b/i.test(item) && !/drop to silence/i.test(item))
        Object.assign(o, { direction: 'rest' })
      if (/突然安静|突然安靜|drop to silence/i.test(item))
        Object.assign(o, { direction: 'trim', gainDb: -16 })
      plan.push(o)
    }
  }
  if (!plan.length || plan.length > 12) throw Error('Use 1–12 instructions')
  const result = plan.flatMap((o) => {
    const scope = passage(p, score, { ...o, from: 0 })
    if (!guarded.size) return [scope]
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
      while (i <= hi && !guarded.has(i)) i++
      parts.push(passage(p, score, { ...o, from: 0, firstBar, lastBar: i - 1 }))
    }
    if (!parts.length) throw Error('Requested range is protected')
    return parts
  })
  if (result.length > 48) throw Error('Too many split passages')
  return result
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
  const scope: Scope = passage(project, score, { ...intent, from: 0, seed: 3 })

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
      const edits = develop(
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
        (plan.length > 1
          ? 'Plan ' + seen.size
          : scope.direction
            ? scope.direction + (scope.gainDb != null ? ' ' + scope.gainDb + ' dB' : ' ' + seen.size)
            : idea.replaceAll('_', ' ')),
    })
    feedback.push({
      label: next.at(-1)!.label,
      changes: rows.length,
      parts: [...new Set(rows.map((r) => (r.track === 'project' ? (r.lane ?? 'project') : r.track)))],
      notesDelta: size(version) - initialSize,
      gainDb: plan.length === 1 ? scope.gainDb : undefined,
    })
    if (seen.size === 3 || plan.every((x) => x.direction === 'trim')) break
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
