import { listenSchema, listen } from './render.ts'
import { chamberPatch } from '../src/chamber.ts'
import { soundInfo } from '../src/sounds.ts'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { modes, followsHarmony } from '../src/harmony.ts'
import { readFileSync } from 'node:fs'
import { changes } from '../src/cherry.ts'
import { agentEditsSchema } from '../src/core.ts'
import {
  bandPatch,
  specs,
  inputs,
  outlet,
  taps,
  directPatch,
  synthPatch,
  harmonyPatch,
} from '../src/patch.ts'
import { IDS } from '../src/types.ts'
import { playback, readSession, writeSession } from './client.ts'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const server = new McpServer({ name: 'wirelude', version })
const reply = (data: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] })
const revision = z
  .number()
  .int()
  .nonnegative()
  .describe('Latest session revision, including any draft changes.')
const step = z.number().int().min(0).max(127)
const author = 'MCP'
const localEdit = { readOnlyHint: false, openWorldHint: false, destructiveHint: true }

server.registerTool(
  'wirelude_read',
  {
    description:
      'Read the live eight-bar project, locks and revision. Filter notes by track or absolute sixteenth-note range. Reads the committed project unless preview is true.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      track: z.enum(IDS).optional(),
      from: step.optional(),
      to: z.number().int().min(1).max(128).optional().describe('Exclusive end step.'),
      preview: z.boolean().optional(),
      summary: z.boolean().optional().describe('Omit notes, keeping track controls and counts.'),
    },
  },
  async ({ track, from = 0, to = 128, preview, summary }) => {
    if (from >= to) throw new Error('The range must satisfy from < to.')
    const { revision, project, draft, activity, canUndo, canRedo } = await readSession()
    if (preview && !draft) throw new Error('No draft to preview.')
    const source = preview && draft ? draft.project : project
    const tracks = source.tracks
      .filter((t) => !track || t.id === track)
      .map(({ notes, ...settings }) => ({
        ...settings,
        totalNotes: notes.length,
        notes: summary ? undefined : notes.filter((n) => n.step >= from && n.step < to),
      }))
    return reply({
      revision,
      canUndo,
      canRedo,
      activity: activity.slice(0, 5),
      from,
      to,
      draft: draft && { base: draft.base, author: draft.author, label: draft.label },
      versionRead: preview ? 'draft' : 'committed',
      project: { ...source, tracks },
    })
  },
)

server.registerTool(
  'wirelude_modules',
  {
    description:
      'Discover patch types, parameters and jacks. Omit kind to list names. Use template to obtain a complete working patch, including chamber for recorded instruments and studio effects. For acoustic use instrument 0..9 on a module, or acoustic 1..10 on bass, lead or pad tracks (0 restores synthesis). op patch with value {nodes,cables} replaces the graph. op module adjusts params by id. When presets are listed, pass the chosen preset’s set object to op module.',
    inputSchema: {
      kind: z.string().optional(),
      template: z.enum(['tracks', 'synth', 'band', 'harmony', 'chamber']).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ kind, template }) => {
    if (template)
      return reply(
        {
          tracks: directPatch,
          band: bandPatch,
          synth: synthPatch,
          harmony: harmonyPatch,
          chamber: chamberPatch,
        }[template](),
      )
    if (!kind)
      return reply(Object.fromEntries(Object.entries(specs).map(([k, v]) => [k, v.group + ' / ' + v.name])))
    if (!specs[kind]) throw Error('Unknown module')
    return reply({
      kind,
      ...specs[kind],
      ...soundInfo(kind),
      inputs: inputs(kind),
      outlet: outlet(kind),
      taps: taps(kind),
      ...(followsHarmony(kind)
        ? { patchScale: { op: 'harmony', modes, root: '0=C to 11=B', optOut: 'localScale: true' } }
        : {}),
    })
  },
)

const batch = {
  revision,
  label: z.string().min(1).max(160).optional().describe('Short, single-line description for the studio.'),
  edits: agentEditsSchema.describe(
    'Atomic batch. Use op harmony and value {root:0,mode:"Dorian"} for a shared patch scale or null to restore local scales. Absolute steps 0–127, 16 per bar. replace removes ALL onsets in [from,to), including other drum hits. Drum pitches 36 kick, 38 snare, 42 closed and 46 open hat. Do not transpose drums.',
  ),
}
for (const type of ['propose', 'apply'] as const) {
  server.registerTool(
    'wirelude_' + type,
    {
      description:
        type === 'propose'
          ? 'Stage edits to the committed project for browser A/B listening. Replaces the previous draft without committing.'
          : 'Commit edits to the current project immediately. Clears any draft. Use propose for listening first.',
      annotations: localEdit,
      inputSchema: batch,
    },
    async (input) => reply(await writeSession({ type, ...input, author })),
  )
}

