import { resolvePart, type melodyChoice } from './melodic-role.ts'
import { voices } from './production.ts'
import type { Edit, Project } from './types.ts'
import type { Passage } from './passage.ts'

const names: Record<string, (typeof voices)[number]> = {
  单簧管: 'clarinet',
  單簧管: 'clarinet',
  黑管: 'clarinet',
  钢琴: 'piano',
  鋼琴: 'piano',
  吉他: 'guitar',
  弦乐: 'strings',
  弦樂: 'strings',
  小提琴: 'violin',
  大提琴: 'cello',
  竖琴: 'harp',
  小号: 'trumpet',
  竹笛: 'dizi',
  笛子: 'dizi',
  古筝: 'guzheng',
  古琴: 'guqin',
  二胡: 'erhu',
  琵琶: 'pipa',
  尺八: 'shakuhachi',
  人声: 'choir',
  合唱: 'choir',
  木管: 'winds',
  长笛: 'pipe',
  低音提琴: 'doubleBass',
  电贝斯: 'electricBass',
}
function voice(s: string) {
  return Object.hasOwn(names, s) ? names[s] : voices.find((v) => v.toLowerCase() === s.toLowerCase())
}
export function plainRequest(raw: string, bars: number) {
  const text = raw
    .trim()
    .replace(
      /(?:[,，。;；\s]*)(?:(?:其他|其它|其余|其餘|别的)(?:都|全部|保持)?(?:不动|不動|不变|不改|原样)|(?:leave|keep) (?:everything|all) else (?:alone|unchanged|untouched))[。.!！ ]*$/i,
      '',
    )
    .trim()
  const strict = text !== raw.trim()
  if (strict && !text) throw Error('请指定要改的声部和动作')
  if (/^(?:这个|这组)?鼓(?:组)?(?:融入不进去|融不进去|太突出|太响|有点突兀)了?[。!！]?$/.test(text))
    return { text: '鼓降低2dB', strict, inferred: true }
  if (/^(?:后面|后边|结尾|尾段)(?:太吵|太响|有点吵)了?[。!！]?$/.test(text))
    return { text: '最后' + Math.min(4, bars) + '小节整体降低2dB', strict, inferred: true }
  return { text, strict, inferred: false }
}

