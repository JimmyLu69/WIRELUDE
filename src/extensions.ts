import { z } from 'zod'
import { processorSchema } from './production.ts'
const text = z.string().trim().min(1).max(96)
const rack = z
  .object({
    format: z.literal('wirelude-rack/1'),
    name: text,
    author: text,
    license: text,
    effects: z.array(processorSchema).min(1).max(24),
  })
  .strict()
export function readRack(raw: unknown) {
  const r = rack.parse(raw)
  if (r.effects.some((e) => e.key || e.ir)) throw Error('Remove local IR and key references before sharing')
  return r
}
// No imports, memory or host capabilities provided by the adapter. A user-selected
// module runs on a disposable thread against a stereo copy of the chosen take.
const host = `onmessage=async ({data:{bytes,rows,rate}})=>{
 try{
  const mod=await WebAssembly.compile(bytes)
  if(WebAssembly.Module.imports(mod).length)throw Error('Imports are disabled')
  const {exports:{process}}=await WebAssembly.instantiate(mod,{})
  if(typeof process!=='function')throw Error('Expected an exported process function')
  for(let i=0;i<rows[0].length;i++)for(let ch=0;ch<2;ch++){
   const v=process(rows[ch][i],ch,rate,i)
   if(!Number.isFinite(v)||Math.abs(v)>8)throw Error('Invalid module output')
   rows[ch][i]=v
  }
  postMessage({rows},rows.map(x=>x.buffer))
 }catch(e){postMessage({error:String(e)})}
}`
export async function processTake(b: AudioBuffer, bytes: ArrayBuffer) {
  if (bytes.byteLength > 1024 * 1024 || b.duration > 300)
    throw Error('Maximum 1 MiB module and 5 minute take')
  const url = URL.createObjectURL(new Blob([host], { type: 'text/javascript' }))
  let worker: Worker | undefined, timer: number | undefined
  try {
    const rows = [b.getChannelData(0).slice(), b.getChannelData(b.numberOfChannels - 1).slice()]
    const output = await new Promise<Float32Array[]>((resolve, reject) => {
      worker = new Worker(url)
      worker.onerror = () => reject(Error('DSP worker failed'))
      worker.onmessage = (e) => (e.data.error ? reject(Error(e.data.error)) : resolve(e.data.rows))
      timer = window.setTimeout(() => reject(Error('DSP worker timed out')), 15000)
      worker.postMessage({ bytes, rows, rate: b.sampleRate }, [bytes, ...rows.map((x) => x.buffer)])
    })
    const result = new AudioBuffer({ numberOfChannels: 2, sampleRate: b.sampleRate, length: b.length })
    output.forEach((x, ch) => result.getChannelData(ch).set(x))
    return result
  } finally {
    clearTimeout(timer)
    worker?.terminate()
    URL.revokeObjectURL(url)
  }
}