server.registerTool(
  'wirelude_review',
  {
    description:
      'List selectable draft changes by bar, control or project field. The bar index is zero-based. Use these IDs and revision with wirelude_keep. Returns an empty list when there is no draft.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    const { revision, project, draft } = await readSession()
    return reply({
      revision,
      draft: draft && { base: draft.base, author: draft.author, label: draft.label },
      changes: draft ? changes(project, draft.project).map(({ edit, ...info }) => info) : [],
    })
  },
)

server.registerTool(
  'wirelude_keep',
  {
    description:
      'Commit only the selected changes from wirelude_review as one undoable edit. Discards the rest of the draft. Review again if the session revision changed.',
    annotations: localEdit,
    inputSchema: {
      revision,
      ids: z
        .array(z.string().min(1).max(80))
        .min(1)
        .max(128)
        .describe('Distinct IDs from this revision of wirelude_review.'),
    },
  },
  async ({ revision, ids }) => {
    const selected = new Set(ids)
    if (selected.size !== ids.length) throw new Error('Duplicate change ID. Provide each ID only once.')
    const current = await readSession()
    if (current.revision !== revision) throw new Error('Stale revision. Call wirelude_review again.')
    const { project, draft } = current
    if (!draft || draft.base !== revision - 1)
      throw new Error('No current draft. Call wirelude_review again.')
    // Keep the order from changes() so that replacements can free note capacity before adding notes.
    const edits = changes(project, draft.project)
      .filter((c) => selected.has(c.id))
      .map((c) => c.edit)
    if (edits.length !== ids.length) throw new Error('Unknown change ID. Call wirelude_review again.')
    // The store checks the same revision and all locks again at commit time.
    return reply(await writeSession({ type: 'apply', revision, edits, author }))
  },
)

const operations = {
  accept: 'Commit the current draft. Use the revision returned by propose or read.',
  reject: 'Discard the current draft, leaving the committed project unchanged.',
  undo: 'Undo the last committed edit and discard any draft. Lock changes require the studio.',
  redo: 'Restore the last undone edit and discard any draft. Lock changes require the studio.',
}
for (const type of ['accept', 'reject', 'undo', 'redo'] as const) {
  server.registerTool(
    'wirelude_' + type,
    {
      description: operations[type],
      inputSchema: { revision },
      annotations: localEdit,
    },
    async ({ revision }) => reply(await writeSession({ type, revision, author })),
  )
}

server.registerTool(
  'wirelude_playback',
  {
    description:
      'Send playback to open studio tabs. Use original/preview at the same step for A/B. The user must first press Play in the browser to enable audio.',
    inputSchema: { command: z.enum(['play', 'stop', 'original', 'preview']), step: step.optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async ({ command, step }) => reply(await playback(command, step)),
)

server.registerTool(
  'wirelude_listen',
  {
    description:
      'Measure rendered stereo audio, peaks before and after limiting, loudness, crest, clipping indicators and simultaneous spectral overlap. Re-render up to 3 gain corrections (default 2, 0 measures only). Defaults to -16 LUFS, -1.5 dBTP, master 80%. Optional focus prioritizes an arrangement track. compare measures the existing draft against the original without corrections. preview analyzes the draft on its own. exportPair writes matched A/B WAVs. propose stages verified changes only if there is no draft. Never commits.',
    inputSchema: listenSchema.shape,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async (input) => reply(await listen(input, author)),
)

server.registerTool(
  'wirelude_render',
  {
    description:
      'Render the current project or staged draft to a new local stereo WAV in artifacts/. Uses the built player in an offline headless browser. Returns the file path, peak and RMS. No live devices or local sample library. Maximum 90 seconds.',
    inputSchema: { revision, preview: z.boolean().optional() },
    annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
  },
  async ({ revision, preview }) => reply(await (await import('./render.ts')).bounce(revision, preview)),
)

await server.connect(new StdioServerTransport())
