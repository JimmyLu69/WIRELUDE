import { melodyChoice, resolvePart } from './melodic-role.ts'
import { conductor } from './conductor.ts'
import { grid, parallelMap } from './deck.ts'
import { renderSong, PatternCache, ExportStrips } from './song-render.ts'
import { initialSong, audibleLanes, sourceNotes } from './production.ts'
import { wave } from './stemExport.ts'
import { stemZip } from './Recorder.tsx'
import type { Project } from './types.ts'
import { IDS } from './types.ts'
export const states = ['Exploration', 'Tension', 'Combat', 'Boss', 'Victory'] as const
export const defaultMatrix = [
  [0.08, 0.52, 0.58, 0.92],
  [0.46, 0.88, 0.35, 0.78],
  [0.95, 1, 0.76, 0.55],
  [1, 0.98, 1, 0.94],
  [0.42, 0.68, 1, 0.82],
]
export type CuePack = Awaited<ReturnType<typeof gameLayers>>
export function inferState(text: string) {
  const set = [
    /探[索险]|森林|explor|forest/i,
    /紧张|潛行|潜行|tension|stealth/i,
    /战斗|戰鬥|combat|battle/i,
    /boss|首领|首領/i,
    /胜利|勝利|victory/i,
  ]
  const target = text
    .split(/进入|進入|切到|切换到|回到|返回|转为|go to|switch to|return to|enter\b/i)
    .at(-1)!
    .trim()
  const hits = set.map((re, i) => ({ i, at: target.search(re) })).filter((x) => x.at >= 0)
  return hits.sort((a, b) => b.at - a.at)[0]?.i ?? -1
}
export function cuePlan(text: string, matrix: number[][]) {
  const gains = matrix.map((row) => row.slice())
  const cues: number[] = []
  for (const phrase of text.split(/[,，。；;→]|->|\bthen\b/i)) {
    const cue = inferState(phrase)
    if (cue < 0) continue
    if (cues.at(-1) !== cue) cues.push(cue)
    const action = /增加|加入|加上|more|add|raise/i.test(phrase)
      ? 1
      : /减少|去掉|关掉|remove|less|mute/i.test(phrase)
        ? -1
        : 0
    const roles = [
      /打击|打擊|鼓|drums|percussion/i,
      /贝斯|貝斯|bass/i,
      /旋律|lead/i,
      /弦乐|弦樂|铺底|strings|pad/i,
    ]
    if (action)
      for (const [k, re] of roles.entries())
        if (re.test(phrase)) gains[cue][k] = action > 0 ? Math.min(1, gains[cue][k] + 0.35) : 0
  }
  if (!cues.length) throw Error('Choose Exploration, Tension, Combat, Boss or Victory')
  return { gains, cues }
}
// Overlap post-roll at the loop point in integer frames. The lead-in plays once.
export function wrapTail(raw: AudioBuffer, end: number, start = 0) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > raw.length)
    throw Error('Invalid loop boundary')
  const loop = new AudioBuffer({
    length: end,
    sampleRate: raw.sampleRate,
    numberOfChannels: raw.numberOfChannels,
  })
  for (let ch = 0; ch < raw.numberOfChannels; ch++) {
    const src = raw.getChannelData(ch),
      x = loop.getChannelData(ch)
    x.set(src.subarray(0, end))
    const taper = Math.min(Math.round(raw.sampleRate * 0.02), Math.floor((raw.length - end) / 4))
    for (let i = end; i < raw.length; i++)
      x[start + ((i - end) % (end - start))] +=
        src[i] * (taper ? Math.min(1, (raw.length - i - 1) / taper) : 1)
    // Correct a remaining hard step without fading the attack out.
    const n = Math.min(Math.round(raw.sampleRate * 0.002), Math.floor((end - start) / 4))
    for (const cut of start ? [end, start] : [end]) {
      const jump = x[start] - x[cut - 1]
      if (Math.abs(jump) > 0.002)
        for (let j = 0; j < Math.min(cut, n); j++)
          x[cut - 1 - j] += jump * (0.5 + 0.5 * Math.cos((Math.PI * j) / n))
    }
  }
  return loop
}
export type GameOptions = {
  bars?: number
  archive?: boolean
  processed?: boolean
  introBars?: number
  tailSeconds?: number
  progress?: (done: number, total: number) => void
}
export function gameLayout(p: Project, endBar?: number) {
  const original = p.production?.timeline ?? initialSong(p, p.patch?.bars ?? 8)
  const bars = endBar ?? original.bars
  if (!Number.isInteger(bars) || bars < 1 || bars > original.bars)
    throw Error('Choose a loop end within the song')
  const clock = conductor(original, p.bpm)
  const span = clock.markers[bars - 1].end
  const release = (Math.max(...clock.markers.map((m) => m.bpm)) * 7) / 15
  const timeline =
    bars === original.bars
      ? original
      : {
          ...original,
          bars,
          changes: original.changes?.filter((m) => m.bar < bars),
          lanes: original.lanes.map((l) => ({
            ...l,
            clips: l.clips
              .filter((c) => c.at < span)
              .map((c) => {
                if (c.at + c.length <= span) return c
                const length = span - c.at
                const offset = c.offset + (c.reverse ? (c.length - length) / c.stretch : 0)
                const limit = offset + length / c.stretch
                const remaining = (c.trimTail ?? 0) + c.length - length
                const fading = c.fadeOut > remaining
                return {
                  ...c,
                  length,
                  offset,
                  notes: c.notes.filter((n) => n.step < limit),
                  localNotes: c.localNotes || c.notes.length > 0,
                  fadeOut: fading ? c.fadeOut : 0,
                  trimTail: fading ? remaining : 0,
                }
              })
              .filter((c) => {
                // The layer budget applies to sounding intervals, not clip
                // containers. Keep pre-roll releases and opaque audio intact.
                if (
                  l.frozen ||
                  c.samples.length ||
                  l.source === 'mix' ||
                  l.source === 'group' ||
                  IDS.some((id) => id === l.source)
                )
                  return true
                const limit = c.offset + c.length / c.stretch
                return sourceNotes(p, l, c).some(
                  (n) => n.step < limit && n.step + n.length + release > c.offset,
                )
              }),
          })),
        }
  const choice = melodyChoice(timeline.lanes, p)
  // A single current-mix clip has no independent return taps. Split at its
  // four source inputs, retaining clip-local overrides, mute and solo state.
  const solo = p.tracks.some((t) => t.solo)
  // Trim first. Keep silent full-song slots and frozen audio, and leave
  // control lanes in the render graph even when omitted from the files.
  const source = audibleLanes(timeline.lanes).filter(
    (l) => bars === original.bars || l.frozen || l.clips.length,
  )
  if (source.length > 16 || !source.length) throw Error('Choose 1–16 audible layers')
  const layers = source.flatMap((l) => {
    if (l.source === 'mix') {
      return p.tracks.flatMap((t, k) =>
        !t.muted && (!solo || t.solo)
          ? [{ lane: { ...l, source: t.id }, role: k, name: t.name, split: true }]
          : [],
      )
    }
    const k = IDS.indexOf(resolvePart(l, choice))
    return [
      {
        lane: l,
        role: k,
        name: l.name,
        split: false,
      },
    ]
  })
  return { timeline, layers }
}
// Prefix renders preserve sends, sidechains, group paths and nonlinear master
// inserts. The final prefix is the original timeline, including pattern overrides.
function prefix(layout: ReturnType<typeof gameLayout>, index: number) {
  const { timeline, layers } = layout
  if (index === layers.length - 1) return timeline
  const included = layers.slice(0, index + 1)
  return {
    ...timeline,
    lanes: timeline.lanes.map((l) => {
      if (l.source === 'group' || !layers.some((x) => x.lane.id === l.id)) return l
      const on = included.filter((x) => x.lane.id === l.id)
      if (!on.length) return { ...l, mute: true }
      if (l.source !== 'mix') return l
      const hidden = layers.filter((x) => x.lane.id === l.id && !on.includes(x))
      if (!hidden.length) return l
      return {
        ...l,
        clips: l.clips.map((c) => {
          const patternNotes = { ...c.patternNotes }
          for (const x of hidden) patternNotes[IDS[x.role]] = []
          return { ...c, patternNotes }
        }),
      }
    }),
  }
}
// Subtract after the loop seam correction. The deltas then sum to the
// complete render at unity, including the first traversal and tail.
function delta(next: AudioBuffer, prev?: AudioBuffer) {
  if (!prev) return next
  for (let ch = 0; ch < next.numberOfChannels; ch++) {
    const a = next.getChannelData(ch),
      b = prev.getChannelData(ch)
    for (let i = 0; i < a.length; i++) b[i] = a[i] - b[i]
  }
  return prev
}
export async function gameLayers(p: Project, options: GameOptions = {}) {
  const { timeline, layers } = gameLayout(p, options.bars)
  const plan = grid({ ...p, production: { master: [], timeline } })
  if (
    !layers.length ||
    layers.length > 16 ||
    layers.length * plan.duration * (options.introBars ? 2 : 1) > 4096
  )
    throw Error('Use a shorter selection or fewer layers')
  const introBars = options.introBars ?? 0,
    tailSeconds = options.tailSeconds ?? 4
  if (!Number.isInteger(introBars) || introBars < 0 || introBars >= plan.bars.length)
    throw Error('Intro must leave at least one bar for the loop')
  if (!Number.isFinite(tailSeconds) || tailSeconds < 0 || tailSeconds > 12)
    throw Error('Tail must be 0–12 seconds')
  const loopStartFrame = Math.round(plan.bars[introBars] * 48000)
  let done = 0
  const cache = new PatternCache()
  const exportStrips = options.processed && layers.length > 1 ? new ExportStrips(timeline.lanes) : undefined
  const repeats: AudioBuffer[] = []
  const frames = Math.round(plan.duration * 48000)
  const stream = options.archive && layers.length * plan.duration * (introBars ? 2 : 1) > 640
  // Large archives spill completed float PCM into immutable browser blobs.
  // Keep only a shared peak envelope and the working layer in the JS heap.
  const spooled: Blob[][] = []
  const envelopes = stream ? Array.from({ length: introBars ? 4 : 2 }, () => new Float32Array(frames)) : []
  let max = 0
  const buffers: AudioBuffer[] = []
  let previous: AudioBuffer | undefined, previousRepeat: AudioBuffer | undefined
  function store(index: number, first: AudioBuffer, repeat?: AudioBuffer) {
    if (options.processed) {
      // Keep the accumulated mix separate from the stored first layer.
      if (index === 0 && layers.length > 1) {
        const copy = (b: AudioBuffer) => {
          const dst = new AudioBuffer({ numberOfChannels: 2, sampleRate: b.sampleRate, length: b.length })
          for (let i = 0; i < 2; i++) dst.getChannelData(i).set(b.getChannelData(i))
          return dst
        }
        previous = copy(first)
        previousRepeat = repeat && copy(repeat)
      } else {
        const current = first,
          currentRepeat = repeat
        first = delta(current, previous)
        repeat = currentRepeat && delta(currentRepeat, previousRepeat)
        previous = current
        previousRepeat = currentRepeat
      }
    }
    if (!stream) {
      buffers[index] = first
      if (repeat) repeats[index] = repeat
      return
    }
    spooled[index] = []
    for (const [j, b] of (repeat ? [first, repeat] : [first]).entries()) {
      for (let c = 0; c < 2; c++) {
        const data = b.getChannelData(c),
          env = envelopes[2 * j + c]
        for (let n = 0; n < frames; n++) {
          env[n] += Math.abs(data[n])
          max = Math.max(max, env[n])
        }
        spooled[index].push(new Blob([data]))
      }
    }
  }
  // Independent prefix renders can overlap. Subtract only after completion,
  // in the original order. Bound both concurrent buffers and worker count.
  const parallel = options.processed
    ? Math.min(
        // Shorter stems fit more simultaneous jobs on high core counts.
        6,
        Math.max(1, Math.floor((128 * 1024 * 1024) / ((frames + tailSeconds * 48000) * 8))),
        Math.max(1, Math.floor((globalThis.navigator?.hardwareConcurrency || 4) / 2)),
      )
    : layers.length * plan.duration > 640
      ? 1
      : 2
  async function renderLayer(index: number) {
    const { lane } = layers[index]
    const song = options.processed
      ? prefix({ timeline, layers }, index)
      : { ...timeline, lanes: timeline.lanes.map((x) => (x.id === lane.id ? lane : x)) }
    const raw = await renderSong(
      {
        ...p,
        production: {
          ...p.production,
          timeline: song,
          master: options.processed ? (p.production?.master ?? []) : [],
        },
      },
      { lane: options.processed ? undefined : lane.id, patternCache: cache, exportStrips, tailSeconds },
    )
    options.progress?.(++done, layers.length)
    const end = Math.round(plan.duration * raw.sampleRate)
    const loop = wrapTail(raw, end, loopStartFrame)
    if (!loopStartFrame) return { first: loop, loop: undefined }
    // The first traversal has no preceding loop. Only the repeat carries the post-roll.
    const first = new AudioBuffer({ numberOfChannels: 2, sampleRate: raw.sampleRate, length: end })
    for (let ch = 0; ch < 2; ch++) {
      const out = first.getChannelData(ch)
      out.set(raw.getChannelData(ch).subarray(0, end))
      const jump = loop.getChannelData(ch)[loopStartFrame] - out[end - 1]
      const fade = Math.min(96, end - loopStartFrame)
      if (Math.abs(jump) > 0.002)
        for (let j = 0; j < fade; j++) out[end - 1 - j] += jump * (0.5 + 0.5 * Math.cos((Math.PI * j) / fade))
    }
    return { first, loop }
  }
  // Each slot is released after its own ordered write. A slow prefix
  // backpressures later writes without stalling a whole batch.
  let written: Promise<void> = Promise.resolve()
  try {
    await parallelMap(
      layers,
      (_, index) => {
        written = Promise.all([written, renderLayer(index)]).then(([, b]) => store(index, b.first, b.loop))
        return written
      },
      parallel,
    )
  } finally {
    exportStrips?.dispose()
  }
  // Shared attenuation bound across every reachable state, including fades.
  if (!stream)
    for (let ch = 0; ch < 2; ch++) {
      for (const batch of repeats.length ? [buffers, repeats] : [buffers]) {
        const tracks = batch.map((b) => b.getChannelData(ch))
        for (let j = 0; j < tracks[0].length; j++) {
          let level = 0
          for (let i = 0; i < tracks.length; i++) level += Math.abs(tracks[i][j])
          max = Math.max(max, level)
        }
      }
    }
  if (!max) throw Error('No signal in layers')
  const gain = Math.min(1, 0.84 / max)
  if (gain < 1)
    for (const b of [...buffers, ...repeats])
      for (let ch = 0; ch < 2; ch++) {
        const x = b.getChannelData(ch)
        for (let i = 0; i < x.length; i++) x[i] *= gain
      }
  const packed: { filename: string; file: Blob }[] = []
  if (stream)
    for (const [i, channels] of spooled.entries()) {
      const count = loopStartFrame ? 2 * frames - loopStartFrame : frames
      const b = new AudioBuffer({ length: count, sampleRate: 48000, numberOfChannels: 2 })
      for (const [j, channel] of channels.entries()) {
        const src = new Float32Array(await channel.arrayBuffer())
        const start = j < 2 ? 0 : loopStartFrame,
          offset = j < 2 ? 0 : frames
        const x = b.getChannelData(j % 2)
        for (let s = start; s < frames; s++) x[offset + s - start] = src[s] * gain
      }
      channels.length = 0
      packed.push({ filename: 'layer' + i + '.wav', file: wave(b, 0, 0, frames, 'pcm24').file })
      if (loopStartFrame)
        packed.push(
          { filename: 'loop' + i + '.wav', file: wave(b, 0, frames, frames - loopStartFrame, 'pcm24').file },
          { filename: 'sequence' + i + '.wav', file: wave(b, 0, 0, count, 'pcm24').file },
        )
    }
  return {
    processed: !!options.processed,
    signalPath: options.processed
      ? 'Post group and master processing · ordered contributions at unity'
      : 'Post track inserts and fader, before group and master processing',
    packed,
    frames,
    plan,
    loopStartFrame,
    tailSeconds,
    introBars,
    layers: layers.map(({ lane, name, role, split }, i) => ({
      id: lane.id,
      name,
      role,
      split,
      file: 'layer' + i + '.wav',
    })),
    buffers,
    repeats,
    gain,
  }
}
export function stateGains(pack: CuePack, matrix: number[][], state: number) {
  return pack.layers.map((l) => matrix[state][l.role])
}
export function gameFiles(
  pack: CuePack,
  matrix: number[][],
  fade: number,
  beat: boolean,
  cues: number[] = [],
) {
  const files = pack.packed.length
    ? pack.packed.slice()
    : pack.buffers.map((b, i) => ({
        filename: pack.layers[i].file,
        file: wave(b, 0, 0, b.length, 'pcm24').file,
      }))
  const gains = states.map((_, i) => stateGains(pack, matrix, i))
  const edges = beat ? pack.plan.beats : pack.plan.bars
  const data = {
    version: 2,
    introBars: pack.introBars,
    loopStartFrame: pack.loopStartFrame,
    loopEndFrameExclusive: pack.frames,
    ...(pack.loopStartFrame
      ? {
          sequenceLoopStartFrame: pack.frames,
          sequenceLoopEndFrameExclusive: 2 * pack.frames - pack.loopStartFrame,
        }
      : {}),
    tailSeconds: pack.tailSeconds,
    gain: pack.gain,
    monitorGainApplied: false,
    gainAppliedToFiles: true,
    signalPath: pack.signalPath,
    processed: pack.processed,
    cues,
    ...pack.plan,
    rate: 48000,
    frames: pack.frames,
    layers: pack.layers,
    states,
    gains,
    fade,
    edges,
  }
  const intro = pack.loopStartFrame
  if (intro)
    pack.repeats.forEach((b, i) =>
      files.push({ filename: 'loop' + i + '.wav', file: wave(b, 0, intro, b.length - intro, 'pcm24').file }),
    )
  const json = JSON.stringify
  if (intro)
    pack.buffers.forEach((b, i) => {
      const combined = new AudioBuffer({
        numberOfChannels: 2,
        length: 2 * b.length - intro,
        sampleRate: b.sampleRate,
      })
      for (let ch = 0; ch < 2; ch++) {
        combined.copyToChannel(b.getChannelData(ch), ch)
        combined.copyToChannel(pack.repeats[i].getChannelData(ch).subarray(intro), ch, b.length)
      }
      files.push({
        filename: 'sequence' + i + '.wav',
        file: wave(combined, 0, 0, combined.length, 'pcm24').file,
      })
    })
  files.push({ filename: 'manifest.json', file: new Blob([json(data, null, 2)]) })
  const unity = `using UnityEngine;
public class WireludeScore : MonoBehaviour {
 public AudioClip[] layers;
 public AudioClip[] loops;
 const double intro = ${intro / data.rate};
 public enum Cue { ${states.join(', ')} }
 public Cue state;
 AudioSource[] players;
 readonly double[] beats = new double[]{${edges.join(',')}};
 readonly float[][] mix = new float[][]{${gains.map((row) => 'new float[]{' + row.map((v) => v + 'f').join(',') + '}').join(',')}};
 int active = 0, pending = -1;
 double origin, due;
 const double length = ${data.frames / data.rate};
 public void SetCue(int index){ state=(Cue)Mathf.Clamp(index,0,4); }
 void Start(){
  if(layers==null || layers.Length!=${pack.layers.length}||(intro>0&&(loops==null||loops.Length!=layers.Length))){Debug.LogError("Assign the exported layers in order."); enabled=false;return;}
  players=new AudioSource[layers.Length*(intro>0?2:1)];
  origin=AudioSettings.dspTime+.25;
  for(int i=0;i<layers.Length;i++){
    var s=players[i]=gameObject.AddComponent<AudioSource>();
    s.playOnAwake=false; s.clip=layers[i]; s.loop=intro==0; s.volume=mix[0][i]; s.PlayScheduled(origin);
    if(intro>0){
      var b=players[i+layers.Length]=gameObject.AddComponent<AudioSource>();
      b.playOnAwake=false;b.clip=loops[i];b.loop=true;b.volume=mix[0][i];b.PlayScheduled(origin+length);
    }
  }
 }
 void Update(){
  double t=AudioSettings.dspTime-origin;
  if(t<0)return;
  int requested=Mathf.Clamp((int)state,0,4);
  if(requested!=pending){
    pending=requested; double pos=t<length?t:intro+(t-length)%(length-intro);due=t-pos+length;
    foreach(double b in beats) if(b>pos){due=t-pos+b;break;}
  }
  if(t>=due)active=pending;
  for(int i=0;i<players.Length;i++)players[i].volume=Mathf.MoveTowards(players[i].volume,mix[active][i%layers.Length],Time.unscaledDeltaTime/${fade}f);
 }
 void OnDestroy(){ if(players!=null)foreach(var s in players)if(s!=null)Destroy(s); }
}
`
  const godot = `extends Node
enum Cue { ${states.join(', ')} }
const TARGET = ${json(gains)}
const EDGES = ${json(edges)}
const LENGTH = ${data.frames / data.rate}
var voices: Array[AudioStreamPlayer] = []
var active := 0
var pending := 0
var due := 0.0
var cycle := 0.0
var last := 0.0
func _ready():
    for i in range(${pack.layers.length}):
        var player := AudioStreamPlayer.new()
        add_child(player)
        var clip := load(get_script().resource_path.get_base_dir().path_join("${intro ? 'sequence' : 'layer'}%d.wav" % i)) as AudioStreamWAV
        clip.loop_mode = AudioStreamWAV.LOOP_FORWARD
        clip.loop_begin = int(round(${intro ? data.frames / data.rate : 0} * clip.mix_rate))
        clip.loop_end = int(round(clip.get_length() * clip.mix_rate))
        player.stream = clip
        player.volume_db = linear_to_db(maxf(0.00001, TARGET[0][i]))
        voices.append(player)
    for player in voices:
        player.play()
func set_cue(index: int):
    pending = clampi(index, 0, 4)
    due = cycle + LENGTH
    for edge in EDGES:
        if edge > last:
            due = cycle + edge
            break
func _process(delta):
    var pos := voices[0].get_playback_position()
    if pos >= LENGTH:
        pos = pos - LENGTH + ${intro / data.rate}
    if pos < last - 0.05:
        cycle += LENGTH - ${intro / data.rate}
    last = pos
    if cycle + pos >= due:
        active = pending
    for i in voices.size():
        var v := move_toward(db_to_linear(voices[i].volume_db), TARGET[active][i], delta / ${fade})
        voices[i].volume_db = linear_to_db(maxf(0.00001, v))
`
  const unreal = [
    'Name,LoopStartSeconds,LoopDurationSeconds,' + states.join(','),
    ...pack.layers.flatMap((_, i) => {
      const values = [(data.frames - intro) / data.rate, ...gains.map((g) => g[i])]
      const layer = ['layer' + i, intro / data.rate, ...values].join(',')
      return intro ? [layer, ['sequence' + i, data.frames / data.rate, ...values].join(',')] : [layer]
    }),
  ].join('\n')
  files.push(
    { filename: 'UnrealCues.csv', file: new Blob([unreal]) },
    { filename: 'WireludeScore.cs', file: new Blob([unity]) },
    { filename: 'wirelude_score.gd', file: new Blob([godot]) },
    {
      filename: 'README.txt',
      file: new Blob([
        `Unity — Attach WireludeScore.cs to a GameObject. Assign layer0.wav through layer${pack.layers.length - 1}.wav in numeric order, as PCM with preloading. Call SetCue(2) for Combat. ${intro ? 'Assign loop0.wav and subsequent loop files to the loops array in matching order.' : ''}
Unreal — ${intro ? 'Import sequence WAVs and use only the matching sequence rows in the CSV. Each sequence contains the first traversal and one repeat with the folded tail. ' : 'Import layer WAVs and use the matching layer rows in the CSV. '}Disable trimming. Create a Data Table from UnrealCues.csv using a row struct with float fields matching the columns after Name. In a MetaSound route one On Play to all Wave Players, enable Loop, use LoopStartSeconds and LoopDurationSeconds for Loop Start and Loop Duration, multiply each output by its state gain and sum them. Load rows in the owning Blueprint and pass the values as parameters.
Godot 4 — Import WAV as uncompressed PCM with trimming and normalization disabled. Keep WAV files next to wirelude_score.gd. Attach to a Node and call set_cue(2).
States in order — ${states.join(', ')}. All layers share the same playback position. Transitions are quantized to the next ${beat ? 'beat' : 'bar'} and faded over ${fade} seconds. Use a shared master fader. ${pack.processed ? 'Includes groups and master. All layers at 1 sum to the looped mix times the shared gain. Contributions depend on layer order. Changing levels cannot recompute nonlinear interactions.' : 'Stems precede group and master inserts. Mix lanes use the four source tracks before patch routing.'}
`,
      ]),
    },
  )
  return files
}
export function exportGame(...args: Parameters<typeof gameFiles>) {
  return stemZip(gameFiles(...args))
}
