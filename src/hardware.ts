import type { ModuleSpec, PatchNode, Unit } from './patchTypes'
import { clamp, option, value } from './events-kit'

// Korg volca beats MIDI implementation, controller numbers 40–59.
// https://cdn.korg.com/us/support/download/files/456d19dc4cc9e6e73f7ed9ac34e38aec.pdf
const volcaControls = [
  'Kick level',
  'Snare level',
  'Low tom level',
  'High tom level',
  'Closed hat level',
  'Open hat level',
  'Clap level',
  'Claves level',
  'Agogo level',
  'Crash level',
  'Clap speed',
  'Claves speed',
  'Agogo speed',
  'Crash speed',
  'Stutter time',
  'Stutter depth',
  'Tom decay',
  'Closed hat decay',
  'Open hat decay',
  'Hat grain',
]
// Roger Linn Design, Panel Settings, remote color changes with CC 20/21/22.
// https://www.rogerlinndesign.com/support/linnstrument-support-panel-settings
const colors = [
  'Default',
  'Red',
  'Yellow',
  'Green',
  'Cyan',
  'Blue',
  'Magenta',
  'Off',
  'White',
  'Orange',
  'Lime',
  'Pink',
]
const channel = value('Channel', 1, 16, 1)
const controls = {
  channel,
  source: option('Send', ['Fixed', 'Velocity', 'Pitch', 'Pressure', 'Wheel']),
  value: value('Fixed value', 0, 127, 64),
}
export const hardwareSpecs: Record<string, ModuleSpec> = {
  midiCC: {
    name: 'MIDI CC',
    group: 'Hardware',
    inputs: ['events'],
    description: 'Send a controller message on each input event. Select a MIDI output first.',
    params: { ...controls, controller: value('Controller', 0, 119, 1) },
  },
  volcaBeatsControl: {
    name: 'Volca Beats control',
    group: 'Hardware',
    inputs: ['events'],
    description:
      'Drive a Korg volca beats part level, PCM speed, stutter or percussion parameter. Enable MIDI RX ShortMessage on the device.',
    params: { ...controls, parameter: option('Parameter', volcaControls) },
  },
  linnstrumentControl: {
    name: 'LinnStrument lights',
    group: 'Hardware',
    inputs: ['events'],
    description:
      'Light a LinnStrument pad on each trigger. Use a fixed column or scan from it with pitch. Stop to restore the pad defaults.',
    params: {
      channel,
      column: value('Column', 1, 25, 1),
      row: value('Row', 0, 7, 0),
      color: option('Color', colors, 3),
      mode: option('Address', ['Fixed', 'By pitch']),
      width: option('Layout', ['25 columns', '16 columns']),
      base: value('First note', 0, 127, 36),
    },
  },
}

export function createHardware(ctx: BaseAudioContext, n: PatchNode, port?: MIDIOutput): Unit | undefined {
  if (!Object.hasOwn(hardwareSpecs, n.kind)) return
  if (!port || 'startRendering' in ctx) return {}
  const params = n.params
  const pads = new Set<number>()
  const status = 0xb0 + clamp(Math.round(params.channel) - 1, 0, 15)
  let closed = false
  const byte = (v: number) => clamp(Math.round(Number.isFinite(v) ? v : 0), 0, 127)
  function send(controller: number, value: number, at?: number) {
    if (port?.state !== 'connected') return
    try {
      port.send([status, byte(controller), byte(value)], at)
    } catch {
      /* A USB device can disconnect during scheduling. */
    }
  }
  function pad(x: number, y: number, color: number, at?: number) {
    send(20, x, at)
    send(21, y, at)
    send(22, color, at)
  }
  return {
    trigger(time, _duration, pitch, velocity, note) {
      if (closed || port.state !== 'connected' || !Number.isFinite(time)) return
      const at = performance.now() + Math.max(0, time - ctx.currentTime) * 1000
      if (n.kind === 'linnstrumentControl') {
        const width = params.width ? 16 : 25
        const x = params.column + (params.mode ? Math.round(pitch) - params.base : 0)
        if (x < 1 || x > width) return
        pad(x, params.row, params.color, at)
        pads.add(params.row * 32 + x)
        return
      }
      const val = [
        params.value,
        velocity * 127,
        pitch,
        (note?.pressure ?? 0) * 127,
        (note?.wheel ?? 0) * 127,
      ][params.source]
      const control = n.kind === 'midiCC' ? params.controller : params.parameter + 40
      send(control, val, at)
    },
    dispose() {
      closed = true
      for (const id of pads) pad(id % 32, Math.floor(id / 32), 0)
      pads.clear()
    },
  }
}
