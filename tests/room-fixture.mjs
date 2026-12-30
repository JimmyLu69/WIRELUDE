import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// FreeverbEffect's defaults, with the extra WIRELUDE controls neutral.
export const preset = {
  mode: 1,
  room: 0.5,
  damp: 0.5,
  wet: 0.5,
  dry: 1,
  width: 0.5,
  mix: 1,
  predelay: 0,
  decay: 1.75,
  highpass: 0,
  tone: 20000,
  freeze: 0,
}

export function impulse(frames) {
  const input = new Float32Array(2 * frames)
  input[0] = 1
  return input
}

// Record exact sample indices on the render thread. A silent output keeps the
// real-time graph running without playing any test signals through the device.
const capture = `
class Recorder extends AudioWorkletProcessor {
  constructor({ processorOptions: options }) {
    super()
    this.start = options.start
    this.length = options.length
    this.pcm = new Float32Array(2 * this.length)
  }
  process([input], [output]) {
    const base = currentFrame - this.start
    if (base < 0) return true
    const count = Math.min(output[0].length, this.length - base)
    for (let ch = 0; ch < 2; ch++) {
      if (input[ch]) this.pcm.set(input[ch].subarray(0, count), base + ch * this.length)
    }
    if (base + count < this.length) return true
    this.port.postMessage(this.pcm, [this.pcm.buffer])
    return false
  }
}
registerProcessor('room-capture', Recorder)
`

export async function withRoom(fn) {
  const script = await build({
    entryPoints: ['src/effects.ts'],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'fx',
  })
  const browser = await chromium.launch({
    channel: process.env.WIRELUDE_BROWSER || 'chrome',
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  })
  try {
    const page = await browser.newPage({ offline: true })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(new URL('./effects-host.html', import.meta.url).href)
    await page.addScriptTag({ content: script.outputFiles[0].text })

    async function render(
      rate,
      input,
      params,
      { events = [], live = false, legacy = false, kind = 'freeverb', preroll = 0 } = {},
    ) {
      const result = await page.evaluate(
        async ({ rate, data, params, events, legacy, live, capture, kind, preroll }) => {
          const pcm = new Float32Array(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer)
          const length = pcm.length / 2
          const ctx = live
            ? new AudioContext({ sampleRate: rate })
            : new OfflineAudioContext(2, length + preroll, rate)
          await fx.prepareEffects(ctx)
          if (live) {
            await ctx.audioWorklet.addModule('data:text/javascript,' + encodeURIComponent(capture))
            await ctx.resume()
          }
          const init = Object.fromEntries(
            Object.entries(fx.effectSpecs[kind].params).map(([k, v]) => [k, v.initial]),
          )
          if (legacy) for (const k of ['mode', 'freeze', 'highpass']) delete init[k]
          const unit = fx.createEffect(
            ctx,
            {
              id: 'room',
              kind,
              params: { ...init, ...params },
            },
            120,
          )
          const src = ctx.createBufferSource()
          src.buffer = ctx.createBuffer(2, length, rate)
          src.buffer.copyToChannel(pcm.subarray(0, length), 0)
          src.buffer.copyToChannel(pcm.subarray(length), 1)
          src.connect(unit.input)
          const start = live ? 128 * Math.ceil(((ctx.currentTime + 0.12) * rate) / 128) : preroll
          for (const [frame, changes] of events) {
            for (const [key, value] of Object.entries(changes)) {
              fx.setParameterStep(unit.params[key], value, (start + frame) / rate, rate)
            }
          }
          let output
          try {
            if (live) {
              const monitor = new AudioWorkletNode(ctx, 'room-capture', {
                processorOptions: { start, length },
              })
              unit.output.connect(monitor).connect(ctx.destination)
              const recording = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('audio clock stalled')), 5000)
                monitor.port.onmessage = ({ data }) => {
                  clearTimeout(timer)
                  resolve(data)
                }
              })
              src.start(start / rate)
              output = await recording
              monitor.disconnect()
            } else {
              unit.output.connect(ctx.destination)
              src.start(start / rate)
              const result = await ctx.startRendering()
              output = new Float32Array(2 * length)
              output.set(result.getChannelData(0).subarray(start))
              output.set(result.getChannelData(1).subarray(start), length)
            }
          } finally {
            unit.dispose()
            if (live) await ctx.close()
          }
          const bytes = new Uint8Array(output.buffer)
          let text = ''
          for (let i = 0; i < bytes.length; i += 16384)
            text += String.fromCharCode(...bytes.subarray(i, i + 16384))
          return btoa(text)
        },
        {
          rate,
          data: Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString('base64'),
          params,
          kind,
          events,
          preroll,
          live,
          legacy,
          capture,
        },
      )
      const bytes = Buffer.from(result, 'base64')
      const output = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
      assert.equal(output.length, input.length)
      assert.ok(output.every(Number.isFinite))
      assert.deepEqual(errors, [])
      return output
    }
    await fn(render, page)
  } finally {
    await browser.close()
  }
}
