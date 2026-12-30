import assert from 'node:assert/strict'
import test from 'node:test'
import { findSounds, parseCatalog } from '../src/sampleCatalog.ts'
import { makeNode, patchSchema } from '../src/patch.ts'
import { cueRoot, cueIndex, cues } from '../src/media-kit.ts'

test('sample library search handles accented names, multi-part tags and non-Latin names', () => {
  const list = parseCatalog(
    {
      samples: [
        { name: 'Clavé', url: 'clave.wav', tags: ['dry', 'wood'] },
        { name: '玻璃', url: '/glass.wav', tags: ['wet', 'glass'] },
      ],
    },
    'https://library.invalid/drums/catalog.json',
  )
  assert.equal(findSounds(list, 'WOOD clave dry')[0].source, 'https://library.invalid/drums/clave.wav')
  assert.equal(findSounds(list, '玻璃 wet')[0].source, 'https://library.invalid/glass.wav')
  assert.deepEqual(findSounds(list, 'glass wood'), [])
  assert.equal(JSON.stringify(list).includes('@'), false)
})
test('library addresses stay on the explicitly chosen HTTPS or loopback origin', () => {
  for (const url of [
    'file:///disk.wav',
    'data:text/plain,content',
    'https://other.invalid/clip',
    'https://user:pass@library.invalid/a',
    'javascript:alert(0)',
  ])
    assert.throws(() => parseCatalog({ samples: [{ name: 'x', url }] }, 'https://library.invalid/kit'))
  for (const data of [
    false,
    {},
    { samples: new Array(4100) },
    { samples: [{ name: 'x', url: '', tags: false }] },
  ])
    assert.throws(() => parseCatalog(data, 'http://localhost:1234/'))
  assert.throws(() => parseCatalog({ samples: [] }, 'http://library.invalid'))
})
test('128 editable MIDI cues survive project validation while relative mapping still wraps', () => {
  const node = makeNode('samplePlayer', 'deck', 0, 0, { cues: 8, first: 60 })
  assert.equal(cueIndex(node, 59), 7)
  node.params.cues = 128
  node.params.keyMode = 1
  node.text = JSON.stringify(cues(node).map((c, i) => ({ ...c, speed: 1 + i / 100, gate: !!(i % 2) })))
  const saved = patchSchema.parse({ nodes: [node], cables: [] }).nodes[0]
  assert.equal(cueRoot(saved), 0)
  const points = cues(saved)
  assert.equal(points.length, 128)
  for (let key = 0; key < 128; key++) {
    const cue = points[cueIndex(saved, key)]
    assert.deepEqual(cue, { start: key / 128, length: 1 / 128, speed: 1 + key / 100, gate: !!(key % 2) })
  }
  saved.params.cues = 2
  assert.equal(cueIndex(saved, 63), 63)
})
