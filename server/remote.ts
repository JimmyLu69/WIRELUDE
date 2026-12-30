import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { readSession, request, writeSession } from './client.ts'
import { IDS } from '../src/types.ts'

const commands = z.discriminatedUnion('command', [
  z.object({ command: z.enum(['status', 'play', 'original', 'preview', 'stop']) }).strict(),
  z.object({ command: z.literal('level'), level: z.number().min(0).max(1) }).strict(),
  z
    .object({
      command: z.literal('fader'),
      revision: z.number().int(),
      track: z.string().max(80),
      level: z.number().min(0).max(1),
    })
    .strict(),
])
async function execute(input: z.infer<typeof commands>) {
  if (input.command === 'level') return request('level', { level: input.level })
  if (input.command !== 'status' && input.command !== 'fader') return request('playback', input)
  const s = await readSession(),
    lanes = s.project.production?.timeline?.lanes
  if (input.command === 'status') {
    const meter = await request<{
      level: number
      received: number
      playing: boolean
      step: number
      peak: number
    } | null>('monitor')
    const tracks = lanes ?? s.project.tracks
    return {
      revision: s.revision,
      draft: !!s.draft,
      tracks: tracks.map((t) => ({ track: t.id, name: t.name, locked: t.locked, volume: t.volume })),
      meter: meter && { ...meter, age: Date.now() - meter.received },
    }
  }
  if (input.command !== 'fader') throw Error('Unknown remote action')
  if (s.draft || input.revision !== s.revision) throw Error('Refresh or finish the draft first')
  if (lanes) {
    const lane = lanes.find((l) => l.id === input.track)
    if (!lane || lane.locked) throw Error('Unavailable fader')
    lane.volume = input.level
    return writeSession({
      type: 'apply',
      revision: s.revision,
      label: 'Fader',
      author: 'Remote',
      edits: [{ op: 'production', value: s.project.production! }],
    })
  }
  const id = IDS.find((i) => i === input.track)
  if (!id) throw Error('Unknown track')
  return writeSession({
    type: 'apply',
    revision: s.revision,
    label: 'Fader',
    author: 'Remote',
    edits: [{ op: 'track', track: id, set: { volume: input.level } }],
  })
}
const html = `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>WIRELUDE Remote</title><style>
body{font:16px system-ui;margin:26px auto;max-width:470px;padding:0 16px;color:#21242c;background:#f4f6f9;accent-color:#066af4}
h1{letter-spacing:-1px}small{color:#636874}section{padding:18px;background:white;border-radius:18px;margin:18px 0}nav{display:grid;grid-template-columns:1fr 1fr;gap:10px}
button{font:inherit;padding:16px;border:none;border-radius:14px;background:white;color:inherit}
button:first-child{background:#086cf9;color:white}button:active{opacity:.6}button:disabled{opacity:.4}
input,meter{width:100%;height:30px}label{display:block;padding:8px 0}b{float:right}output{display:block;color:#b42127}
</style><h1>WIRELUDE <small>Remote</small></h1><p id=state></p><meter id=peak low=.5 high=.85 optimum=.3 max=1></meter>
<nav><button data-c=play>▶ Play</button><button data-c=stop>■ Stop</button><button data-c=original>A · Original</button><button data-c=preview disabled>B · Preview</button></nav>
<output></output><section id=main></section><section id=tracks></section>
<script>
const key=location.hash.slice(1)||sessionStorage.wireKey
if(key)sessionStorage.wireKey=key
history.replaceState(null,'','/')
const $=q=>document.querySelector(q)
let rev=-1,pending=false
async function post(data){
 const response=await fetch('/control',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(data)})
 const result=await response.json()
 if(!response.ok)throw Error(result.error)
 return result
}
function slider(title,level,save,disabled=false){
 const l=document.createElement('label'),r=document.createElement('input'),n=document.createElement('b')
 l.append(n,title,r)
 r.type='range';r.max=100;r.min=0;r.value=level*100;r.disabled=disabled
 r.oninput=()=>{n.textContent=r.value+'%'};r.oninput()
 r.onchange=()=>save(+r.value/100)
 return l
}
async function send(data){
 try{const r=await post(data);$('output').textContent=r.listeners===0?'Open the studio and press Play.':''}
 catch(e){$('output').textContent=e.message}
 rev=-1;refresh()
}
for(const b of document.querySelectorAll('button'))b.onclick=()=>send({command:b.dataset.c})
async function refresh(){
 if(pending)return
 pending=true
 try{
 const {meter:m,revision,tracks,draft}=await post({command:'status'})
 $('#state').textContent=m?(m.playing&&m.age<3000?'▶  '+(1+Math.floor(m.step/16))+' · '+(1+Math.floor(m.step%16/4)):'■')+'   /   r'+revision:'Open the studio and press Play.'
 $('#peak').value=m?.age<3000?m.peak:0
 $('[data-c=preview]').disabled=!draft
 if(!$('#main input')||document.activeElement!==$('#main input')&&m&&+$('#main input').value!==Math.round(m.level*100))
 $('#main').replaceChildren(slider('Master',m?.level??.8,level=>send({command:'level',level})))
 if(revision!==rev){rev=revision;$('#tracks').replaceChildren(...tracks.map(t=>slider(t.name,t.volume,level=>send({command:'fader',revision,level,track:t.track}),draft||t.locked)))}
 }catch(e){$('#state').textContent=e.message}finally{pending=false}
}
refresh();setInterval(refresh,1200)
</script></html>`

export function startRemote(host: string, port = 4320) {
  const token = randomBytes(24).toString('hex')
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const addr = host + ':' + req.socket.localPort
    if (req.headers.host !== addr || (req.headers.origin && req.headers.origin !== 'http://' + addr))
      return reply(403, { error: 'Wrong origin' })
    if (req.url === '/' && req.method === 'GET') {
      res.writeHead(200, {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
      })
      return res.end(html)
    }
    if (
      req.url !== '/control' ||
      req.method !== 'POST' ||
      req.headers.authorization !== 'Bearer ' + token ||
      req.headers['content-type'] !== 'application/json'
    )
      return reply(403, { error: 'Open the pairing link again.' })
    try {
      let body = ''
      for await (const piece of req) {
        body += piece.toString()
        if (body.length > 1024) throw Error()
      }
      const result = await execute(commands.parse(JSON.parse(body)))
      reply(200, result)
    } catch {
      reply(400, { error: 'Check studio connection, locks and pending drafts.' })
    }
  })
  server.listen(port, host)
  return { server, token }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const local = Object.values(networkInterfaces())
    .flat()
    .filter(
      (x) =>
        x &&
        x.family === 'IPv4' &&
        !x.internal &&
        /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.address),
    )
    .map((x) => x!.address)
  const host = process.env.WIRELUDE_REMOTE_IP ?? local[0]
  if (!host || !local.includes(host)) throw Error('Choose a private LAN address for WIRELUDE_REMOTE_IP')
  await readSession()
  const { server, token } = startRemote(host)
  server.on('listening', () =>
    console.log(
      'Trusted private Wi-Fi only. Press Ctrl+C to disconnect.\nhttp://' + host + ':4320/#' + token,
    ),
  )
}
