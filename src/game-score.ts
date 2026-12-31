import { grid, parallelMap } from './deck.ts'
import { renderSong, PatternCache } from './song-render.ts'
import { initialSong, audibleLanes } from './production.ts'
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
  introBars?: number
  tailSeconds?: number
  progress?: (done: number, total: number) => void
}
export async function gameLayers(p: Project, options: GameOptions = {}) {
  const timeline = p.production?.timeline ?? initialSong(p, p.patch?.bars ?? 8)
  // A single current-mix clip has no independent return taps. Split at its
  // four source inputs, retaining clip-local overrides, mute and solo state.
  const solo = p.tracks.some((t) => t.solo)
  const source = audibleLanes(timeline.lanes)
  if (source.length > 16 || !source.length) throw Error('Choose 1–16 audible layers')
  const layers = source.flatMap((l, i) => {
    if (l.source === 'mix') {
      return p.tracks.flatMap((t, k) =>
        !t.muted && (!solo || t.solo)
          ? [{ lane: { ...l, source: t.id }, role: k, name: t.name, split: true }]
          : [],
      )
    }
    const k = IDS.findIndex((id) => id === l.from || id === l.source)
    return [
      {
        lane: l,
        role:
          k >= 0
            ? k
            : /drum|membrane|rustykit/i.test(l.source)
              ? 0
              : /bass/i.test(l.source)
                ? 1
                : i % 2
                  ? 3
                  : 2,
        name: l.name,
        split: false,
      },
    ]
  })
  const plan = grid({ ...p, production: { master: [], timeline } })
  if (!layers.length || layers.length > 16 || layers.length * plan.duration > 640)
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
  const buffers = await parallelMap(layers, async ({ lane }) => {
    const song = { ...timeline, lanes: timeline.lanes.map((x) => (x.id === lane.id ? lane : x)) }
    const raw = await renderSong(
      { ...p, production: { timeline: song, master: [] } },
      { lane: lane.id, patternCache: cache, tailSeconds },
    )
    options.progress?.(++done, layers.length)
    return wrapTail(raw, Math.round(plan.duration * raw.sampleRate), loopStartFrame)
  })
  // Shared attenuation bound across every reachable state, including fades.
  let max = 0
  for (let ch = 0; ch < 2; ch++) {
    const tracks = buffers.map((b) => b.getChannelData(ch))
    for (let j = 0; j < tracks[0].length; j++) {
      let level = 0
      for (let i = 0; i < tracks.length; i++) level += Math.abs(tracks[i][j])
      max = Math.max(max, level)
    }
  }
  if (!max) throw Error('No signal in layers')
  const gain = Math.min(1, 0.84 / max)
  if (gain < 1)
    for (const b of buffers)
      for (let ch = 0; ch < 2; ch++) {
        const x = b.getChannelData(ch)
        for (let i = 0; i < x.length; i++) x[i] *= gain
      }
  return {
    plan,
    loopStartFrame,
    tailSeconds,
    introBars,
    layers: layers.map(({ name, role, split }, i) => ({ name, role, split, file: 'layer' + i + '.wav' })),
    buffers,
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
  const files = pack.buffers.map((b, i) => ({
    filename: pack.layers[i].file,
    file: wave(b, 0, 0, b.length, 'pcm24').file,
  }))
  const gains = states.map((_, i) => stateGains(pack, matrix, i))
  const edges = beat ? pack.plan.beats : pack.plan.bars
  const data = {
    version: 2,
    introBars: pack.introBars,
    loopStartFrame: pack.loopStartFrame,
    loopEndFrameExclusive: pack.buffers[0].length,
    tailSeconds: pack.tailSeconds,
    gain: pack.gain,
    signalPath: 'Post track inserts and fader, before group and master processing',
    cues,
    ...pack.plan,
    rate: pack.buffers[0].sampleRate,
    frames: pack.buffers[0].length,
    layers: pack.layers,
    states,
    gains,
    fade,
    edges,
  }
  const intro = pack.loopStartFrame
  if (intro)
    pack.buffers.forEach((b, i) =>
      files.push({ filename: 'loop' + i + '.wav', file: wave(b, 0, intro, b.length - intro, 'pcm24').file }),
    )
  const json = JSON.stringify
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
  for(int i=0;i<players.Length;i++){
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
        var clip := load(get_script().resource_path.get_base_dir().path_join("layer%d.wav" % i)) as AudioStreamWAV
        clip.loop_mode = AudioStreamWAV.LOOP_FORWARD
        clip.loop_begin = int(round(${intro / data.rate} * clip.mix_rate))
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
    ...pack.layers.map((_, i) =>
      ['layer' + i, intro / data.rate, (data.frames - intro) / data.rate, ...gains.map((g) => g[i])].join(
        ',',
      ),
    ),
  ].join('\n')
  files.push(
    { filename: 'UnrealCues.csv', file: new Blob([unreal]) },
    { filename: 'WireludeScore.cs', file: new Blob([unity]) },
    { filename: 'wirelude_score.gd', file: new Blob([godot]) },
    {
      filename: 'README.txt',
      file: new Blob([
        `Unity — Attach WireludeScore.cs to a GameObject. Assign layer0.wav through layer${pack.layers.length - 1}.wav in numeric order, as PCM with preloading. Call SetCue(2) for Combat. ${intro ? 'Assign loop0.wav and subsequent loop files to the loops array in matching order.' : ''}
Unreal — Import layer WAVs as Sound Waves without trimming. Create a Data Table from UnrealCues.csv using a row struct with float fields matching the columns after Name. In a MetaSound route one On Play to all Wave Players, enable Loop, use LoopStartSeconds and LoopDurationSeconds for Loop Start and Loop Duration, multiply each output by its state gain and sum them. Load rows in the owning Blueprint and pass the values as parameters.
Godot 4 — Import WAV as uncompressed PCM with trimming and normalization disabled. Keep WAV files next to wirelude_score.gd. Attach to a Node and call set_cue(2).
States in order — ${states.join(', ')}. All layers share the same playback position. Transitions are quantized to the next ${beat ? 'beat' : 'bar'} and faded over ${fade} seconds. Use a shared master fader. Stems precede group and master inserts. Mix lanes use the four source tracks before patch routing.
`,
      ]),
    },
  )
  return files
}
export function exportGame(...args: Parameters<typeof gameFiles>) {
  return stemZip(gameFiles(...args))
}
