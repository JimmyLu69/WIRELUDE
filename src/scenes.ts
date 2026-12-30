import { states, stateGains, type CuePack } from './game-score.ts'
import { wave } from './stemExport.ts'
import { stemZip } from './Recorder.tsx'
import { stereo } from './production-fx.ts'
import { joinLoop } from './audio.ts'
export type Scene = { first: number; last: number; rate: number; filter: number }
export type SceneMark = { time: number; state: number }
export function sceneDefaults(bars: number) {
  return states.map((_, i) => {
    const length = Math.max(1, Math.floor(bars / 5))
    const first = Math.min(bars, i * length + 1)
    return { first, last: i === 4 ? bars : Math.min(bars, first + length - 1), rate: 1, filter: 1 }
  })
}
export function printScene(
  pack: CuePack,
  matrix: number[][],
  state: number,
  scene: Scene,
  beat: boolean,
  hp = 1,
) {
  const sr = pack.buffers[0].sampleRate
  const a = pack.plan.bars[scene.first - 1],
    b = pack.plan.bars[scene.last] ?? pack.plan.duration
  if (!(
    b > a &&
    scene.first >= 1 &&
    scene.last <= pack.plan.bars.length &&
    scene.rate >= 0.7 &&
    scene.rate <= 1.4
  ))
    throw Error('Choose a valid bar range')
  const drive = state === 3 ? 1 - hp : 0
  const speed = scene.rate * (1 + 0.12 * drive)
  const buffer = stereo(Math.round(((b - a) * sr) / speed), sr)
  const gains = stateGains(pack, matrix, state).map((g, i) =>
    pack.layers[i].role === 0 ? Math.min(1, g + 0.4 * drive) : g,
  )
  const cutoff = Math.min(1, scene.filter + 0.4 * drive)
  const coef = 1 - Math.exp((-6.283 * (160 + 16840 * cutoff * cutoff)) / sr)
  for (let c = 0; c < 2; c++) {
    const channels = pack.buffers.map((b) => b.getChannelData(c)),
      out = buffer.getChannelData(c)
    let y = 0
    for (let i = 0; i < out.length; i++) {
      const at = a * sr + i * speed,
        idx = Math.floor(at),
        r = at - idx
      let sum = 0
      for (let j = 0; j < channels.length; j++) {
        const data = channels[j]
        sum += ((data[idx] ?? 0) * (1 - r) + (data[idx + 1] ?? 0) * r) * gains[j]
      }
      y += coef * (sum - y)
      out[i] = cutoff === 1 ? sum : y
    }
  }
  return {
    audio: joinLoop(buffer),
    edges: (beat ? pack.plan.beats : pack.plan.bars)
      .filter((v) => v >= a && v < b)
      .map((v) => (v - a) / speed),
  }
}
// Derive a short pickup and impact entirely from the current arrangement.
export function pickup(pack: CuePack) {
  const rate = pack.buffers[0].sampleRate
  const b = stereo(Math.round(rate * 0.57), rate)
  const kit = pack.buffers[pack.layers.findIndex((l) => l.role === 0)] ?? pack.buffers[0]
  const data = kit.getChannelData(0)
  let peak = 0,
    j = 0
  for (let i = 0; i < Math.min(rate * 6, data.length); i++)
    if (Math.abs(data[i]) > peak) {
      j = i
      peak = Math.abs(data[i])
    }
  for (let c = 0; c < 2; c++) {
    const src = kit.getChannelData(c),
      out = b.getChannelData(c)
    for (let i = 0; i < out.length; i++) {
      const x = i / rate - 0.14
      out[i] =
        (src[j + Math.floor(Math.abs(x) * rate)] ?? 0) *
        Math.min(1, 0.42 / Math.max(0.001, peak)) *
        (x < 0 ? (0.14 + x) * 6 : Math.exp(-x * 14)) *
        Math.min(1, (out.length - i) / 240)
    }
  }
  return b
}
export async function exportScenes(
  pack: CuePack,
  matrix: number[][],
  scenes: Scene[],
  beat: boolean,
  fade: number,
  marks: SceneMark[],
) {
  if (
    scenes.reduce(
      (n, s) => n + ((pack.plan.bars[s.last] ?? pack.plan.duration) - pack.plan.bars[s.first - 1]) / s.rate,
      0,
    ) > 420
  )
    throw Error('Shorten scene ranges')
  const edges: number[][] = []
  const files = scenes.map((s, i) => {
    const { audio, edges: e } = printScene(pack, matrix, i, s, beat)
    edges.push(e)
    return { filename: 'scene' + i + '.wav', file: wave(audio, 0, 0, audio.length, 'pcm24').file }
  })
  const hit = pickup(pack)
  const blob = (text: string) => new Blob([text], { type: 'text/plain' })
  const manifest = { states, scenes, marks, edges, fade, beat }
  const endpoint =
    location.protocol === 'http:' && location.hostname === '127.0.0.1'
      ? location.origin
      : 'http://127.0.0.1:4317'
  const cs = `using UnityEngine;
using UnityEngine.Networking;
using System.Collections;
public class WireludeScenes : MonoBehaviour {
 public AudioClip[] scenes;
 public AudioClip pickup;
 public bool studioLink;
 public string studio = "${endpoint}/api/game";
 AudioSource current,previous,fx;
 int cue=0, pending=-1;
 float hp=1f,alpha=1f;
 double time;
 readonly double[][] edges=new double[][]{${edges.map((e) => 'new double[]{' + e.join(',') + '}').join(',')}};
 void Start(){
  if(scenes==null||scenes.Length!=5){enabled=false;return;}
  current=gameObject.AddComponent<AudioSource>(); previous=gameObject.AddComponent<AudioSource>();
  fx=gameObject.AddComponent<AudioSource>(); current.loop=previous.loop=true;
  current.clip=scenes[0];current.Play();
 }
 public void SetCue(int index,float bossHp=1f){
  if(current==null)return;
  hp=Mathf.Clamp01(bossHp); pending=Mathf.Clamp(index,0,4);
  if(studioLink) StartCoroutine(Send(pending,hp));
  if(pending==cue){pending=-1;return;}
  double pos=current.time;
  double gap=current.clip.length-pos;
  foreach(double edge in edges[cue])if(edge>pos+.02){gap=edge-pos;break;}
  time=AudioSettings.dspTime+gap/current.pitch;
 }
 IEnumerator Send(int n,float h){
  string body="{\\\"state\\\":"+n+",\\\"hp\\\":"+h.ToString(System.Globalization.CultureInfo.InvariantCulture)+"}";
  using(var req=new UnityWebRequest(studio,"POST")){
   req.uploadHandler=new UploadHandlerRaw(System.Text.Encoding.UTF8.GetBytes(body));req.downloadHandler=new DownloadHandlerBuffer();
   req.SetRequestHeader("Content-Type","application/json");yield return req.SendWebRequest();
  }
 }
 void Update(){
  if(pending>=0 && AudioSettings.dspTime>=time){
   var old=current;current=previous;previous=old;cue=pending;pending=-1;alpha=0;
   current.clip=scenes[cue];current.volume=0;current.Play();
   if(pickup!=null)fx.PlayOneShot(pickup,.32f);
  }
  current.pitch=cue==3?1f+.12f*(1-hp):1f;
  alpha=Mathf.MoveTowards(alpha,1f,Time.unscaledDeltaTime/${fade}f);
  current.volume=.8f*alpha;previous.volume=.8f*(1-alpha);if(alpha>=1f&&previous.isPlaying)previous.Stop();
 }
 void OnDestroy(){if(current!=null)Destroy(current);if(previous!=null)Destroy(previous);if(fx!=null)Destroy(fx);}
}
`
  const gd = `extends Node
@export var studio_link := false
@export var studio := "${endpoint}/api/game"
const EDGES = ${JSON.stringify(edges)}
const FADE = ${fade}
var tracks: Array[AudioStreamPlayer] = []
var fx := AudioStreamPlayer.new()
var cue := 0
var pending := -1
var delay := 0.0
var hp := 1.0
func _ready():
    var base = get_script().resource_path.get_base_dir()
    for i in range(5):
        var player = AudioStreamPlayer.new()
        add_child(player)
        var audio = load(base.path_join("scene%d.wav" % i)) as AudioStreamWAV
        audio.loop_mode = AudioStreamWAV.LOOP_FORWARD
        audio.loop_end = int(round(audio.get_length()*audio.mix_rate))
        player.stream = audio
        player.volume_db = -80
        tracks.append(player)
    add_child(fx)
    fx.stream = load(base.path_join("pickup.wav"))
    fx.volume_db = -10
    tracks[0].play()
func set_cue(index:int, boss_hp:float = 1.0):
    hp = clampf(boss_hp,0,1)
    pending = clampi(index,0,4)
    if studio_link:
        var http = HTTPRequest.new()
        add_child(http)
        http.request_completed.connect(func(_a,_b,_c,_d): http.queue_free())
        http.request(studio,["Content-Type: application/json"],HTTPClient.METHOD_POST,JSON.stringify({"state":pending,"hp":hp}))
    if pending == cue:
        pending = -1
        return
    var pos = tracks[cue].get_playback_position()
    delay = tracks[cue].stream.get_length() - pos
    for edge in EDGES[cue]:
        if edge > pos + 0.02:
            delay = edge - pos
            break
func _process(delta):
    delay -= delta*tracks[cue].pitch_scale
    if pending >= 0 and delay <= 0:
        cue = pending
        pending = -1
        tracks[cue].play()
        fx.play()
    tracks[cue].pitch_scale = 1.0+0.12*(1.0-hp) if cue==3 else 1.0
    for i in range(5):
        if not tracks[i].playing:
            continue
        var volume = move_toward(db_to_linear(tracks[i].volume_db),0.8 if i==cue else 0.0,delta/FADE)
        tracks[i].volume_db = linear_to_db(maxf(0.0001,volume))
        if volume <= 0.0001 and i != cue:
            tracks[i].stop()
`
  return stemZip([
    ...files,
    { filename: 'pickup.wav', file: wave(hit, 0, 0, hit.length, 'pcm24').file },
    { filename: 'manifest.json', file: blob(JSON.stringify(manifest, null, 2)) },
    { filename: 'WireludeScenes.cs', file: blob(cs) },
    { filename: 'wirelude_scenes.gd', file: blob(gd) },
    {
      filename: 'README.txt',
      file: blob(
        'Unity — assign scene0 to scene4 (PCM, preload) in order. Assign pickup.wav. Call SetCue(3,0.2f). Godot 4 — keep the WAV and script together, disable trimming and normalization, import PCM. Call set_cue(3,0.2). Studio link is optional and sends state and HP only to a local studio. Enable the game link in Live. Cue indices 0–4 correspond to ' +
          states.join(', ') +
          '. State transitions use the frame update after the requested beat/bar. Rate changes also change pitch.',
      ),
    },
  ])
}
