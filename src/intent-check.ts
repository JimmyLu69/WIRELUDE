import { conductor } from './conductor.ts'
import type { noteView } from './cherry.ts'
import type { Project } from './types.ts'

// Read the user's words again, without consulting the generated plan or its
// protectedBars. Only unambiguous constraints apply to the entire batch.
export function auditWords(p: Project, raw: string, rows: ReturnType<typeof noteView>) {
  const clock = conductor(p.production?.timeline ?? { bars: p.patch?.bars ?? 8 }, p.bpm)
  const bars = clock.markers.length
  const spoken =
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen'.split(
      ' ',
    )
  const toInt = (s: string) =>
    Number(s) ||
    (spoken.indexOf(s.toLowerCase()) > 0 && spoken.indexOf(s.toLowerCase())) ||
    '零一二三四五六七八九十'.indexOf(s.replace(/[两兩]/, '二'))
  const blocked = new Set<number>()
  let expected: { first: number; last: number } | undefined
  const clauses = raw
    .split(/[,，。;\n；]/)
    .map((x) => x.trim())
    .filter(Boolean)
  for (const s of clauses) {
    if (
      !/do not change anything|don't change anything|protect (?:all )?bars|不要改动|不要动|别动|别碰|不要碰|保持原[样樣]|不许改|不要修改/i.test(
        s,
      )
    )
      continue
    if (/drum|kick|hat|bass|lead|melody|pad|snare|鼓|贝斯|镲|提琴|钢琴|旋律|铺底|@\[/i.test(s)) continue
    const count = s.match(/(前|后|最后|最後)\s*([\d一二两三四五六七八九十]+)\s*小[节節]/)
    if (count) {
      const n = toInt(count[2])
      if (n > 0 && n <= bars) for (let j = 0; j < n; j++) blocked.add(count[1] === '前' ? j + 1 : bars - j)
    }
    const rel = s.match(
      /\b(before|after)\s+bar\s+([a-z]+|\d+)\b|第\s*(\d+|[一二三四五六七八九十两兩])\s*小[节節]之?([前后後])/i,
    )
    if (rel) {
      const n = toInt(rel[2] ?? rel[3])
      if (n > 0)
        for (let i = 1; i <= bars; i++)
          if (/before|前/i.test(rel[1] ?? rel[4]) ? i < n : i > n) blocked.add(i)
    }
  }
  const mentions = raw.match(/\bbars?\b|小[节節]/gi) ?? []
  const m = raw
    .trim()
    .match(
      /^(?:(?:in|only|the)\s+|只在|在)*(?:(first|last|final)\s+([a-z]+|\d+)\s+bars?\b|(最后|前|后)(\d+|[一二三四五六七八九十两兩])小节)/i,
    )
  if (
    m &&
    mentions.length === 1 &&
    !/副歌|主歌|桥段|chorus|verse|bridge|then\b|然后|[。；;\n]|whole|entire|整首|全曲|保护|不动|不要|别动|别碰|別動|别改|不改|保留|保持原样|不许改|keep|protect|preserve|leave/i.test(
      raw,
    )
  ) {
    const n = toInt(m[2] ?? m[4])
    if (n > 0 && n <= bars)
      expected = /first|前/i.test(m[1] ?? m[3]) ? { first: 1, last: n } : { first: bars - n + 1, last: bars }
  }
  const reverse = raw.match(/倒[数數]\s*第?\s*([\d一二两三四五六七八九十]+)\s*(?:个|個)?小[节節]/)
  if (reverse && mentions.length === 1 && clauses.length === 1 && !/别|不要|不动|保护|保留|保持/.test(raw)) {
    const n = toInt(reverse[1])
    if (n > 0 && n <= bars) expected = { first: bars + 1 - n, last: bars + 1 - n }
  }
  const prohibited = new Set<string>()
  for (const s of clauses) {
    if (
      !/不想|没(?:有)?(?:让|说|必要)|无[需须]|先不|不是要|不建议|不太希望|不考虑|不把|不让|不静音|取消|撤回/.test(
        s,
      ) ||
      /小节|副歌|主歌|桥段/.test(s)
    )
      continue
    if (/鼓/.test(s)) prohibited.add('drums')
    if (/贝斯|貝斯|低音/.test(s)) prohibited.add('bass')
    if (/主旋律/.test(s)) prohibited.add('lead')
  }
  const violations: { id: string; bar: number; reason: string }[] = []
  const cutoffs = Array.from(
    raw.matchAll(/(\d+(?:\.\d+)?)\s*(k|千)?\s*(?:hz|赫兹|赫茲)/gi),
    (m) => Number(m[1]) * (m[2] ? 1000 : 1),
  )
  const width = raw.match(/(?:stereo width|立体声宽度)\s*(?:to|设为|设成|调到)\s*(\d+(?:\.\d+)?)\s*%/i)
  const keepEnd = raw.match(
    /(?:最后|最後)([\d一二两三四五六七八]+)拍(?:不动|保留)|(?:keep|leave) (?:the )?(?:last|final) (\w+) beats? unchanged/i,
  )
  const beats = keepEnd ? toInt(keepEnd[1] ?? keepEnd[2]) : 0
  const relWidth = raw.match(/(?:narrow(?:er)?|reduce)\b[^,，;。]*?\bby\s*([\d.]+)\s*%/i)
  // Check the original wording independently. A correctly parsed companion
  // parameter must not mask the omission of another field on the same insert.
  const slots = [...raw.matchAll(/(?:插槽|效果器|\b(?:slot|insert))\s*#?\s*(\d+)/gi)]
  const singleSlot = slots.length === 1
  // A comma can introduce another parameter of the same slot. Keep those
  // continuations without importing a separate instrument's gain request.
  const slotText = singleSlot
    ? clauses
        .filter(
          (s) =>
            s.includes(slots[0][0]) ||
            /^(?:and\s+|以及|和|并)?(?:(?:gain|threshold|ratio|depth|feedback|freq(?:uency)?|attack|release|delay|decay|q)(?![a-z])|增益|阈值|閾值|压缩比|深度|反馈|频率|頻率|中心频率|品质因数|起音|释放|釋放|延迟|衰减时间)/i.test(
              s,
            ),
        )
        .join(' ')
    : raw
  const dbFields = [
    ...slotText.matchAll(
      /(gain|增益|threshold|阈值|閾值)\s*(?:to|at|设为|调到|设置为|为)?\s*[:：=]?\s*([+−-]?[.\d]+)\s*(?:db|分贝)/gi,
    ),
  ]
  const ratio = slotText.match(
    /(?:ratio|压缩比)\s*(?:to|at|设为|调到|设置为|为)?\s*[:：=]?\s*([.\d]+)(?:\s*[:：]\s*([.\d]+))?/i,
  )
  const depth = slotText.match(
    /(?:feedback|depth|反馈|深度)\s*(?:to|at|设为|调到|设置为|为)?\s*[:：=]?\s*([.\d]+)\s*%/i,
  )
  const q = slotText.match(
    /(?:\bQ(?:值)?|品质因数)\s*(?:to|at|设为|调到|设置为|为)?\s*[:：=]?\s*(\d+(?:\.\d+)?|\.\d+)/i,
  )
  const hz = slotText.match(
    /(?:frequency|freq|频率|頻率)\s*(?:to|at|设为|调到|设置为|为)?\s*[:：=]?\s*([.\d]+)\s*(k|千)?(?:hz|赫兹)/i,
  )
  const timing = [
    ...slotText.matchAll(
      /(attack|release|起音|释放|釋放|delay time|delay|延迟时间|延迟|decay|衰减时间)\s*(?:to|at|设为|调到|设置为|为)?\s*[:：=]?\s*([.\d]+)\s*(ms|毫秒|s|秒)/gi,
    ),
  ]
  for (const row of rows) {
    const move = row.mixMove
    const a = row.step == null ? undefined : clock.barAt(row.step) + 1
    const z = move ? clock.barAt(move.to - 1e-6) + 1 : a
    const fault = (reason: string) => violations.push({ id: row.id, bar: a ?? 0, reason })
    if (
      beats > 0 &&
      !/第|bars?\s+\d+\s*-/i.test(raw) &&
      row.step != null &&
      row.step >= clock.span - (beats * 16) / clock.markers.at(-1)!.unit
    )
      fault('protected final beats')
    if (
      move?.kind === 'width' &&
      relWidth &&
      clauses.length === 1 &&
      Math.abs(move.amount + Number(relWidth[1]) / 100) > 1e-5
    )
      fault('relative width')
    if (move?.kind === 'insert' && (singleSlot || clauses.length === 1)) {
      if (singleSlot && move.slot !== Number(slots[0][1]) - 1) fault('wrong insert slot')
      for (const [, name, value] of dbFields) {
        const field = /^(gain|增益)$/i.test(name) ? 'gain' : 'threshold'
        if (move.settings?.[field] !== Number(value.replace('−', '-'))) fault('missing requested ' + field)
      }
      if (ratio && Math.abs((move.settings?.ratio ?? 0) - Number(ratio[1]) / Number(ratio[2] ?? 1)) > 1e-8)
        fault('missing requested ratio')
      if (depth && move.settings?.depth !== Number(depth[1]) * 0.01) fault('missing requested depth')
      if (q && move.settings?.q !== Number(q[1])) fault('missing requested Q')
      if (hz && move.settings?.frequency !== Number(hz[1]) * (hz[2] ? 1000 : 1))
        fault('missing requested frequency')
      for (const [, name, value, unit] of timing) {
        const field = /^(attack|起音)$/i.test(name)
          ? 'attack'
          : /^(release|释放|釋放)$/i.test(name)
            ? 'release'
            : /^(decay|衰减时间)$/i.test(name)
              ? 'decay'
              : 'at'
        const seconds = /^(s|秒)$/i.test(unit)
        const inMs = field === 'attack' || field === 'release'
        const factor = inMs ? (seconds ? 1000 : 1) : seconds ? 1 : 0.001
        if (move.settings?.[field] !== Number(value) * factor) fault('missing requested ' + field)
      }
    }
    if (prohibited.has(move?.part ?? row.track)) fault('excluded by original wording')
    if (a != null && z != null) {
      if (expected && (a < expected.first || z > expected.last)) fault('outside written range')
      if (blocked.size)
        for (let i = a; i <= z; i++)
          if (blocked.has(i)) {
            fault('protected by original wording')
            break
          }
    } else if (expected || blocked.size) fault('unbounded change')
    if (move?.kind === 'saturation' && /\bno\s+saturation\b|不要.*饱和/i.test(raw))
      fault('negated saturation')
    if (
      move?.kind === 'width' &&
      width &&
      clauses.length === 1 &&
      Math.abs(move.amount + 1 - Number(width[1]) / 100) > 0.0001
    )
      fault('absolute width')
    if (
      move?.kind === 'filter' &&
      cutoffs.length &&
      clauses.length === 1 &&
      move.frequency !== cutoffs.at(-1)
    )
      fault('destination frequency')
  }
  return { blocked: [...blocked], expected, checked: rows.length, violations: violations.slice(0, 8) }
}
