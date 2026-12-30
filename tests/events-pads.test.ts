import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PadGrid, pushPad, updatePadLights } from '../src/PadGrid.tsx'
import { demoProject } from '../src/demo.ts'
import { processEvents } from '../src/events.ts'
import { makeNode, noteStream } from '../src/patch.ts'

const context = { steps: 16, tracks: [], cycle: 0, bpm: 120, side: [] }
const cell = { pitch: 36, step: 2, velocity: 0.8, length: 0.5 }
const pad = (kind: string) => ({ ...makeNode(kind, 'pads', 0, 0), pattern: [cell] })

test('8×8 pad matrix renders without Web MIDI and exposes all positions', () => {
  const html = renderToStaticMarkup(
    createElement(PadGrid, { node: pad('push2Control'), set: () => {}, play: () => {} }),
  )
  assert.equal(html.match(/type="button"/g)?.length, 64)
  assert.match(html, /aria-label="C2"/)
  assert.match(html, /aria-label="D#7"/)
  assert(!html.includes('Enable pad lights'))
})
test('Push User Port accepts the dedicated note range and ignores other MIDI controls', () => {
  const decode = (...bytes: number[]) => pushPad(Uint8Array.from(bytes))
  assert.deepEqual(decode(144, 36, 127), { index: 0, velocity: 1 })
  assert.deepEqual(decode(144, 99, 64), { index: 63, velocity: 64 / 127 })
  assert.deepEqual(decode(128, 36, 120), { index: 0, velocity: 0 })
  assert.deepEqual(decode(144, 36, 0), { index: 0, velocity: 0 })
  assert.equal(decode(176, 45, 127), undefined)
  assert.equal(decode(144, 100, 127), undefined)
  assert.equal(decode(144, 35, 127), undefined)
  assert.equal(decode(144, 60), undefined)
})
test('LED updates only send changed pad colors and no messages after disconnect', () => {
  const messages: number[][] = []
  const port = { state: 'connected', send: (data: number[]) => messages.push(data) } as unknown as MIDIOutput
  const off = Array(64).fill(0)
  const colors = [...off]
  colors[0] = 126
  colors[63] = 1
  updatePadLights(port, colors, off)
  assert.deepEqual(messages, [
    [0x90, 36, 126],
    [0x90, 99, 1],
  ])
  updatePadLights(port, colors, colors)
  assert.equal(messages.length, 2)
  updatePadLights(port, off, colors)
  assert.deepEqual(messages.slice(2), [
    [0x90, 36, 0],
    [0x90, 99, 0],
  ])
  Object.assign(port, { state: 'disconnected' })
  updatePadLights(port, colors)
  assert.equal(messages.length, 4)
})
test('a stored grid follows the clock, reverses and gives way to live key presses', () => {
  const node = pad('push2Control')
  assert.deepEqual(
    processEvents(node, [], context).map((n) => n.step),
    [2, 10],
  )
  const grid = pad('grid')
  assert.deepEqual(
    processEvents(
      grid,
      [0, 1, 4].map((step) => ({ ...cell, step })),
      context,
    ).map((n) => n.step),
    [4],
  )
  const dot = pad('dotSequencer')
  dot.params.reverse = 1
  assert.deepEqual(
    processEvents(dot, [], context).map((n) => n.step),
    [5, 13],
  )
  const project = { ...demoProject(), patch: { nodes: [node], cables: [] } }
  const live = { ...cell, pitch: 71, step: 0 }
  assert.deepEqual(noteStream(project, 0, { id: 'pads', note: live }).get('pads'), [live])
})
