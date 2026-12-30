// Scripted state regressions only. No model is called, no audio is rated, and a pass
// says nothing about an agent's ability to interpret an instruction.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Conflict, openStore } from '../server/store.ts'
import { changes } from '../src/cherry.ts'
import { applyEdits } from '../src/core.ts'
import { demoProject } from '../src/demo.ts'
import type { Edit, Project } from '../src/types.ts'

// Three starting states of the same arrangement, varying controls only.
const starts: Record<string, Edit[]> = {
  demo: [],
  mix: [
    { op: 'track', track: 'drums', set: { volume: 0.72, pan: -0.1 } },
    { op: 'track', track: 'lead', set: { volume: 0.64, delay: 0.15 } },
  ],
  modulation: [
    { op: 'track', track: 'bass', set: { cutoff: 770, resonance: 1.7 } },
    { op: 'track', track: 'pad', set: { lfoRate: 1.2, lfoDepth: 0.15, cutoff: 880 } },
  ],
}

function setup(t: TestContext, settings: Edit[]) {
  const dir = mkdtempSync(join(tmpdir(), 'wirelude-workflow-'))
  const store = openStore(dir)
  t.after(() => {
    unlinkSync(join(dir, 'session.json'))
    if (existsSync(join(dir, 'session.previous.json'))) unlinkSync(join(dir, 'session.previous.json'))
    rmdirSync(dir)
  })
  const demo = demoProject()
  const project = settings.length ? applyEdits(demo, settings) : demo
  store.dispatch({ type: 'load', revision: store.read().revision, project }, true)
  return store
}

function compareSelection(
  store: ReturnType<typeof openStore>,
  edits: Edit[],
  keep: string,
  expected: Project,
) {
  const before = structuredClone(store.read())
  const staged = store.dispatch({ type: 'propose', revision: before.revision, edits })
  assert.ok(staged.draft)
  assert.deepEqual(staged.project, before.project)
  const all = changes(before.project, staged.draft.project)
  assert.ok(all.length > 1, 'The proposal must contain changes to discard')
  const picked = all.filter((c) => c.id === keep).map((c) => c.edit)
  assert.equal(picked.length, 1)

  // Preview from the committed original. Compare the entire project to independently
  // constructed expectations so that an accidental change on another track fails here.
  const preview = applyEdits(staged.project, picked)
  assert.deepEqual(preview, expected)
  assert.deepEqual(store.read().project, before.project)
  assert.deepEqual(
    changes(before.project, preview).map((c) => c.id),
    [keep],
  )
  const kept = store.dispatch({ type: 'apply', revision: staged.revision, edits: picked }, true)
  assert.deepEqual(kept.project, preview)
  assert.equal(kept.draft, null)
  const undone = store.dispatch({ type: 'undo', revision: kept.revision }, true)
  assert.deepEqual(undone.project, before.project)
}

for (const [name, settings] of Object.entries(starts)) {
  const prefix = 'Scripted regression / ' + name + ' / '

  test(prefix + 'keep only bar 8 of the drum changes', (t) => {
    const store = setup(t, settings)
    const expected = structuredClone(store.read().project)
    const drums = expected.tracks[0]
    // The proposal removes the last beat of bars 7 and 8, and modifies a separate track.
    const replacement = drums.notes.filter((n) => n.step >= 96 && n.step % 16 < 12)
    drums.notes = drums.notes.filter((n) => n.step < 124)
    compareSelection(
      store,
      [
        { op: 'replace', track: 'drums', from: 96, to: 128, notes: replacement },
        { op: 'track', track: 'pad', set: { delay: 0.61 } },
      ],
      'drums:bar:7',
      expected,
    )
  })

  test(prefix + 'keep only cutoff and retain the hand-adjusted modulation', (t) => {
    const store = setup(t, settings)
    const manual = store.dispatch(
      {
        type: 'apply',
        revision: store.read().revision,
        edits: [{ op: 'track', track: 'pad', set: { lfoDepth: 0.27 } }],
      },
      true,
    )
    assert.equal(manual.project.tracks[3].lfoDepth, 0.27)
    const expected = structuredClone(manual.project)
    expected.tracks[3].cutoff = 1320
    compareSelection(
      store,
      [
        { op: 'track', track: 'pad', set: { cutoff: 1320, lfoDepth: 0.9, lfoTarget: 'volume' } },
        { op: 'track', track: 'bass', set: { pan: 0.3 } },
      ],
      'pad:cutoff',
      expected,
    )
  })

  test(prefix + 'reject a mixed batch atomically when one track is locked', (t) => {
    const store = setup(t, settings)
    store.dispatch(
      {
        type: 'apply',
        revision: store.read().revision,
        edits: [{ op: 'lock', track: 'bass', locked: true }],
      },
      true,
    )
    const locked = structuredClone(store.read())
    assert.throws(
      () =>
        store.dispatch({
          type: 'propose',
          revision: locked.revision,
          edits: [
            { op: 'track', track: 'lead', set: { delay: 0.48 } },
            { op: 'replace', track: 'bass', from: 112, to: 128, notes: [] },
          ],
        }),
      /bass is locked/,
    )
    assert.deepEqual(store.read(), locked)
  })

  test(prefix + 'reject a stale proposal and a stale selection after a manual edit', (t) => {
    const store = setup(t, settings)
    const start = store.read()
    const edits: Edit[] = [{ op: 'track', track: 'pad', set: { delay: 0.91, volume: 0.4 } }]
    const staged = store.dispatch({ type: 'propose', revision: start.revision, edits })
    assert.ok(staged.draft)
    const picked = changes(start.project, staged.draft.project)
      .filter((c) => c.id === 'pad:delay')
      .map((c) => c.edit)
    assert.equal(picked.length, 1)
    store.dispatch(
      {
        type: 'apply',
        revision: staged.revision,
        edits: [{ op: 'track', track: 'pad', set: { delay: 0.12 } }],
      },
      true,
    )
    const manual = structuredClone(store.read())
    assert.equal(manual.project.tracks[3].delay, 0.12)
    assert.equal(manual.draft, null)
    assert.throws(() => store.dispatch({ type: 'propose', revision: start.revision, edits }), Conflict)
    assert.throws(
      () => store.dispatch({ type: 'apply', revision: staged.revision, edits: picked }, true),
      Conflict,
    )
    assert.throws(() => store.dispatch({ type: 'accept', revision: staged.revision }), Conflict)
    assert.deepEqual(store.read(), manual)
  })
}
