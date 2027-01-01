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
  let text = raw
    .trim()
    .replace(
      /(?:[,，。;；\s]*)(?:(?:其他|其它|其余|其餘|别的)(?:都|全部|保持)?(?:不动|不動|不变|不改|原样)|(?:leave|keep) (?:everything|all) else (?:alone|unchanged|untouched))[。.!！ ]*$/i,
      '',
    )
    .trim()
  const strict = text !== raw.trim()
  // Normalize corrections before shortcut actions (including named tracks).
  text = text
    .replace(/撤銷/g, '撤销')
    .replace(/前([\d一二三四五六七八九十两兩]+)小[节節](?:先)?(?:保持原[样樣]|别碰|不要碰)/g, '前$1小节别动')
    .replace(
      /(?:没(?:有)?(?:说|說)(?:要|过要)?|没(?:有)?让你|并不是要|不是要|没(?:有)?必要|无[需须]|無[需須]|不太希望|不建议|不考[虑慮]|(?:暂时|先|可以)不(?=把|让|静音|降低|提高|加|调)|不(?=把|让|静音|降低|提高|加密|调低|调高))/g,
      '不想',
    )
  // Removing a mute is a mixer request. Let mixRequest require the
  // existing automation, preserving the original clause for that check.
  const withdrawal = text.replace(/(?:取消|撤销)(?=[^，,。;；\n]*[静靜]音)/g, '')
  if (
    /取消|撤[回销]|算了|作废|作廢|收回|不想不想|先不做|还是不要|先别改了|never mind|scratch that|cancel (?:it|that)/i.test(
      withdrawal,
    )
  )
    throw Error('已取消这条指令，没有改动。请单独说明需要保留的操作。')
  if (strict && !text) throw Error('请指定要改的声部和动作')
  if (/^(?:这个|这组)?鼓(?:组)?(?:融入不进去|融不进去|太突出|太响|有点突兀)了?[。!！]?$/.test(text))
    return { text: '鼓降低2dB', strict, inferred: true }
  if (/^(?:后面|后边|结尾|尾段)(?:太吵|太响|有点吵)了?[。!！]?$/.test(text))
    return { text: '最后' + Math.min(4, bars) + '小节整体降低2dB', strict, inferred: true }
  // A missing range normally means the entire piece. Reject unresolved
  // boundaries before clause splitting, including in protection clauses.
  // Only consume a beat range when the corresponding action actually
  // supports it. Unresolved time words must never widen to the whole song.
  const scope = text
    .replace(
      /(?:attack|release|decay|delay time|起音|释放|釋放|衰减时间|延迟时间)\s*(?:to|at|设为|调到|设置为|为)?\s*[:：=]?\s*(?:\d+(?:\.\d+)?|\.\d+)\s*(?:seconds?|秒|s)(?![a-z])/gi,
      '',
    )
    .replace(/(?:最后|最後)[\d一二两三四五六七八]+拍(?:留白|不动|保留)(?=\s*[,，。;；.!！]|$)/g, '')
    .replace(/(?:leave|keep) (?:the )?(?:last|final) (\w+) beats? (?:empty|clear|unchanged|free)\b/gi, '')
    .replace(/@\[([^\]]+)\]/g, '')
    .replace(/(?:开头|開頭|末尾|最后|最後)\s*[\d一二三四五六七八九十两兩]+\s*小[节節]/g, '')
  if (
    /间奏|間奏|过门|過門|[上下]半(?:段|首|部分)|半分钟|(?:第|从|從)?\s*[\d一二三四五六七八九十两兩]+\s*分(?:半|[\d一二三四五六七八九十两兩]+)|(?:前|后|後|最初|剩下|最后|最後)\s*\d+(?:\.\d+)?\s*(?:%|％|\/)|倒数|倒數|尾巴|尾部|收尾|临近|临到|结束|結束|一小段|这一段|那一段|第\s*[\d一二三四五六七八九十两兩]+\s*(?:个|個)?段|[\d一二三四五六七八九十两兩]+\s*拍(?!号|號)|\d+(?:\.\d+)?\s*(?:sec(?:onds?)?|s|min(?:utes?)?)(?![a-z])|\b(?:last|first|final)\s+\w+\s+beats?\b|开头|開頭|开始部分|一开始|开场|前面|前段|中间|中間|中段|后面|后边|后段|後段|后半|前半|结尾|結尾|末尾|尾段|尾声|尾聲|最后|最後|[\d一二三四五六七八九十两]+\s*(?:分[钟鐘]|秒)|\d+:\d{2}|\b(?:beginning|opening|ending|middle|at (?:the )?(?:start|end)|first half|second half|\d+\s*(?:seconds?|minutes?))\b/i.test(
      scope,
    )
  )
    throw Error(
      /[\u4e00-\u9fff]/.test(text)
        ? '时间范围不明确，请写具体小节，例如「最后两小节加一点留白，别动弦乐」。没有改动。'
        : 'Specify an exact bar range, for example “more space in the last two bars”. No edits made.',
    )
  if (
    /就不(?:太)?好听|不想再?听到|不该|别再加|不太想|不想不|不希望不|不需要不|不愿意|不喜[欢歡]|不該|并非要|不应该|不應該|(?:不想|不要|别|不希望)[^,，;；。]*?(?:但是|而是|只把|只改|然后)/.test(
      text,
    )
  )
    throw Error('请将要保留和修改的内容分开说明，例如「鼓别动，贝斯降低2dB」。没有改动。')
  text = text.replace(/^(?:请)?(?:减少|减小|降低)(?:一点|一点点|一些)(.+?)的混响$/, '$1的混响少一点')
  const audition = text.replace(
    /(?:把|将)?鼓(?:组|点)?(?:先)?(?:去掉|拿掉|关掉)(?:听听|试听|试试|一下)?(?=\s*[,，。;；.!！]|$)/g,
    '鼓静音',
  )
  if (audition !== text) return { text: audition, strict, inferred: true }
  if (
    /^(?:先)?(?:把|将)?鼓(?:组|点)?(?:先)?(?:去掉|拿掉|关掉|静音)(?:听听|试听|试试|一下)?[。!！]?$/.test(text)
  )
    return { text: '鼓静音', strict, inferred: true }
  if (/^(?:这个|这组)?鼓(?:组)?(?:的)?音色(?:格格不入|不搭|不合适|不对劲)/.test(text))
    throw Error('请指定鼓组音色，或试试「鼓降低2dB」「把鼓静音听听」。没有改动。')
  if (/^(?:这首歌的?)?低音(?:有点|太|过于)?(?:重|轰|闷)/.test(text))
    throw Error('请区分贝斯音量和整体低频。要调整贝斯可以说「贝斯降低2dB」。')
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
  const subject = (swap ?? less)![1].trim()
  const target = less ? subject.replace(/(?:的)?(?:自带|自帶|插入|效果链|效果鏈)$/, '') : subject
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
    const builtIn = /自[带帶]混/.test(line),
      insert = /(?:插入|效果[链鏈])混/.test(line)
    const active = (f: (typeof l.chain)[number]) =>
      ['reverb', 'earlyRoom', 'hall', 'chamber', 'plate', 'spring', 'shimmer', 'irMorph', 'fdn'].includes(
        f.kind,
      ) &&
      !f.bypass &&
      f.amount > 0
    const slots = builtIn ? [] : l.chain.flatMap((f, i) => (active(f) ? [i] : []))
    if (slots.length > 1) throw Error('有多个混响，请明确设置一个插槽的湿声比例，例如插槽 2 湿声 30%')
    const room = !insert && voices.some((v) => v === l.source) && l.room > 0
    const send = lanes.find((row) => row.id === l.send)
    if (!builtIn && !insert && send?.chain.some(active))
      throw Error('轨道有共用混响，请在发送旋钮或房间混响中明确选择')
    if (room && slots.length)
      throw Error('有两处混响，请指定「自带混响少一点」或「插入混响少一点」并写明轨道。')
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
  if (set)
    return (
      (set.slot != null ? (zh ? '插槽 ' : 'Slot ') + (set.slot + 1) + ' · ' : '') +
      (zh ? '混响' : 'Reverb') +
      ' → ' +
      +(set.room * 100).toFixed(2) +
      '%'
    )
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
  if (!zh || message.includes('「')) return message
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
