# WIRELUDE

Maintenance freeze from 2.10.2. Unless the owner explicitly reopens feature work,
limit product changes to bug fixes, regression checks and related documentation.
Keep reference evaluation labels and playback budgets fixed when verifying fixes.

For music edits, use the local `wirelude` MCP tools or the CLI from this project root.
The browser, CLI and MCP server share one session at `http://127.0.0.1:4317`.
Start it with `npm run dev` if offline. Install dependencies with `npm ci` on first use.
Use a trusted workspace in Codex. Claude Code may prompt to enable the project MCP server.
The stdio command for another MCP client is `node --import tsx server/mcp.ts` with the project root as its working directory.

## Editing a session

1. Call `wirelude_read` to get the latest revision, project and track locks. Narrow a read with `track`, `from` and `to`. Use `preview: true` to inspect the pending draft.
2. Call `wirelude_propose` with `revision`, `label` and `edits` for an A/B audition. It starts from the committed project and replaces any existing draft. Use `wirelude_apply` for a direct edit. Each accepted request increments the revision. If the project changed, read again and reconcile the user's recent changes.
3. Browser audio requires a first click on Play. Send `wirelude_playback` commands `original` and `preview` with the same `step` to compare. A listener count only confirms a connection. Use `stop` to end playback.
4. Call `wirelude_review` with `{}` to see the current revision and selectable changes. Each change has an `id`, `track`, `label` and `detail`. Note changes also have a zero-based `bar`, so bar 8 has index 7.
5. To keep part of the draft, call `wirelude_keep` with the review's `revision` and a nonempty `ids` array. For example, if the review returned revision 12 and both IDs, use `{"revision":12,"ids":["drums:bar:7","bass:cutoff"]}` to keep the final drum bar and the bass filter cutoff together. Unselected changes are discarded. Use only IDs in that review. Unknown IDs, duplicates or a stale revision reject the entire selection. Review again after any intervening change.
6. To keep or discard the whole draft, use `wirelude_accept` or `wirelude_reject` with the latest revision. A committed change, undo or redo also discards the draft. Locks and loading whole projects are controlled in the browser. Use `wirelude_undo` and `wirelude_redo` for individual committed edits. One `wirelude_keep` is one undo step.

## Edit format

Eight bars in 4/4 use 128 absolute sixteenth-note steps, starting at zero. Bar 5 starts at step 64.
Track IDs are `drums`, `bass`, `lead`, `pad`. A `replace` changes every note starting in `[from, to)` on one track. Preserve other notes in that interval explicitly. An empty notes array clears it. Drum pitches are 36 kick, 38 snare, 42 closed hat and 46 open hat.
Use `project` for tempo or metadata, `track` for controls, `transpose` for pitched tracks, and `replace` for notes. See `src/types.ts` for units and ranges.

One valid edit batch for a draft

```json
[
  {"op":"track","track":"pad","set":{"lfoTarget":"cutoff","lfoRate":0.5,"lfoDepth":0.3}},
  {"op":"transpose","track":"lead","from":64,"to":128,"semitones":-12}
]
```

## CLI fallback

`node --import tsx server/cli.ts read` prints the complete session as JSON.
Save an edit array in a separate file. Run `node --import tsx server/cli.ts propose <revision> edits.json "Softer ending"`.
Use the new revision for `accept`, `reject`, `undo` or `redo`. Run `node --import tsx server/cli.ts --help` for all commands.
Only the server writes the session history in `.wirelude/`.

## Development

Run `npm test` and `npm run build` after code changes. Use a separate `WIRELUDE_DATA_DIR` and `WIRELUDE_PORT` when testing against a live server so the creator's project is preserved.

## Production and branches

See docs/production.md for the optional timeline and master rack. Read the current project before making an edit. Use wirelude_timeline for valid lane and clip templates. A production operation replaces all production settings. To replace only instrument note onsets use an op region edit with lane, clip, from, to and notes in source steps. Frozen and locked lanes must be left alone.

Use wirelude_mix to render three alternatives without changing the session. Inspect verified and metrics before proposing any edits. Use wirelude_diagnose to inspect output taps and wirelude_monitor to check the age and state of the latest browser report. These tools cannot measure the analog speaker signal.

For concurrent edits, save each proposal with wirelude_branch and its author. Request wirelude_versions with id and merge=true to compare the branch against the current revision. Do not apply a result with conflicts. Keep the existing draft until the user chooses what to do with it.

## Modular graph and rendering

Read the committed graph from project.patch. Call wirelude_modules with {} for kind names, { "kind": "fmSynth" } for ports and parameter limits, or { "template": "tracks" }, { "template": "synth" } or { "template": "band" } for a working graph. Propose topology as a single { "op": "patch", "value": { "nodes": [...], "cables": [...] } } edit. Preserve existing routing where relevant. For individual knobs, prefer { "op": "module", "id": "existingModuleId", "set": { "cutoff": 1800 } }. Check track locks and preserve the intended sound of protected tracks. Patch transport can have its own length and meter. See docs/agents.md.

For mix feedback, call wirelude_listen with the current revision. Use passes=0 to measure only. By default it renders the mix and tests gain changes without editing the session. Set propose=true to stage a verified result when there is no draft. For an existing proposal use compare=true to re-render the original and draft. exportPair=true writes matched A/B WAVs locally when both signals are measurable. Check warnings, overloadFrames, inputPeakDbtp, integratedLufs, crestDb and conflicts, then use the normal review workflow. See docs/feedback.md. CLI clients can run `node --import tsx server/cli.ts listen <revision> --compare --export`.

Call wirelude_render with the latest revision and optional preview=true to render and measure the current project or a proposal in a headless browser. Reads the built player from dist and writes a new stereo WAV inside artifacts. The agent renderer has no access to personal browser samples, live inputs, or native effects. Use the studio for those projects.

For shared scales, inspect `wirelude_modules` with `{"template":"harmony"}` or query a scale-aware kind. In an existing patch propose `{"op":"harmony","value":{"root":2,"mode":"Dorian"}}` to set D Dorian without replacing the graph. Root is 0=C through 11=B. Nodes with `localScale:true` opt out. Pass `value:null` to restore all local scales. This operation does not change arrangement notes or project key metadata. Keep the applicable ID from the review as usual.

## WIRELUDE 2.0

Call wirelude_music with revision and budget 0 for a read-only score map, measured audio, conflicts and role notes. Optional goals are balanced, warm, clear, punch and natural. For 1–8 bounded trial renders set budget and optionally budgetMs. Inspect the returned trials before staging nonempty edits with wirelude_propose. Never replace an existing draft without checking with its owner. Private samples can be measured if the creator has explicitly enabled local sample analysis in Production. Private audio export stays in the browser. See docs/2.0.md for tempo markers, performance controls, limits and the Node SDK.