// Whole-lane settings must match the entire request. Do not silently broaden a range.
export function laneRequest(
  p: Project,
  text: string,
  choice: ReturnType<typeof melodyChoice>,
): Passage | undefined {
  const line = text.trim().replace(/[。.!！]$/, '')
  const selected = line.match(/^@\[([^\]]+)\]\s+(.+)$/)
  if (selected) {
    const standalone = /^(?:换成|改成|换为|混响)/.test(selected[2])
    const scope = laneRequest(p, standalone ? '@[' + selected[1] + ']' + selected[2] : selected[2], choice)
    if (scope && scope.targetLane !== selected[1]) throw Error('指定轨道与指令中的声部不同，请核对目标')
    return scope
  }
  const swap =
    line.match(/^(?:请)?(?:把|将)?(.+?)(?:的音色|的乐器)?(?:换成|改成|换为|换到|換成|改為)\s*(\S+)$/i) ??
    line.match(/^(?:switch|change|replace)\s+(?:the )?(.+?)\s+(?:to|with)\s+(?:a |an )?(\w+)$/i)
  const less =
    line.match(
      /^(?:请)?(?:把|让|将)?(.+?)(?:的)?混[响響](?:再)?(?:(?:少|小|轻)一?[点點]|(?:减少|减小|降低|调低|減少)\s*(\d+(?:\.\d+)?)\s*[%％])$/,
    ) ?? line.match(/^(?:a (?:bit|little) )?less reverb (?:on|for) (?:the )?(.+)$/i)
  if (!swap && !less) {
    if (/混[响響].*(?:少一?[点點]|减少)|换成|換成|换为/.test(line))
      throw Error('请指定一条乐器轨，音色或房间混响会作用于整轨')
    return
  }
  const target = (swap ?? less)![1].trim()
  const lanes = p.production?.timeline?.lanes ?? []
  const source = voice(target)
  const role = /^(?:主?旋律|lead|(?:main )?melody)$/i.test(target)
    ? 'lead'
    : /^(?:伴奏|pad|accompaniment)$/i.test(target)
      ? 'pad'
      : /^(?:鼓组?|drums?)$/i.test(target)
        ? 'drums'
        : /^(?:贝斯|bass)$/i.test(target)
          ? 'bass'
          : undefined
  const matches = lanes.filter(
    (l) =>
      !['mix', 'group', 'sample'].includes(l.source) &&
      (role
        ? resolvePart(l, choice) === role
        : source
          ? source === l.source
          : l.name.toLowerCase() === target.toLowerCase() || '@[' + l.id + ']' === target),
  )
  const named = matches.filter((l) =>
    [target, source].some((s) => s?.toLowerCase() === l.name.trim().toLowerCase()),
  )
  const candidates = !role && named.length === 1 ? named : matches
  if (candidates.length !== 1)
    throw Error(
      candidates.length
        ? '匹配到多条轨道，请用 @[轨道ID] 指定一条'
        : '找不到对应的独立乐器轨，请先指定轨道或主旋律',
    )
  const l = candidates[0]
  if (l.locked || l.frozen || p.tracks.some((t) => t.locked && (t.id === l.from || t.id === l.source)))
    throw Error('请先解锁或解冻目标轨道')
  const scope: Passage = { request: text, parts: [resolvePart(l, choice)], targetLane: l.id, from: 0 }
  if (swap) {
    const next = voice(swap[2])
    if (!next || ['membrane', 'rustykit', 'drumRoom'].includes(next) || resolvePart(l, choice) === 'drums')
      throw Error('请选择有音高的内置乐器，例如单簧管、钢琴或小提琴')
    if (l.bank || l.pack) throw Error('请先在轨道上移除外部音色库')
    if (next === l.source) throw Error('当前已使用这个音色')
    scope.setting = { source: next }
  } else {
    const reduction = less![2] ? Number(less![2]) : 25
    if (!(reduction > 0 && reduction <= 100)) throw Error('混响减少比例需大于 0 且不超过 100%')
    const slots = l.chain.flatMap((f, i) => (f.kind === 'reverb' && !f.bypass && f.amount > 0 ? [i] : []))
    if (slots.length > 1) throw Error('有多个混响，请明确设置一个插槽的湿声比例，例如插槽 2 湿声 30%')
    const room = voices.some((v) => v === l.source) && l.room > 0
    const send = lanes.find((row) => row.id === l.send)
    if (send?.chain.some((f) => f.kind === 'reverb' && !f.bypass && f.amount > 0))
      throw Error('轨道有共用混响，请在发送旋钮或房间混响中明确选择')
    if (room && slots.length) throw Error('轨道同时有房间混响和插入混响，请在轨道上选择房间或指定插槽')
    if (!room && slots.length !== 1) throw Error('请指定一条带房间混响或单个混响效果器的轨道')
    const amount = room ? l.room : l.chain[slots[0]].amount
    scope.setting = {
      room: +(amount * (1 - reduction / 100)).toFixed(6),
      ...(!room ? { slot: slots[0] } : {}),
    }
  }
  return scope
}
export function settingEdits(p: Project, o: Passage): Edit[] {
  const value = structuredClone(p.production)
  const l = value?.timeline?.lanes.find((l) => l.id === o.targetLane)
  const set = o.setting
  if (!value || !l || !set) throw Error('Unknown instrument lane')
  if ('source' in set) {
    if (l.source === 'lead' || l.source === 'bass' || l.source === 'pad') {
      const part = l.source
      l.from = part
      for (const clip of l.clips) {
        const override = clip.patternNotes?.[part]
        if (override) {
          clip.localNotes = true
          clip.notes = structuredClone(override)
        } else if (clip.localNotes || clip.notes.length) {
          clip.localNotes = false
          clip.notes = []
        }
      }
    }
    l.source = set.source
  } else if (set.slot != null) l.chain[set.slot].amount = set.room
  else l.room = set.room
  return [{ op: 'production', value }]
}

export function actionLabel(o: Passage, zh: boolean) {
  const set = o.setting
  if (set && 'source' in set)
    return '→ ' + (zh ? (Object.keys(names).find((n) => names[n] === set.source) ?? set.source) : set.source)
  if (set) return (zh ? '混响' : 'Reverb') + ' → ' + +(set.room * 100).toFixed(2) + '%'
  const label = zh
    ? (
        { rewrite: '重写音高', denser: '增加密度', sparser: '减少密度', trim: '调整音量' } as Record<
          string,
          string
        >
      )[o.direction ?? '']
    : ''
  return [
    o.inferred ? (zh ? '推测，先试听' : 'Inferred · audition first') : '',
    label || o.direction,
    o.strict ? (zh ? '其余不动' : 'Keep others') : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function briefHelp(message: string, zh: boolean) {
  if (!zh) return message
  const reason = /No editable passage/.test(message)
    ? '范围内没有可调整的音符，请检查休止、锁定状态或密度'
    : /[\u4e00-\u9fff]/.test(message)
      ? message
      : /lock|frozen/i.test(message)
        ? '请先解锁或解冻目标轨道'
        : /protected|scope/i.test(message)
          ? '请求与保护范围冲突，请缩小改动范围'
          : /bar|range|section/i.test(message)
            ? '请检查小节范围或指定已有的段落'
            : /part|lane/i.test(message)
              ? '请指定可编辑的声部或轨道'
              : '未听懂这条指令，请指定声部和动作'
  return (
    reason +
    '。可以试试「第1到4小节让鼓更密，其他不动」「重写第1到4小节的主旋律」「保留主旋律，把伴奏写得更稀」。'
  )
}
