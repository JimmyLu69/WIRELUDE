import type { musicReview } from '../src/music-critic.ts'
import { gameSchema, listenSchema, listen, analyzeStudio } from './render.ts'
import { request } from './client.ts'
import { designSound } from '../src/design.ts'
import { previewPlan } from '../src/arrange.ts'
import { musicalReading } from '../src/direction-review.ts'
import { scoreMap } from '../src/score-map.ts'
import { sectionNames, voiceParts } from '../src/passage.ts'
import { advise, ordered } from '../src/committee.ts'
import { strategies } from '../src/develop.ts'
import { playability } from '../src/playability.ts'
import { alignment } from '../src/latency.ts'
import { directSong, localPrints, streamSong } from '../src/live-song.ts'
import { splitInserts, realtime } from '../src/live-rack.ts'
import { conductor } from '../src/conductor.ts'
import { packs, packSource, describePack } from '../src/packs.ts'
import { makeLane, makeClip, laneSources, styles, processorNames } from '../src/production.ts'
import { chamberPatch } from '../src/chamber.ts'
import { soundInfo } from '../src/sounds.ts'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { modes, followsHarmony } from '../src/harmony.ts'
import { readFileSync } from 'node:fs'
import { useInstalled } from './installed.ts'
import { changes, selectedEdits, noteView } from '../src/cherry.ts'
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
      'Read the pattern and optional production timeline, locks and revision. Filter notes by track or absolute sixteenth-note range. Reads the committed project unless preview is true.',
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
    const [{ revision, project, draft, activity, canUndo, canRedo }, host] = await Promise.all([
      readSession(),
      request<{ version: string; tools: number }>('capabilities', { version, tools: 41 }).catch(() => null),
    ])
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
      connection: {
        version,
        tools: 41,
        host: host?.version ?? null,
        compatible: host?.version === version && host?.tools === 41,
      },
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
      'List individual timeline note changes and selectable arrangement bars, controls and project fields. Pass notes=true to expand arrangement bars to individual note IDs. The bar index is zero-based. Use these IDs and revision with wirelude_keep. Returns an empty list when there is no draft.',
    inputSchema: { notes: z.boolean().optional() },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ notes }) => {
    const { revision, project, draft } = await readSession()
    const rows = draft ? changes(project, draft.project) : []
    return reply({
      revision,
      draft: draft && { base: draft.base, author: draft.author, label: draft.label },
      changes: (notes ? noteView(project, rows) : rows).map(({ edit, selectNotes, ...info }) => info),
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
        .max(8192)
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
    const rows = changes(project, draft.project)
    const picks = (ids.some((id) => id.startsWith('event:')) ? noteView(project, rows) : rows).filter((c) =>
      selected.has(c.id),
    )
    const edits = selectedEdits(project, picks)
    if (picks.length !== ids.length) throw new Error('Unknown change ID. Call wirelude_review again.')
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
    inputSchema: {
      command: z.enum(['play', 'stop', 'original', 'preview']),
      step: z.number().int().min(0).max(16383).optional(),
    },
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
      'Export a local stereo WAV with integrated LUFS, true peak, peak and RMS. Set game={} for PCM layers, folded tails, Unity/Godot scripts and Unreal data. Set game.bars to end after that many bars including the intro. game.introBars plays once, game.tailSeconds folds into repeats. Set game.processed=true to include groups/master via ordered deltas that sum at unity after common gain. Default stems precede groups/master. Offline built player, no live devices or private samples. WAV up to 20 minutes.',
    inputSchema: { revision, preview: z.boolean().optional(), game: gameSchema.optional() },
    annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
  },
  async ({ revision, preview, game }, extra) => {
    const progressToken = extra._meta?.progressToken
    let sent = Promise.resolve()
    const result = await (
      await import('./render.ts')
    ).bounce(revision, preview, {
      game,
      progress: (progress, message) => {
        if (progressToken == null) return
        sent = sent
          .then(() =>
            extra.sendNotification({
              method: 'notifications/progress',
              params: { progressToken, progress, total: 100, message },
            }),
          )
          .catch(() => {})
      },
    })
    await sent
    return reply(result)
  },
)

const inspect = { readOnlyHint: true, openWorldHint: false }
server.registerTool(
  'wirelude_monitor',
  {
    description: 'Read the last browser meter snapshot with its age. No browser audio is collected.',
    annotations: inspect,
    inputSchema: {},
  },
  async () => {
    const last = await request<{ received: number } | null>('monitor')
    return reply({ last, ageMs: last ? Date.now() - last.received : null })
  },
)
server.registerTool(
  'wirelude_instruments',
  {
    description:
      'Inspect optional recordings without downloading. Specify pack, MIDI pitch and desired articulation for actual sample, layers, model and fallback.',
    annotations: inspect,
    inputSchema: {
      pack: z.enum(packs).optional(),
      pitch: z.number().int().min(21).max(108).optional(),
      style: z.enum(styles).optional(),
      velocity: z.number().min(0.001).max(1).optional(),
    },
  },
  async ({ pack, pitch, style, velocity }) =>
    reply(
      pack
        ? describePack(pack, makeLane(packSource[pack]), pitch, style, velocity)
        : packs.map((p) => describePack(p, makeLane(packSource[p])).library),
    ),
)
server.registerTool(
  'wirelude_performance',
  {
    description:
      'Inspect routing and live rack timing (approximate ms, budgetPct, incidents, hot stage). Optional freeze or restore a playing lane temporarily. Manual freeze tests a reference signal first, rejects error above -54 dB. Read again to verify. Does not edit the project.',
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      revision,
      action: z.enum(['freeze', 'restore']).optional(),
      lane: z.string().min(1).max(80).optional(),
    },
  },
  async ({ revision, action, lane }) => {
    if (action) {
      if (!lane) throw Error('Choose a lane')
      return reply(await request<object>('performance', { revision, action, lane }))
    }
    const s = await readSession()
    if (s.revision !== revision) throw Error('Stale revision')
    const p = s.project,
      t = p.production?.timeline
    const active = await request<{ revision: number; received: number } | null>('monitor')
    const matching = active?.revision === revision ? { ...active, ageMs: Date.now() - active.received } : null
    const dryMiB = t
      ? (conductor(t, p.bpm).duration * 48000 * 8 * t.lanes.filter((l) => l.source !== 'group').length) /
        1048576
      : 0
    return reply({
      revision,
      mode: !t ? 'graph' : !directSong(p) ? 'print' : streamSong(p) ? 'stream' : 'stems',
      dryMiB,
      localPrints: localPrints(p),
      latencyFrames: t
        ? alignment(
            t.lanes.map((l) => ({ ...l, chain: splitInserts(l).live })),
            p.production!.master,
          ).master.output
        : 0,
      masterOffline: p.production?.master.filter((f) => !f.bypass && !realtime(f)).map((f) => f.kind),
      lanes: t?.lanes.map((l) => {
        const { live, print } = splitInserts(l)
        return {
          id: l.id,
          live: live.map((f) => f.kind),
          print: print.map((f) => f.kind),
          detectors: [...new Set(live.flatMap((f) => (f.key ? [f.key] : [])))],
        }
      }),
      monitor: matching,
    })
  },
)
const musicSchema = {
  revision,
  feedbackLoop: z
    .boolean()
    .optional()
    .describe(
      'For music or improve, remeasure a bounded mix repair and return the before/after evidence and edits.',
    ),
  goal: z.enum(['balanced', 'warm', 'clear', 'punch', 'natural']).optional(),
  target: z.number().min(-30).max(-10).optional(),
  ceiling: z.number().min(-9).max(-1.2).optional(),
  budget: z.number().int().min(0).max(8).optional(),
  budgetMs: z.number().min(1000).max(240000).optional(),
  master: z.number().min(0).max(1).optional(),
  only: z
    .array(z.string().min(1).max(80))
    .nonempty()
    .max(128)
    .optional()
    .describe('Restrict edits to these unlocked lane or track IDs. Disallows master changes.'),
  from: z
    .number()
    .min(0)
    .max(16383)
    .optional()
    .describe('Inclusive absolute sixteenth step. Range edits affect notes only.'),
  to: z.number().positive().max(16384).optional().describe('Exclusive end step.'),
  allowPitch: z
    .boolean()
    .optional()
    .describe('Allow the composer to reduce large octave leaps. Off by default.'),
  development: z
    .boolean()
    .optional()
    .describe(
      'Try section-layer, pickup and melodic response edits. Budget 4 also checks a combination. Pitch preserved unless allowPitch.',
    ),
  section: z
    .enum(sectionNames)
    .optional()
    .describe(
      'Section label from analyze_structure.music.form. Missing sections are never expanded to the whole song.',
    ),
  occurrence: z
    .number()
    .int()
    .min(1)
    .max(1024)
    .optional()
    .describe('One-based section occurrence, default 1.'),
  firstBar: z.number().int().min(1).max(1024).optional().describe('Inclusive bar number starting at 1.'),
  lastBar: z.number().int().min(1).max(1024).optional().describe('Inclusive ending bar number.'),
  parts: z
    .array(z.enum(voiceParts))
    .min(1)
    .max(7)
    .optional()
    .describe('Restrict note changes to these parts, including inside mix clips.'),
  preserveMelody: z.boolean().optional().describe('Do not touch melody notes or reassign their instrument.'),
  strategy: z.enum(strategies).optional(),
  pulses: z.number().int().min(0).max(128).optional(),
  resolution: z.number().int().min(1).max(16).optional(),
  seed: z.number().int().min(0).max(65535).optional(),
  preferredRole: z.string().max(40).optional(),
  usePreferences: z
    .boolean()
    .optional()
    .describe('Use an explicitly shared local role preference. No vote history is exposed.'),
}
server.registerTool(
  'wirelude_plan',
  {
    description:
      'Inspect a bounded English or Chinese direction before rendering. Lists allowed steps, exceptions, instrument lanes, motifs, non-chord resolutions and limits. Name an existing instrument, or prefix one instruction with @[lane-id] to resolve ambiguity. Use auto for diagnosis-led arrangement. Supports notes, pan, reverb, saturation, slot N wet X% or slot N frequency 2 kHz gain -3 dB Q 1.2. Follow with wirelude_music using director and revision. No edits.',
    annotations: inspect,
    inputSchema: { revision: z.number().int().nonnegative(), brief: z.string().trim().min(1).max(400) },
  },
  async ({ revision, brief }) => {
    const s = await readSession()
    if (s.revision !== revision) throw Error('Stale revision')
    return reply({
      revision,
      plan: previewPlan(s.project, brief),
      reading: musicalReading(scoreMap(s.project)),
      next: 'wirelude_music',
    })
  },
)
for (const name of [...strategies, 'check_playability', 'analyze_structure'] as const) {
  server.registerTool(
    'wirelude_' + name,
    {
      annotations: inspect,
      inputSchema: musicSchema,
      description:
        {
          develop_motif:
            'Answer the first four notes later in the selection. Pitch inversion requires allowPitch.',
          reharmonize: 'Propose up to three diatonic backing and bass substitutions with allowPitch enabled.',
          orchestrate: 'Reassign playable timeline voices by register, or thin accompaniment inside a range.',
          generate_transition: 'Shape a fill and crescendo into the end of the selection.',
          create_variations:
            'Generate deterministic rhythmic variations using seed, pulses and resolution per beat.',
          humanize_performance: 'Vary accents and microtiming while preserving downbeats.',
          analyze_structure:
            'Map phrase returns, true chord boundaries, sustain, sections and uncertainty from the score.',
          check_playability:
            'Check strings, register, mapped drum families, breath limits and modeled connections.',
        }[name] + ' Read only. For creation tools budget > 0 re-renders candidates. Propose separately.',
    },
    async ({ revision, ...opts }) => {
      const session = await readSession()
      if (session.revision !== revision) throw Error('Stale revision')
      const p = session.project
      if (name === 'check_playability') return reply({ revision, ...playability(p) })
      const score = scoreMap(p)
      if (name === 'analyze_structure') return reply({ revision, ...score, reading: musicalReading(score) })
      const options = { ...opts, strategy: name, goal: opts.goal ?? ('natural' as const), development: true }
      if (opts.budget) return reply(await analyzeStudio(revision, 'music', options))
      const plans = ordered(await advise(p, score, options))
      return reply({
        revision,
        verified: false,
        plans,
        reason: plans.length
          ? undefined
          : name === 'reharmonize' && !opts.allowPitch
            ? 'Enable allowPitch for reharmonization'
            : 'No applicable unlocked passage',
      })
    },
  )
}
for (const [name, description] of Object.entries({
  music: 'Full score, acoustic evidence and optional verified edit proposals.',
  analyze_harmony: 'Bar-level chords, functions, cadences, modulation evidence, alternative keys.',
  analyze_melody: 'Phrases, relative-interval motifs, leaps and contour for each melodic voice.',
  analyze_groove: 'Kick and bass alignment, swing, offbeat proportion and accents.',
  analyze_arrangement:
    'Heuristic sections with ranges, density, recurrence, confidence, active parts and energy.',
  analyze_timbre: 'Rendered spectral and spatial balance, transients, sustain, and likely masking pairs.',
  analyze_emotion: 'Interpretive mood cues with uncertainty from tempo, key and measured activity.',
  critique: 'Return music problems, evidence, roles and suggested actions without changing anything.',
  compare:
    'Compare committed audio with the pending proposal at the same revision. Reports loudness offsets and music changes.',
  improve:
    'Audition bounded role proposals, independently verify output, return safe improvements to propose.',
})) {
  server.registerTool(
    'wirelude_' + name,
    {
      description: description + ' Read-only. Use wirelude_propose separately for edits.',
      annotations: inspect,
      inputSchema: {
        ...musicSchema,
        ...(name === 'music' || name === 'improve'
          ? {
              referenceStyle: z
                .string()
                .min(1)
                .max(32768)
                .optional()
                .describe(
                  'Contents of a saved WIRELUDE style JSON file. Create an editable arrangement and remeasure a short render. Use only revision, referenceStyle, optional variation and passes. No raw audio.',
                ),
              variation: z.enum(['balanced', 'sparse', 'driving']).optional(),
              passes: z
                .number()
                .int()
                .min(0)
                .max(3)
                .optional()
                .describe('Bounded corrections after the first reference measurement. Default 2.'),
              director: z
                .string()
                .trim()
                .min(1)
                .max(400)
                .optional()
                .describe(
                  'English or Chinese multi-part direction or auto for score-led planning. Return the plan and up to three rendered alternatives with metrics and edits. Use only revision, director and optional shape.',
                ),
              shape: z
                .boolean()
                .optional()
                .describe('Include timbre, FX and automation on unrestricted whole-score arrangements.'),
            }
          : {}),
      },
    },
    async ({ revision, ...options }) => {
      if (options.referenceStyle) {
        if (Object.keys(options).some((k) => !['referenceStyle', 'variation', 'passes'].includes(k)))
          throw Error('Use referenceStyle with variation and passes only')
        return reply(await analyzeStudio(revision, 'music', options))
      }
      if (options.variation != null || options.passes != null)
        throw Error('variation and passes require referenceStyle')
      if (options.director) {
        if (Object.keys(options).some((k) => k !== 'director' && k !== 'shape'))
          throw Error('Use director alone or with shape')
        return reply(
          await analyzeStudio(revision, 'music', { director: options.director, shape: options.shape }, false),
        )
      }
      if (options.shape != null) throw Error('shape requires director')
      if (options.feedbackLoop) {
        if (name !== 'improve' && name !== 'music') throw Error('Use feedbackLoop with music or improve')
        if (Object.keys(options).some((k) => k !== 'feedbackLoop'))
          throw Error('Use feedbackLoop alone for a project-wide check, or omit it for a scoped review')
        return reply(await analyzeStudio(revision, 'music', { feedbackLoop: true }, false))
      }
      const budget = name === 'improve' ? (options.budget ?? 3) : name === 'music' ? (options.budget ?? 0) : 0
      const role =
        options.preferredRole ??
        (options.usePreferences
          ? (await request<Record<string, string>>('preferences'))[options.goal ?? 'balanced']
          : undefined)
      const r = (await analyzeStudio(
        revision,
        'music',
        { ...options, preferredRole: role, budget },
        name === 'compare',
      )) as Awaited<ReturnType<typeof musicReview>> & { revision: number }
      const { score, audio, sources, timbre, emotion, critique, roles, flags, comparison } = r
      const view = { revision, partial: score.partial, elapsedMs: r.elapsedMs }
      const { harmony, melody, groove, arrangement } = score.music
      switch (name) {
        case 'analyze_harmony':
          return reply({
            ...view,
            harmony,
            changes: score.music.changes,
            harmonicHints: audio.harmonicHints,
            declared: score.declaredKey,
            score: score.inferredKey,
            audio: audio.audioKey,
          })
        case 'analyze_melody':
          return reply({ ...view, melody })
        case 'analyze_groove':
          return reply({ ...view, groove, tempo: score.tempo, attacksPerSecond: audio.attacksPerSecond })
        case 'analyze_arrangement':
          return reply({ ...view, arrangement, arc: score.music.arc, barDb: audio.barDb })
        case 'analyze_timbre':
          return reply({ ...view, timbre, sources })
        case 'analyze_emotion':
          return reply({ ...view, emotion })
        case 'critique':
          return reply({ ...view, critique, roles, flags })
        case 'compare':
          return reply({ ...view, comparison })
        default:
          return reply(r)
      }
    },
  )
}
server.registerTool(
  'wirelude_mix',
  {
    description:
      'Render and verify three level-matched mix alternatives. Returns measurements and edit arrays, never writes a draft. Use wirelude_propose to audition one.',
    annotations: inspect,
    inputSchema: {
      revision,
      target: z.number().min(-30).max(-10).optional(),
      ceiling: z.number().min(-9).max(-1.2).optional(),
      preferred: z.enum(['warm', 'punch', 'clear']).optional(),
      reference: z
        .object({
          lufs: z.number(),
          peak: z.number(),
          crest: z.number(),
          bands: z.array(z.number().min(0).max(100)).length(6),
        })
        .optional(),
    },
  },
  async ({ revision, ...options }) => reply(await analyzeStudio(revision, 'mix', options)),
)
server.registerTool(
  'wirelude_diagnose',
  {
    description:
      'Scan internal module taps, track and effect outputs and return the first overload and possible repairs.',
    annotations: inspect,
    inputSchema: { revision, profile: z.boolean().optional() },
  },
  async ({ revision, profile }) => reply(await analyzeStudio(revision, 'diagnose', { profile })),
)
server.registerTool(
  'wirelude_design',
  {
    description:
      'Build a patch edit for the selected pattern lane. Try warm, wide, bright, ambient, pluck, bell, dry or a preset name. No session change.',
    annotations: inspect,
    inputSchema: { revision, track: z.enum(['bass', 'lead', 'pad']), prompt: z.string().min(1).max(500) },
  },
  async ({ revision, track, prompt }) => {
    const s = await readSession()
    if (s.revision !== revision) throw Error('Stale revision')
    return reply({ revision, edits: designSound(s.project, track, prompt) })
  },
)
server.registerTool(
  'wirelude_timeline',
  {
    description:
      'Discover production lane sources, styles, processors and a valid new track and clip to include in an op production edit. Times are in sixteenths. For instrument notes use op region, lane and clip IDs, from and to in source steps and an array of notes. Replaces only onsets within [from,to).',
    annotations: inspect,
    inputSchema: { source: z.enum(laneSources).optional() },
  },
  async ({ source }) =>
    reply({ laneSources, styles, processorNames, lane: makeLane(source ?? 'piano'), clip: makeClip(0, 16) }),
)
server.registerTool(
  'wirelude_versions',
  {
    description:
      'List versions, get a snapshot by id, or inspect a three-way merge into the current project. Only propose when conflicts is empty.',
    inputSchema: { id: z.string().optional(), merge: z.boolean().optional() },
    annotations: inspect,
  },
  async ({ id, merge }) =>
    reply(
      id
        ? await request<object>('versions', { action: merge ? 'merge' : 'get', id })
        : { versions: await request('versions') },
    ),
)
server.registerTool(
  'wirelude_branch',
  {
    description:
      'Save an independent named branch without replacing a draft. Pass author, edits and optionally a parent version id. Alternatively pass brief alone with author and label for up to three sibling arrangements. English/Chinese parts, section names, bar ranges and keep melody supported. No session change.',
    inputSchema: {
      revision,
      author: z.string().min(1).max(100),
      label: z.string().min(1).max(100),
      parent: z.string().optional(),
      brief: z.string().trim().min(1).max(400).optional(),
      edits: agentEditsSchema.optional(),
      draft: z.boolean().optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  async (input) => {
    if (input.brief && (input.parent || input.edits || input.draft))
      throw Error('Choose brief or explicit branch inputs')
    return reply(await request<object>('versions', { action: input.brief ? 'arrange' : 'save', ...input }))
  },
)
if (!(await useInstalled('mcp'))) await server.connect(new StdioServerTransport())
