import type { Project } from './types.ts'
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
const parts = [
  ['drums', /drums?|鼓/i],
  ['bass', /\bbass\b|贝斯|貝斯|低音/i],
  ['pad', /pads?|strings|铺底|弦乐|弦樂/i],
  ['lead', /\blead\b|melody|旋律/i],
] as const
const englishCounts = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
]
function barCount(word: string | undefined) {
  if (!word) return 1
  if (/^\d+$/.test(word)) return Number(word)
  const digits = '零一二三四五六七八九'
  const cn = word.replace('两', '二').replace('兩', '二')
  if (cn.length === 1 && digits.includes(cn)) return digits.indexOf(cn)
  const tens = cn.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/)
  return tens
    ? (digits.indexOf(tens[1]) || 1) * 10 + digits.indexOf(tens[2])
    : englishCounts.indexOf(word.toLowerCase())
}
export function readBrief(
  text: string,
  bars: number,
  form?: ReturnType<typeof scoreMap>['music']['form'],
): Passage {
  const keep =
    /(preserve|keep|leave|protect)(?: the)? (?:lead|melody)|(?:保留|不改|保持|保护)主?旋律|主?旋律(?:不动|不变|不變|不改)/i
  const body = text.replace(keep, '')
  const section = labels.find(([, re]) => re.test(body))?.[0]
  const nth = body.match(
    /第\s*(\d+|[一二三四五六七八九十两兩]+)\s*(?:段|次|个|個)?\s*(?:前奏|主歌|副歌|桥段|橋段|尾奏|drop)/i,
  )
  const occurrence = nth ? barCount(nth[1]) : /\bsecond\b/i.test(body) ? 2 : /\bthird\b/i.test(body) ? 3 : 1
  const selected = parts.filter(([, re]) => re.test(body)).map(([name]) => name)
  const range = body.match(/(?:bars?\s*|第\s*)(\d+)\s*(?:[-–—到至]|to)\s*(\d+)/i)
  const last = body.match(
    /(?:\b(?:last|final)|最后|最後|末尾)\s*([一二三四五六七八九十两兩]+|\d+|[a-z]+)?\s*(?:bars?\b|小节|小節)/i,
  )
  const count = last ? barCount(last[1]) : 0
  const span = section && form?.find((f) => f.label === section && f.occurrence === occurrence)
  const end = span?.to ?? bars
  const single = body.match(/\bbar\s+(\d+)\b/i) ?? body.match(/第\s*(\d+)\s*小[节節]/)
  if (
    !text.trim() ||
    (!section &&
      !selected.length &&
      !last &&
      !range &&
      !single &&
      !keep.test(text) &&
      !/variations?|versions?|arrang|编曲|版本|变奏|變奏/i.test(text))
  )
    throw Error('Specify a part, section or bar range')
  if (last && (count < 1 || count > end - (span?.from ?? 1) + 1)) throw Error('Choose a shorter range')
  return {
    section,
    occurrence,
    parts: selected.length ? selected : undefined,
    preserveMelody: keep.test(text),
    firstBar: range ? +range[1] : count ? end - count + 1 : single ? +single[1] : undefined,
    lastBar: range ? +range[2] : count ? end : single ? +single[1] : undefined,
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
    const version = applyEdits(project, edits)
    const key = JSON.stringify(version)
    if (seen.has(key)) continue
    seen.add(key)
    next = addVersion(next, version, {
      revision,
      parent,
      author,
      label: label.slice(0, 69) + ' · ' + idea.replaceAll('_', ' '),
    })
    if (seen.size === 3) break
  }
  if (!seen.size) throw Error('No editable passage for this request')
  return { tree: next, branches: next.slice(tree.length + 1).map(({ project: _, ...info }) => info) }
}
