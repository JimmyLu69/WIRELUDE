# Changelog

## Unreleased

## [2.10.7] - 2027-01-02

[Open Reference Studio](https://wirelude.vercel.app/#reference) · [Verification and limits](docs/2.10.7.md) · [中文说明](docs/reference-studio.md)

This maintenance release fixes four issues in Reference Studio. Existing projects, style files and the 41 MCP tools keep their formats.

- Keep a replacement lead in charge of the melody when reopening or pinning a saved style. Discard stale duet assignments and their gain adjustments.
- Preserve both players in older duets when pinning instruments or changing the bass or drums. Carry their shares into new blends.
- Keep repetition scores stable when a passage moves across a timing boundary for a grace note or a rest.
- Keep octave-aligned tempos inside the 60–200 BPM style file range. A 104 and 200 BPM blend could previously reach 201 BPM and fail to save.

Local checks passed for 498 tests and 306 three-source blends. The recording check used 15 distinct recordings in five forms each. See the verification notes for coverage and limits.

## [2.10.6] - 2027-01-02

[Open Reference Studio](https://wirelude.vercel.app/#reference) · [Verification and limits](docs/2.10.6.md) · [中文说明](docs/reference-studio.md)

This maintenance release keeps the same project and style formats and the same 41 MCP tools.

- Fix tempo and meter changes caused by short digital silence at the start or end of a recording. *June* keeps 120 BPM after an 817 ms intro. *Silk* keeps 90 BPM in 4/4 after a 233 ms intro.
- Fix a crash when remixing a saved style whose selected lead is missing from its old instrument shares. Ignore zero shares when assigning phrases.
- Keep silent subdivisions from pulling a measured drum hit toward the grid. Prevent floating-point rounding at the timing limit from making a valid blend impossible to save.
- Recognize repeated short phrases across bar lines and through alternating grace notes without changing the played notes.
- Compact the input descriptions of `wirelude_propose`, `wirelude_apply` and `wirelude_branch`. Full graph and timeline validation still runs before editing. Reload the MCP connection after upgrading and check `connection.compatible` in `wirelude_read`.

## [2.10.5] - 2027-01-02

[Open Reference Studio](https://wirelude.vercel.app/#reference) · [Verification and limits](docs/2.10.5.md) · [中文说明](docs/reference-studio.md)

Maintenance fixes only. The project format, reference files and 41 MCP tools stay unchanged.

- Fix a missing pitch that could stop a draft when its first phrase entered late in a bar. All 105 arrangements in the focused regression now apply.
- Keep leading and trailing silence from moving analysis windows while retaining rests and preview positions. Correct a doubled compound beat and instrument changes after splitting stereo channels.
- Keep unmeasured beats out of weighted accents, swing and subdivisions. Small timing deviations around bar lines no longer hide short repeating phrases.
- Give Codex a distinct launch configuration per checkout release so a configuration reload can replace a stale MCP process. The doctor now flags a mismatched last client even if a new probe finds all 41 tools.
- After upgrading, reload the WIRELUDE MCP connection in the client and call `wirelude_read` there. Check that both versions are 2.10.5 and `compatible` is true. Restarting the studio alone leaves existing clients running.

## [2.10.4] - 2027-01-02

[Open Reference Studio](https://wirelude.vercel.app/#reference) · [Verification and limits](docs/2.10.4.md) · [中文说明](docs/reference-studio.md)

Maintenance fixes only. Existing sessions, style files and agent tools keep their formats.

- Use the sounding portion of an isolated chord to distinguish soft keys from strings over piano. *home* now selects felt keys and strings. *Resolve* selects strings and piano. Sparse takes of *Saffron* keep the piano lead.
- Stop interpreting trailing silence as a slower tempo. When a lone attack has no measurable beat, use the project's starting clock for the arrangement and keep the recording's tempo unknown. An explicit tempo or meter takes precedence.
- Correct half-speed and meter errors after mono conversion or a short trim. Retain reeds, bowed parts, plucked leads and keyboard backing when stereo width changes.
- Keep zero-weight rows from detaching inherited roles. Preserve instrumental handoffs at 100% and stabilize repetition scores for dense loops after an isolated intro.
- Across 34 fixed full recordings, both first-choice instruments and the generated clocks matched all 34. The stricter joint check including measured input tempo and meter remains 32/34. The two isolated chords supply no beat interval.

## [2.10.3] - 2027-01-02

[Open Reference Studio](https://wirelude.vercel.app/#reference) · [Verification and limits](docs/2.10.3.md) · [中文说明](docs/reference-studio.md)

Maintenance fixes only. Existing sessions and agent tools keep their formats.

- Recover the whistle-like lead in *Band* with the existing winds voice. Preserve the keyboard accompaniment across mono, trimmed and quieter inputs. Correct soft piano, violin and string ensemble misclassifications.
- Keep the chosen instruments when borrowing another performance's phrasing or mix. Correct zero-weight handoffs, reordered duplicate profiles and proportionally scaled tempo weights.
- Keep dense short motifs at the same repetition score when moved across bar lines. Preserve separated two- and three-note returns.
- Check the played parts and arrangement clock consistently. Joint matches rose from 18/20 to 19/20 on the fixed projects and from 2/6 to 5/6 on the additional renders. These recordings informed the fixes. Two single-onset examples still lack a measurable pulse.

## [2.10.2] - 2027-01-02

[Reference Studio](https://wirelude.vercel.app/#reference) · [Verification and limits](docs/2.10.2.md) · [中文说明](docs/reference-studio.md)

This is a maintenance release. Feature development is frozen.

- Correct half-time, double-time and compound meter errors when drums and sustained instruments disagree. Use attack, sustain and movement separately for lead and backing choices.
- Keep duplicate references from changing a weighted vote. Reduce tempo jumps at the bottom of a fader. Preserve the players in a saved blend through reopening, pinning and remixing.
- Stop one extra note from hiding repeated phrases, and give a short alternating figure less weight in the repetition score.
- Schedule original stereo sample packets against playback deadlines, reuse short dry phrases and keep disk cache reads from holding every download slot. Cold playback may still exceed ten seconds under load.
- Count actual notes in each arrangement and report missing labels separately. Joint matches rose from 3 to 18 on 20 fixed development projects. A separate six-render check matched 2 of 6. Neither figure measures listener preference.

## [2.10.1] - 2027-01-02

[Reference Studio](https://wirelude.vercel.app/#reference) · [Release guide](docs/2.10.1.md) · [中文使用说明](docs/reference-studio.md)

- Blend half-time and double-time sources as a group before applying the other tempo weights. Inspect the meter source and each file’s predicted lead. Manual pins and literal averaging remain available.
- Preserve common lead instruments, layered accompaniment and unclassified sources. Shape replies, breathing and attacks separately across eight sections.
- Detect recurring motifs across bar lines, short loops inside a bar, and phrases combining transposition, substitutions and ornaments.
- Let the agent try a section-specific gain change, remeasure the rendered passages, and report the comparison and decision for each trial.
- Start full-quality web previews with packet slices of the original stereo recordings. Schedule upcoming velocity layers by onset while the editor renders audio. Slow links and busy devices can still require buffering.
- Test the notes that actually reach the arrangement and report independent listening results separately from the regression set.


## [2.10.0] - 2027-01-02

**Reference Studio · Mixed ensembles and steadier timing** · [Try it](https://wirelude.vercel.app/#reference) · [Release guide](docs/2.10.0.md) · [中文指南](docs/reference-studio.md)

- Keep a straight four-beat pulse under triplet figures and reject isolated half-speed estimates. Both June and Crossplay now produce 32-second, 16-bar scores in 4/4 at 120 BPM across all three directions.
- Resolve melody, backing and response separately from electronic bass. A sole instrument contributor now agrees with a direct pin. Stabilize close half/double tempo blends and use one-bar handoffs when short arrangements need more players.
- Recover a single zero-weight source, show the chosen meter and estimated duration, and flag repeated five-to-twelve-note motifs across key changes, decorations and rests.
- Select files before the editor bundle arrives. Reuse original recording packets through attacks, sustains and releases. On a local 0.35 Mbps link, two test pulses reached full quality in 7.58 s. The dense three-recording mix took 36.14 s. Both scheduled the first 30 seconds without gaps.
- Eight development recordings passed 88 timing and arrangement checks and 56 joint instrument and timing checks. These figures describe the labelled fixtures. Listening remains necessary.

## [2.9.9] - 2027-01-01

**Reference Studio · Faster first sound and ensemble writing** · [Open the studio](https://wirelude.vercel.app/#reference) · [Measurements and limits](docs/2.9.9.md) · [中文指南](docs/reference-studio.md)

- Drop audio, play a source and set weights as the editor loads. Short notes can use the original instrument’s attack packets. Sustained notes reuse downloaded bytes.
- Resolve all nine roles consistently, keep explicit zeroes and show missing assignments without losing uploads. Compare normalized influence with actual scored parts.
- Distribute new lead phrases across compatible players. Keep the dominant meter, recognize narrow string recordings and check uncertain beats at several starting points.
- Preserve instrument families in quick auditions. Detect longer transposed repetitions despite small timing changes.
- Six recordings passed 42 joint lead, backing, tempo and meter checks. The empty-cache 10 Mbps signal test reached full sound in 0.59 s. At 0.35 Mbps it needed 20.49 s to buffer continuous playback. The 10 s slow-link target remains open.

参考创作支持边加载边选曲，按声部查看混合比例和乐器接奏。修复零权重白屏、弱参考改拍号、弦乐误识别、古筝裁头变速和重复动机漏判。原音质按需读取录音分片，慢网会增加缓冲以减少断音。

## [2.9.8] - 2027-01-01

**Reference Studio · Fast previews and weighted solos** · [Try it](https://wirelude.vercel.app/#reference) · [Results and limits](docs/2.9.8.md) · [中文指南](docs/reference-studio.md)

- Hear the first bar of a hosted preview without waiting for instrument downloads. Quick mode uses modeled sounds. Full quality, refinement, drafts and WAVs use the original instruments.
- Prioritize earlier attacks, retry a transient sample failure once and buffer more music before full-quality playback. Changing regions can reuse all three parallel WAV decodes.
- Hand off new melodies in two-bar phrases, show who plays each phrase and keep explicit instrument choices. Synth clips now perform their own variations and rests.
- Improve short-reference timing, orchestral and plucked accompaniment, swing accents and peak headroom. Compare lead and backing instruments on measured passages.
- Catch repeated cells despite timing drift. Report theme development separately from structural fit and source-melody checks. Add slow-link, recovery, replay and instrument benchmarks.
- Return completed Windows agent renders while Chrome disposes of its temporary profile.

## [2.9.7] - 2027-01-01

**Reference Studio · Start listening after two bars** · [Try it](https://wirelude.vercel.app/#reference) · [Results and limitations](docs/2.9.7.md) · [中文指南](docs/reference-studio.md)

- Keep a stable beat when switching to a short excerpt or trimming the opening. A recording with no measurable pulse can still contribute harmony and instrumentation. Half-time and double-time votes now share a tempo before confidence is calculated.
- Make the project, editor, tap tempo, loop tools and agent agree at up to 200 BPM. Compound 6/8 still has a separate dotted-quarter limit.
- Compare piano attacks with bowed sustains, recognize woodwind and string handoffs, and vary the accompaniment as the balance between references changes.
- Catch repeated short phrases and rhythms across bar lines. Show internal recurrence, theme development and source similarity separately. Recheck every replacement against the references.
- Begin preview with the first two bars while later parts render in the background. The web editor loads languages and secondary panels on demand. Smaller sample files preserve the original PCM. Full export and offline HTML remain available.
- Add labelled recording and cold-start benchmarks alongside six listening exercises. Audio stays on your device.

## [2.9.6] - 2027-01-01

**Reference Studio · Piano, strings and a steadier beat** · [Try it](https://wirelude.vercel.app/#reference) · [Listening notes and checks](docs/2.9.6.md) · [中文指南](docs/reference-studio.md)

- Fix a crash when a returning phrase points to the eight-part form and the recording has fewer detected passages. All three directions now work on the affected full recording at 8, 16 and 32 bars.
- Recover a soft bass pulse in long recordings when sharp attacks are missing. Sources without a clear tempo no longer dilute the beat confidence of the other recordings.
- Distinguish sustained strings from bright plucked sounds and pedalled piano from bowed chords. Mixed arrangements can pass the melody between piano and strings while keeping a separate rhythm section.
- Vary phrase endings and rests. Rank down repeated five-note patterns and check the melody across instrumental handoffs.
- Set one editable gain trim for the arrangement. In one three-recording comparison, the three new exports measured −19.3 to −18.9 LUFS. Results vary with the recordings and the chosen arrangement.

修复了完整参考曲起草报错、混合后鼓轨无声、弦乐误判为古筝和导出音量偏低等问题。钢琴和弦乐可以分段接奏，主题回归时会改变停顿和句尾。已保存的工程不会自动改写。

## [2.9.5] - 2027-01-01

**Reference Studio · Mix influences by part and write new melodies** · [Try it](https://wirelude.vercel.app/#reference) · [Measurements](docs/2.9.5.md) · [中文指南](docs/reference-studio.md)

- Set independent weights for groove, drums, bass, instruments, harmony, phrasing, structure, mood and mix. A pinned source takes priority. Equal weights now give the same result in either import order.
- Cross-check the beat across frequency bands and continuous passages. Keep strong synth cues in mono, offer alternate tempi and compare compatible lead instruments during listening. Eight-bar sketches now respond to articulation, bass placement and dynamics.
- Trace overlapping voices, rolled chords and phrases handed between instruments. Each take reports its own evidence coverage. Missing evidence leaves the independence score blank. The check can still miss a short or masked phrase.
- Inspect pre-bus levels by passage in Listen & refine and MCP. Compare style, musicality and melodic difference separately. Aggregate anonymous A/B ratings by style with the new local reporting script.
- Distinguish withdrawing a request from asking to remove a mute. When an unmute request has no specific automation target, ask the user to select it. Preserve protected bars and resolve bar numbers counted from the end.
- Trim empty instrument clips before checking the game-layer limit. Reuse earlier renders and offline workers within one export. A local 83-second nine-layer test took 12.68 seconds for the warm render, plus 0.74 seconds for the ZIP. The renderer peaked at 1,842 MiB in that run.
- On six calibration groups the unchanged evaluator averaged 85.68, up from 85.58. Two additional tracks averaged 80.67 under the revised evaluator. Human listening results are still pending.

This is the stable update from 2.9.3. GitHub stopped the 2.9.4 release during the mute-removal regression check. Its tag is preserved for traceability.

## [2.9.4] - 2027-01-01

Tag only. The release check stopped before publication. Use 2.9.5 for the complete update.

**Reference Studio · Mix influences by part and write new melodies** · [Try it](https://wirelude.vercel.app/#reference) · [Measurements](docs/2.9.4.md) · [中文指南](docs/reference-studio.md)

- Set independent weights for groove, drums, bass, instruments, harmony, phrasing, structure, mood and mix. A pinned source takes priority. Equal weights now give the same result in either import order.
- Cross-check the beat across frequency bands and continuous passages. Keep strong synth cues in mono, offer alternate tempi and compare compatible lead instruments during listening. Eight-bar sketches now respond to articulation, bass placement and dynamics.
- Trace overlapping voices, rolled chords and phrases handed between instruments. Each take reports its own evidence coverage. Missing evidence leaves the independence score blank. The check can still miss a short or masked phrase.
- Inspect pre-bus levels by passage in Listen & refine and MCP. Compare style, musicality and melodic difference separately. Aggregate anonymous A/B ratings by style with the new local reporting script.
- Handle cancelled instructions and bars counted from the end. Preserve protected sections and ask for clarification when a time limit cannot be resolved.
- Trim empty instrument clips before checking the game-layer limit. Reuse earlier renders and offline workers within one export. A local 83-second nine-layer test took 22.6 seconds for the warm render, plus 0.83 seconds for the ZIP.
- On six calibration groups the unchanged evaluator averaged 85.68, up from 85.58. Two additional tracks averaged 80.67 under the revised evaluator. Human listening results are still pending.

## [2.9.3] - 2027-01-01

**Reference Studio · New themes, steadier instrumentation and faster layer exports** · [Try it](https://wirelude.vercel.app/#reference) · [Results and limitations](docs/2.9.3.md) · [中文指南](docs/reference-studio.md)

- Pin the instruments from one reference while borrowing articulation from another. Check ambiguous tempos against multiple passages. Write new motifs with variations, chord voicings and section-specific drum and bass timing.
- Listen & refine compares up to three passages and reports drums, bass, lead, harmony and dynamics separately. Portable styles remember local backing repairs on long selections.
- Follow individual voices in chords, staggered entries and handoffs across tracks. Show comparison coverage and withhold the independence score when evidence is insufficient. Short or obscured matches can still be missed.
- Respect negation, protected bars and scoped drum auditions in Chinese instructions. Stop for clarification when a time limit cannot be located.
- Count active layers after trimming. Reuse processed tracks within one export while recomputing dependent buses and the master. Layer previews follow the chosen intro, loop end and tail. MCP exports report 100% after the writer and renderer close.
- In a local 83-second, nine-layer test, processed rendering fell from 104.1 to 38.4 seconds before ZIP creation. The frozen six-group mean rose from 85.44 to 85.58. These are machine measurements. The listening panel now scores stylistic fit and melodic difference independently.

## [2.9.2] - 2027-01-01

**Reference Studio · Phrasing and instrument character** · [Try it](https://wirelude.vercel.app/#reference) · [Measurements and limitations](docs/2.9.2.md) · [中文指南](docs/reference-studio.md)

- Restore guzheng and brass character. Estimate the instrument family from tone, attacks and sustain. Shape rolls, slides, harmonics, tonguing, breath and dynamics. Keep sparse instrumental passages free of an unwanted rhythm section.
- Develop a new theme across returning sections. Space the accompaniment around the lead and shape answering lines around its motion. Compare up to three shortlisted takes with the same rendered passages in Listen & refine.
- Check for phrases after tempo changes or timing edits, including 6/8, embedded five-note statements, moving bass and inner voices. Distinguish insufficient evidence from a completed comparison.
- Measure the entrances, note density and occupied time of individual parts. Compare section roles, returns and dynamics. Run the optional frozen analyzer and separate holdout checks.
- Recheck ambiguous long-recording tempos against continuous passages. Use synthesizers for layered electronic references with strong bass pulses and sustained modulation.
- The Director now rejects ambiguous time boundaries, protects named string parts and distinguishes a room setting from a reverb insert. Melody rewrites consider chords and sustained notes in other parts, including offbeat entries.
- In local eight-bar renders, the 2.9.1 analyzer measured guzheng at 83.99, up from 78.58, and brass at 86.55, up from 75.45. These are estimates on two recordings. Short phrases can still escape detection.

Store the project to keep exact notes and refinements across updates. Portable style files contain no source audio or melody indexes.

## [2.9.1] - 2027-01-01

**Reference Studio · A new theme for each take** · [Try it](https://wirelude.vercel.app/#reference) · [Results and limitations](docs/2.9.1.md) · [中文指南](docs/reference-studio.md)

- Follow a recording’s chord movement, inversions, swing, dynamics and instrumental gestures. Build a new theme from an independent seed and develop it through responses and returns.
- Fix failed 16- and 32-bar blends. Screen the lead, answering voice and moving inner parts in a worker. Recheck repaired bars and their seams. Keep other eligible takes if a direction runs out of candidates.
- Recognize genuine attacks in a sustained chord, compare half-time and double-time interpretations, and detect more transposed, shortened and edited phrases.
- Preserve bass anchors during chord coloring. Fix A-flat cadences, abrupt seventh density, pinned drum and bass timing, and manual meter checks.
- Audition identical beat-length passages and require improvement on comparable evidence. See raw style match, evidence coverage, confidence, melodic independence and musicality separately.
- Run `npm run bench:reference:acceptance` after building to check full-song style, generation stability and independent pitch controls. Audio comparisons cover sampled passages only. Save the project to preserve edits across versions.

**中文** · 参考创作升级了复杂和声、主题变奏和乐器演奏。修复多曲长编排生成失败、变速和删音漏检、和声修正与贝斯冲突及测听评分偏差。参考录音和比对索引保留在本机。

## [2.9.0] - 2027-01-01

**Reference Studio · Write new melodies from the way a band plays** · [Try it](https://wirelude.vercel.app/#reference) · [Release guide](docs/2.9.0.md) · [中文操作指南](docs/reference-studio.md)

- Combine groove, bass placement, chord movement, phrasing, texture and dynamics from up to six local recordings. The arranger follows section changes, instrumental gestures, compound subdivisions and drum–bass timing.
- Check both lead and response parts for transposition, repeated short hooks and similar phrases with small timing or pitch edits. Rewrite isolated bars and check the entire take again before accepting it.
- Fix missing answers and cadences in 6/8, flattened crescendos, tempo-dependent short-note comparisons, misleading missing-data scores and corrections that ignored the quieter excerpt.
- Rank candidates on the score, then use Listen & refine to audition another eligible take in the same passages. Inspect style match, melody independence, musicality, evidence coverage and confidence separately.
- Reopen all three original takes with their seeds and optional rewritten-bar flags. Only a browser with the source audio can run the local melody check. A clear result covers analyzed passages only.
- Expand the regression matrix and offline blind comparison to check melodic differences, musicality and false matches. Use version 2.9.0 to reopen new recipes.

**中文** · 参考创作支持多声部旋律比对、相似小节局部改写和备选版本实测。修复 6/8 漏音、渐强被抹平、弱段未参与纠偏等问题。独立展示风格、旋律、音乐性及证据覆盖情况。

## [2.8.2] - 2027-01-01

**New melodies from reference audio** · [Release guide](docs/2.8.2.md) · [中文操作指南](docs/reference-studio.md) · [Try it](https://wirelude.vercel.app/#reference)

- Borrow phrasing separately from the kit, bass, voicing and mix. Eight regional summaries describe register, jumps, short notes, direction changes, sustained layers and offbeat bass.
- Generate a fresh lead and accompaniment for each take. The browser compares lead intervals and longer contours against analyzed passages, retries matches independently and reports when the evidence is insufficient. The check can miss similarities in dense mixes and outside the sampled windows.
- Keep backing patterns going through rests in the melody. Moving harmonies retain seventh colors. Swung comping, broken beats, plucked pickups and instrument choices now respond to the sound of the recording.
- Fixed half-time or missing pulse estimates when bass and bright attacks alternate. Fixed an out-of-band spectral estimate that could prevent a style from saving.
- Reopen each take with its own seed in the browser or via MCP. Style files omit recordings, original note sequences and comparison indexes. Use 2.8.2 to open newly saved files.

参考创作支持单独选择乐句来源，按段落估算音域、疏密和伴奏层次。新主旋律遇到相似乐句会在本地重试。比对仅覆盖可识别的分析片段，建议试听确认。

## [2.8.1] - 2027-01-01

**Reference Studio** · [Release guide](docs/2.8.1.md) · [中文操作指南](docs/reference-studio.md) · [Try it](https://wirelude.vercel.app/#reference)

- Web previews request the exact instrument takes they play. Downloads share a bounded queue, support cancellation and reuse hashed audio across reloads. A controlled 16-bar example used 2.03 MB of instrument data, down from 13.40 MB.
- Fixed tempo doubling, slow triple meter on long tracks, 4/4 triplets mistaken for 6/8, mix pins changing the ensemble and unused references influencing fully pinned legacy styles.
- Preserve subdivision accents, timing offsets, bass placement, chord qualities and sustained harmonies. Unequal sections guide layer changes and returns. The 6/8 control shows the effective dotted-quarter tempo.
- Listen & refine inspects every bar and measures up to two excerpts within a six-second audio budget per pass. Compare arrangement and mix scores, review edits to parts or production, and switch back to the original.
- Added 120 synthetic cases across 12 style families, 132 mix swaps and browser checks for waveform parity, reloads and cancellation. These are engineering checks. Listening preferences still need human review.

## [2.8.0] - 2026-12-31

**Reference Studio** · [Release guide](docs/2.8.0.md) · [中文操作指南](docs/reference-studio.md)

- Fixed rounding errors that prevented style downloads, missing center and surround channels, swing and fast tempo misreads, misleading confidence on half-time blends, and missing sub-bass.
- Added meter and tempo estimates, richer voicings, section activity, returns, rests, instrument and effect matching, and editable arrangements with up to eight lanes.
- Split reference choices for drums, bass, harmony, structure and mix. Cached regional analysis in a local worker. Existing style files use the original generator.
- Added short render comparisons and optional mix corrections in the browser and through `wirelude_music`. Users can switch back to the original take.
- Added six labeled audio exercises and an offline A/B listening sheet. Synthetic checks do not predict preference on real recordings.

参考创作新增分声部混合、三种拍号、分段编曲、乐器与效果匹配、试听修正及六类风格评测。风格文件可直接交给 Agent 使用，不含参考录音。

## [2.7.1] - 2026-12-31

**Reference studio update** · [Open the studio](https://wirelude.vercel.app/#reference) · [Usage and limitations / 用法与限制](docs/2.7.1.md)

- Analyze a whole track or its opening, middle or ending. Listen to a short local excerpt of that selection, compare the combined style and see the relative influence of each input.
- Save a small style file and drop it into an empty list to recreate all three arrangements. It includes aggregate descriptors, tempo, length and the generator seed. Original audio and filenames stay out of the file.
- View all 16 or 32 bars and audition any eight-bar section. Drafts and WAV downloads retain the full arrangement.
- Fix skipped audio in long quiet recordings, false pulse intervals across analysis windows, stale source assignments and manual tempos getting reset when weights change. Preserve the previous result if a selected section is silent.
- Reference WAV export now uses the workstation master level. Cancel pending preview playback when switching tabs.

可按段分析并试听原音，保存风格后能恢复三版配乐。修复长曲漏检、手动速度重置、长编曲预览不完整和 WAV 导出音量不跟随主音量等问题。[中文操作指南](docs/reference-studio.md)

## [2.7.0] - 2026-12-31

**Create from references** · [Try it in your browser](https://wirelude.vercel.app/#reference) · [Guide and verification / 用法与验证](docs/2.7.0.md)

- Analyze one to six audio files locally. Blend references by weight or choose separate sources for groove, instruments and mood. Audition three original 8, 16 or 32-bar arrangements, export a WAV or review an editable four-track draft.
- Rewrite a melody in a bar range, keep every other part unchanged, switch instruments and make relative room adjustments. Ambiguous requests show the inferred range and level before you choose a version.
- Open long projects on a fitted timeline. Read clip positions in bars and beats, inspect returning ensembles and reduce transient chord labels over sustained harmony.
- Include groups and master processing in game layers with the Studio checkbox, CLI `--game --processed` or MCP `game.processed`. At unity, layers reconstruct the finished loop with a shared safety gain. With nonlinear effects, rebalancing depends on layer order.
- Improve Chinese brief guidance and suggest corrections for misspelled operations.

新增[参考创作](docs/reference-studio.md)。用一首或多首音频选取律动、配器和情绪，生成三版可试听、可修改的原创配乐。改进口语指令、长曲定位、和弦与段落分析，游戏分层新增编组和母带处理选项。参考音频留在浏览器中。

## [2.6.9] - 2026-12-31

**Playback and rendering fixes** · [Web studio](https://wirelude.vercel.app/) · [Verification and limitations / 修复与复测](docs/2.6.9.md)

- Keep loop recording, slow layers, tape, string voices, plug-in requests and latency capture on the delivered sample clock. Reduce graph changes at 128-track window boundaries. Keep raw clock and device counters visible.
- Keep the piano's sympathetic strings causal. A later key no longer changes an earlier phrase, and the resonators decay through silence before the next note.
- Reduce feedback rounding in narrow low-frequency EQ bands. Restore filter, dynamics, sidechain and delay history on seek.
- Keep grain scatter, frozen buffers and air noise in sync across render windows. Align instrument windows to audio blocks.
- Fix bar comparisons that missed the final window after a tempo change on wide timelines.
- Respect group and lane mutes when choosing a melody to protect. Independently check insert gain, threshold, ratio, feedback, delay and decay against the requested slot.

仅修复缺陷。此次更新涵盖 Agent 验收、钢琴踏板、跳播、窄带均衡、长曲分段和实时播放。工程格式与 MCP 调用方式保持不变。

## [2.6.8] - 2026-12-31

**More reliable playback in large sessions.** [Try WIRELUDE](https://wirelude.vercel.app/) · [Fixes and verification](docs/2.6.8.md)

- Advance rack automation, scheduled changes and effect time by the samples delivered when the browser repeats a frame stamp. Keep raw clock and device underrun counters visible.
- Spread streaming work and retire silent nodes in batches. Auto requests 80 ms of output buffering when opening an audio context for 96 or more tracks. Live and Studio keep their previous settings.

- Ignore silent Lead patterns, closed automation and empty overrides when protecting a melody. A held note can keep the lead across a bar line.
- Fix the Unity initialization loop for exports with an intro. Preserve a fade already in progress when ending a game export early.
- Keep the conductor clock and the original envelope when splitting a stretched or tempo-mapped instrument clip. Interpolate expressive curves at wind breath boundaries.
- Parse insert fields with colons and fractional seconds. Reject incomplete settings and check requested Q, frequency and timing independently.
- Carry compressor envelopes through a seek and into downstream delays. Leave enough capture time for wide master and sum comparisons.
- Avoid rescheduling every channel's output gain on unrelated mixer edits. Keep mute and solo transitions in time.
- Bound unnecessary seek work for long unmodulated guitar, archtop and piano notes while preserving release timing. Complex modulation can still require full history.

中文更新 · 修复重复帧号导致的自动化错位，分散大工程的音源创建和回收。两轮 128 轨短测均无欠载，浏览器仍报告时钟重同步。修复主旋律保护、主题交接、带引子的 Unity 脚本、循环淡出、变速切割、管乐换气、效果器参数、压缩器跳播和多轨对照。减少长音跳播时的重复计算。

## [2.6.7] - 2026-12-31

**Keep the melody intact and get to the next audition faster.** [Try WIRELUDE](https://wirelude.vercel.app/) · [Ten fixes and verification](https://github.com/JimmyLu69/WIRELUDE/blob/v2.6.7/docs/2.6.7.md) · [Agent guide](https://github.com/JimmyLu69/WIRELUDE/blob/v2.6.7/docs/agents.md)

- Follow a theme when another instrument takes over. Muted and empty lanes no longer steal the lead. A request to keep the last two beats preserves their notes and expression. A request for silence clears the specified part.
- Read compact EQ values, time units and compression ratios. Verify relative stereo width and restore a wet setting without losing other overrides. Audition matched excerpts and inspect the reduction curve.
- Schedule breaths against conductor time, including long held notes. Refine repeated piano notes, pedal resonance, bow pressure, pizzicato dynamics and drum hits with the touch control. Flag unusual guitar articulations.
- Restore feedback across long seeks. Inspect FX latency, pre-roll and streaming headroom. Batch more instruments, skip unrelated voices on stem export and reuse read-only CLI analysis in the local service.
- Pick the last bar of a game loop. Review layer gains and export a clean first traversal plus a repeat with tails. Larger ZIP exports spool completed layers. Unity, Godot and Unreal assets include the corresponding loop boundaries.
- Report intent, phrase warnings, note retention and listening votes separately. This release closes the current feature cycle. Subsequent maintenance releases focus on bug fixes and regression tests.

中文更新 · 修复 10 个涉及旋律保护、指令范围、效果参数、换气、跳播和游戏循环的问题。改进主题交接识别、乐器演奏细节和长曲渲染。可在导出前核对每一轨的状态增益，指定循环终点，分别交付首遍和带余音的循环。此版后进入修复期。

## [2.6.6] - 2026-12-31

**From a phrase to a playable game loop.** [Try the web studio](https://wirelude.vercel.app/) · [Guide and twelve regression cases](docs/2.6.6.md) · [Connect an agent](docs/agents.md)

- Ask a cello to answer a piano and leave space at the end. Inspect motif returns, phrase energy and measured mix changes. Use `auto` for reviewable suggestions, with no automatic commit.
- Check written ranges independently of generated actions. Preserve parallel drum scopes, reject missing instruments and negated effects, and compare added notes with retained notes using precision, recall and F1.
- Identify an upper melody in layered plucked parts or assign the role in the timeline. Recognize new layers, changes in melodic register and shared closing accents. Reduce spurious chord changes in busy broken chords.
- Set exact low-pass destinations, sweep a cutoff, or change supported numbered insert parameters. Audition the wet-minus-dry signal and compare playback against exports through the premaster sum and master.
- Continue playing across adjacent note clips, inspect sample coverage and breath limits, and restore delay and reverb history on seek. Batch recorded guitar, bass and drum voices in long offline renders.
- Use fractional BPM, CLI and MCP progress, integrated loudness, true peak and isolated output folders. Export game stems with a one-time intro, wrapped tails, exact frame markers, Unity and Godot scripts, and Unreal Data Table CSV.

中文更新 · 修复 12 项范围、混音、演奏与跳播问题。可让大提琴回应钢琴，查看动机及新增音符的影响，分级验证效果器。游戏分层支持一次性引子和循环尾音，CLI 与 MCP 可以直接导出。分层位于轨道推子之后、编组与母带之前。Unreal 提供数据表及接线说明。

## 2.6.5 · Unpublished candidate

The original tag remains fixed. The release workflow stopped at the obsolete export-directory expectation. Use 2.6.6 for the verified build and additional melody analysis.

## [2.6.4] - 2026-12-31

**Edit a passage and check what actually changed.** [Open the web studio](https://wirelude.vercel.app/) · [Twelve regression cases](docs/2.6.4.md) · [Updates and deployment](docs/web-updates.md)

- Respect written bar numbers and carry a leading range across coordinated instructions. Ask for a target when the named instrument is missing. Reject ambiguous removal requests and measure narrowing against the side signal.
- Route drum parts once, preserve hit order and bound per-window rendering. Restore delay, reverb, saturation and filter history on seek. Low-pass moves now retain an explicit cutoff in Hz or kHz.
- Follow audible sections of a held chord through mute automation. Check wind phrasing across cuts. Keep recorded cello tremolo sounding in its upper register and preserve velocity layers when changing ensemble size.
- Score exact notes, rhythm and intervals beyond onset 128. Report how much was checked and withhold incomplete percentages. Add independent note, audio and render-allocation regressions.
- Check for updates from the project menu in 19 languages. The web app prepares new builds in the background. Local installations can opt in to verified stable releases on the next start. Standalone HTML keeps manual downloads.

**中文** · 修复 12 组问题。多条指令共用小节范围，单独静音军鼓保留原始击打顺序，跳播能接上段落尾音。新增整段旋律核对与实测频响回归。点击工程名选择「检查更新」。本地自动安装默认关闭，安装后用 `npm start` 或桌面启动器重启，并重连 MCP。在线体验版和独立 HTML 在浏览器中工作，使用 Codex 或 Claude Code 请启动本地工作站。

## [2.6.3] - 2026-12-31

**Give one instrument a direction, then hear the result in context.** [Guide and verification](docs/2.6.3.md) · [Connect an agent](docs/agents.md)

- Fix eleven reported issues spanning clause binding, time exclusions, missing instruments, unsupported controls, independent kit edits, held notes, seek state, velocity boundaries, repeated gestures, crosstalk and sample coverage.
- Let an instrument answer a protected theme. Inspect harmonic resolutions and compare individual phrases at matched loudness. See per-action signal measurements before committing.
- Play 317 additional CC0 stereo string and flute takes from VSCO 2 Community Edition. Inspect actual layers, roots, round robins and pitch corrections.
- Automate pan, silence, gain, reverb, delay, saturation, filter, width or a numbered insert in a passage. Solo a processed kit part, compare eight frequency bands and adjust microphone distance and angle for room responses.
- Compare streamed source audio and export by bar. Fix a one-sample seam spike and repeated synthesis on wide projects. Reuse unaffected windows, inspect prefetch margin, and see why a strip cannot be cached.
- Add 36 independent direction checks, an offline audio regression suite and distinct-source 32/64/128-track probes. Human votes stay separate from automated scores.

**中文** · 修复 11 组问题，加入乐句应答、分轨实测、317 条实录、单插槽小节自动化与长工程逐轨对照。便携版可离线使用，连接 Claude Code 或 Codex 请运行源码版。旧版用户重启本地工作站、重连 MCP 后执行 `npm run doctor`。

## [2.6.2] - 2026-12-31

**Hear what changed, down to the bar.** [Walkthrough and verification](docs/2.6.2.md) · [Agent guide](docs/agents.md)

- Fix seven regressions affecting protected passages, bilingual bar ranges, sidechain isolation, unsupported snare effects, string slides, sampled dizi bends and interrupted streams.
- Preview the edit plan with `wirelude_plan`. Compare phrase contours, harmony and density, then listen at the point of greatest change. Review instruction checks, mix quality and local preferences separately.
- Play continuous expression on recorded instruments. Switch between dizi vibrato and flutter tongue with velocity. Combine your own velocity layers, round robins and recorded transitions.
- Give drums and lead room with keyed multiband processing. Try tube, tape and transformer color, four optional measured rooms and loudness-matched insert comparisons. Check playback against export on short timelines.
- Recover after a missing sample, inspect window timing and keep selected tracks live. Share identical audio windows and isolate the processing state of each strip.
- Rate a local reference against a lane or full mix in a randomized listening test. Run the expanded English and Chinese benchmarks and short wide-session tests independently.

在「制作 → 版本」试试“保留主旋律，第 5 到第 8 小节把贝斯降低 3 dB”。检查范围后，等响试听变化最大的片段。新版也加入实录乐器表情、逐插槽对比、流式故障恢复和参考音频盲听。自动评测与真人投票分别统计。

## [2.6.1] - 2026-12-31

**Protect a passage, hear the alternatives, and take the score into a game.** [Walkthrough and limits](docs/2.6.1.md) · [MCP examples](docs/agents.md)

- Fix eight regressions in protected bars, starting-bar gain, parent solo and mute in game exports, routing recall, spectral matching, stem analysis, sustain tails and fast scene changes.
- Compare arrangements with per-source masking, matched loudness, range and fingering checks, and evidence from repeated mix repairs. Save character themes and opt into local choice history.
- Play 43 isolated recordings across dizi, guqin, pipa and guzheng. Edit articulation under the piano roll. Try measured OpenAIR rooms, tape crosstalk, cabinet mic controls, rack compensation and local codec checks. [Audio licenses](public/isolated/CREDITS.txt)
- Find scene cuts and loop boundaries, vary battle intensity, monitor linked playback, and export scenes, layers and both engine examples together.
- Resolve conflicts by event or automation step. Compare any two snapshots and filter branches by author. Add SIMD processing with a scalar fallback, a worklet load history and safer wide-session startup.
- The portable editor runs offline. Room downloads, external review and a running game link are optional. AAC depends on browser support. The Unity and Godot examples require a project in the target engine.

## [2.6.0] - 2026-12-31

**From a hummed phrase to an interactive game score.** Run the portable editor in Chrome or Edge, or connect Claude Code and Codex to a local project. [Walkthrough, limits and verification](docs/2.6.md) · [MCP examples](docs/agents.md)

- Fix four cases. Separate drum density from bass gain, honor every named bar in a disjoint selection, retain game settings across tabs and choose Victory after Combat when requested.
- Ask Music Director for up to three measured arrangements. Inspect competing instruments, frequency, stereo balance and changes in energy. Audition a repair only after a second render. External audio review requires an explicit send.
- Transcribe a single hummed line, correct the pitches, download MIDI or audition three accompaniments. Keep local project memories and merge selected notes, effects or automation points across branches.
- Prepare two to four bars of live variation, capture recent changes and split four roles across two coding agents. Inspect per-lane worklet cost and test a reversible freeze against a reference signal.
- Add six processors, insert comparisons, an Opus round trip, performance controls, a browser-local recording shelf and an optional [CC0 erhu pack](https://github.com/sfzinstruments/aliexpress-erhu). Third-party downloads remain optional.
- Arrange five game scenes with bar ranges, pace, filters, a transition hit, Boss HP and video markers. Export 24-bit WAV, a manifest and Unity and Godot examples. Includes the [2.5 live and review features](docs/2.5.md) since the previous public release.

**中文更新**

修复鼓和贝斯指令互相影响、跳选小节漏改、切换页面丢失游戏设置、战斗后误判胜利状态四个问题。新增多指令编曲、听评与复测、四声部合奏、逐轨性能诊断、哼唱转 MIDI、项目记忆、分支选择合并和互动游戏场景。新增六种效果器、编码后峰值检查、自有音色库和可选二胡实录。单文件版可本机使用，连接 Agent 需启动本地服务。

## [2.5.0] - 2026-12-31

**Play along with your arrangement.** In Production → Live, vary drums and bass, follow a MIDI pitch or switch between five game states. Export synchronized 24-bit loops, a manifest and Unity and Godot example scripts. [Guide and scope](docs/2.5.md)

- Fix protected parts, inclusive bar ranges, drum selection, density direction, dB adjustments and independent note merges in a shared clip. Inspect the parsed request and the measured note count change for each take.
- Check the MCP tool list and local service version with `npm run doctor`. The two-agent option assigns Codex to drums and Claude Code to bass. Submitted changes stay in review until accepted.
- Compare synchronized A/B/C loops at matched loudness and assemble selected parts into a draft. Check an individual insert with the A/B · LUFS button.
- Add performance detail controls, eight processors, worklet timing, adaptive prefetch, temporary rendering of eligible strips under sustained load and bounded parallel stem export.

**中文更新**

修复声部保护、小节范围、鼓件定位、疏密方向、分贝调整和同片段合并六类问题。新增 MCP 自检、合奏、五种游戏状态、分轨导出示例、等响对比、演奏细节和八种效果器。实时播放可查看效果链耗时，负载持续偏高时可临时预渲染符合条件的轨道。

## [2.4.0] - 2026-12-30

**Keep the melody. Give the last four bars of drums three endings.** In Production, open Versions and enter that request. Listen to each take, merge one into review and keep a single drum hit. [Walkthrough, MCP examples and test results](docs/2.4.md)

- **Agent editing** · Target a section and its occurrence, inclusive bar numbers and specific parts. Protect the lead, compare level-matched excerpts and filter measured candidates that produce no meaningful audio difference. The local English and Chinese shortcut saves up to three unmeasured branches.
- **Instruments** · Start a 16-bar Acoustic band from four bundled CC0 instruments. Imported banks support velocity crossfades, round robin, recorded transitions for matching intervals and release samples.
- **Mix and playback** · Try six synthesized stereo rooms, dynamic resonance control and reference Match EQ. Long arrangements reuse source renders across windows and prefetch the next window.
- **Six fixes** · Current mix follows the patch meter. Notes land in moved clips. MIDI imported after Split respects the source offset. Sustained notes crossing a cut count once. Late MIDI note-offs hold to the import boundary. Playability follows stretch and tempo changes.

**中文更新**

在「制作 → 版本」输入“保留主旋律，给最后四小节的鼓做三个版本”。试听后点「合并改动」，可以只保留喜欢的一颗鼓点，一次撤销。段落识别有置信度，支持按第几次副歌、声部和小节范围指定修改。复测会排除只有电平变化或输出没有明显变化的方案。

新增实录乐队模板、力度层交叉淡化、轮替采样、实录连奏与松键采样支持。实录过渡需要音源提供相应音程。新增六种合成立体声卷积空间、动态共振抑制与参考匹配均衡。长时间线会复用未变声部并预取下一段。

修复非 4/4 混音循环出现空白、移动片段后音符落点偏移、切割右段导入 MIDI 无声、跨切点长音重复计数、越界关音导致长音变短，以及变速和拉伸后演奏时长判断不准。详见[操作与逐项验证](docs/2.4.md)。

Download `Wirelude.html` to run the editor offline. Use the source package and Node.js 24 for MCP. Open projects using the new effect or sampler settings in 2.4.0 or later.

## [2.3.1] - 2026-12-30

**Split a passage and keep composing.** All six composition tools can work on eligible forward instrument clips after Split, including stretched and offset clips. **Use current mix** and **Start from tracks** now support clip-local variations without rewriting the original arrangement.

- Scope a proposal to one repeat. Review the draft, compare playback and use **Follow source** to restore the clip's link to the arrangement. [Try the second repeat](docs/2.3.md#edit-one-repeat-in-231)
- Scoring, timeline previews, offline renders and streaming playback read local note changes. Reharmonization still requires pitch permission. Track locks and frozen clips remain protected.
- Light and dark appearances now pair rose Pad clips with cobalt audio connections, instruments, scopes and status indicators. Event ports stay purple and control ports stay orange.
- [Regression tests](https://github.com/JimmyLu69/WIRELUDE/blob/v2.3.1/tests/clip-development.test.ts) cover all six tools, fractional cuts, locks and repeated sections. [Audio checks](https://github.com/JimmyLu69/WIRELUDE/blob/v2.3.1/tests/audio23.mjs) compare the untouched and edited sections with a streamed window.

**中文更新**　修复时间线切割后六种创作工具可能全部没有候选的问题。「使用当前混音」和「使用四条独立轨」创建的时间线均可单独改写一遍循环。浅色和深色界面统一采用雾玫瑰铺底轨与钴蓝色音频接线。

Open projects with clip-local pattern edits in WIRELUDE 2.3.1 or newer. Earlier project files still load.

## [2.3.0] - 2026-12-30

**Open Production → Coach → Edit scope** to develop a motif, try a new backing, change the instrumentation, build a transition, vary the groove or humanize a passage. Keep pitch changes opt-in. [Guide and limitations](docs/2.3.md) · [MCP and SDK](docs/agents.md)

- Track held notes across bar lines, detect chord changes between beats and find transposed phrase returns. Compare score evidence with audible sections, spectral pitch groups and estimated onsets. Measure reference distance locally and optionally learn from blind comparisons.
- Inspect playability, unsupported drums and extreme transpositions. Explore phrase-level fingering, bow pressure, breath spacing, damper resonance, gradual hi-hat opening and mic timing. Modeled transitions use the existing recordings.
- Align dry, group, send and detector paths. Automate the DJ sweep and grain pitch, sync grains across tempo changes, freeze a buffer and combine different resonators and exciters. Diagnose abrupt sample jumps.
- Keep performance decisions stable when streaming a long clip. Print the offline prefix and its inputs locally while unrelated strips stay adjustable.
- Run [signal regressions](docs/audio-2.3.json), [18 generated form exercises](docs/form-2.3.json) and [100 task checks](docs/quality-2.3.json). Human preference, device playback and an extended soak remain unmeasured.

## [2.2.0] - 2026-12-30

**Open Production → Coach → Edit scope → Develop a phrase.** Compare three alternatives for an editable passage or use Codex and Claude Code through the same local MCP session. See the [guide and limitations](docs/2.2.md).

- Read beat-level chord changes, inversions, phrase boundaries, section confidence, acoustic hints and matched per-bar changes. Enable pitch edits separately. Safe independent candidates can be combined and measured again.
- Inspect instrument mappings with `wirelude_instruments`. Explore damper curves, fret choices, bow alternation, wind attacks, legato transitions, polyphony limits and a new modal keyboard.
- Route local impulse responses and separate detector sources through live inserts. Add granular delay, a DJ filter, modal resonance, three-band compression or 4× studio drive. De-essing now runs live.
- Stream eligible long timelines in overlapping windows. Check `wirelude_performance`, choose the buffer profile and opt into local round-trip measurement with a loopback cable.
- Learn local role priorities from opt-in ratings. Panel statistics support anonymous listener and work codes. [100 render tasks](docs/quality-2.2.json) and [18 generated form exercises](docs/form-2.2.json) report machine results separately from human preference.

The quick streaming test samples a three-minute timeline for seven seconds. Physical loopback, extended soak and human preference were not measured for this release. Optional recording libraries still require separate downloads. Existing projects and sessions stay local.

## [2.1.0] - 2026-12-30

Open **Production → Coach** to inspect a phrase, limit the edit to one lane and rate a matched A/B. See the [guide and test protocol](docs/2.1.md) or the [100-task report](docs/quality-2.1.json).

### Music and collaboration

- Compare chord functions, cadence and key alternatives, recurring motifs, kick and bass alignment, arrangement, stereo balance and expressive cues. Score coverage and uncertainty are explicit.
- Nine extra MCP tools bring focused analysis, critique, improvement and draft comparison to Codex, Claude Code and other clients. Eight local roles share a render budget. Pitch changes need explicit opt-in. A level trim alone cannot win.
- Randomize auditions, score five dimensions and review a take before committing. Save, edit, export or erase ballots locally. Optional sharing sends a preferred role per goal to the local session.

### Instruments and audio

- Nine optional packs cover grand piano, upright bass, multi-mic drums, plucked and bowed strings, winds and saxophone. The library lists sources and licenses. Downloads need consent and use a local browser cache.
- The rack now has 43 processors. Drag EQ points, compare two references, run frequency-selective dynamic EQ, use modeled compression and drive, remove mains hum, repair a time-frequency region or master through three bands.
- Live playback reuses dry stems for automation, sends, sidechains, groups and supported effects. A WebAssembly insert runs inside an AudioWorklet. Heavy effects and large projects can use the rendered path.

### Verification

- Automated checks cover 142 symbolic probes and 100 tasks with five goals. The recorded run selected 76 candidates in 90 eligible cases. Ten locked or silent cases made no proposals. Human preference is unmeasured.
- Run `npm run bench:quality` to repeat the suite or `npm run bench:soak -- 3600` to inspect real-time performance on your device. The [release guide](docs/2.1.md) explains the hardware and sample-library limits.

## [2.0.0] - 2026-12-30

Open [Production](docs/2.0.md) and choose Coach for score and audio estimates, candidate renders and level-matched listening. Codex, Claude Code and other MCP clients can call `wirelude_music` or use the Node SDK. Review stays in your hands.

### Sound and performance

- 459 additional CC0 recording zones for guitar, bass, drums and piano. The timeline offers 25 voices, including seven new modeled voices. [Instrument sources and controls](docs/2.0.md)
- 34 insert and master processors, from linear-phase and dynamic EQ to four compressor responses, multiband drive, five space algorithms, IR loading, voice cleanup and true-peak gain management.
- A live Web Audio mixer reuses independent stems and reprints changed lanes. Long processor passes run in a worker. Projects with shared effects or automation use the combined render path.
- Tempo and meter changes, note selection and MIDI expression import, transient slicing, crossfades, VCA, automation capture, stereo 24-bit FLAC and WAV, 32-bit float WAV and timeline stems up to 96 kHz.

### Reliability and compatibility

- Preserve fades and time-stretch phase across splits. Merge disjoint clips on one lane. Inspect sources beyond the eighth and keep locked sources intact during mix trials.
- The timeline and analysis limits increase to 20 minutes, subject to memory. Browser-only samples have an opt-in local analysis bridge. Audio files stay in the studio.
- Load validated local checkpoints after interrupted writes, exchange credited rack presets, process a take with a local WASM effect or open the Windows desktop launcher.
- Existing version-1 project files remain readable. Save backups before editing. New processors, automation fields and conductor events require this release. Coach roles are local heuristics. No cloud account is required to use them.

## [1.0.0] - 2026-12-30

Open [Production](docs/production.md) from the project menu. Existing projects keep the original four-part editor and patch engine. The optional timeline and processor racks are stored in an additive project field.

### Added

- Arrange up to five minutes with instrument, sample, pattern, mix and nested group lanes. Move, trim, reverse, stretch and split clips, combine takes, automate levels, sends and pans, freeze tracks and export stems or portable projects.
- Play twelve recorded and modeled voices including pedal resonance, string articulations, room and overhead controls, custom key releases and local SFZ or SF2 banks. Eleven rack processors cover spectral work, dynamics, space, phase and amplifier modeling.
- Compare three loudness-matched mixes with measured peak limits, reference statistics and local preferences. Inspect module, track and processor outputs, profile upstream paths and capture two seconds of internal monitoring around a fault.
- Create concurrent agent branches, preview three-way merges and edit individual clip regions. Seven new MCP tools extend the previous listening and draft workflow. Optional phone control starts separately with `npm run remote`.

### Fixed

- Separate worklet clock resynchronization from gaps and device-reported underruns. Capture never starts automatically.
- Keep a cleared instrument clip silent even when its original source contains notes. Replacing a production track respects locks and revision checks.

### Limits

The production renderer prints audio before playback. Live inputs and native effects need recording or bypass for that path. Agent rendering and three-way mix comparisons support up to 90 seconds. The browser owns private audio assets. Some advanced labels fall back to English.

## [0.7.0] - 2026-12-30

Open **Mix check** from the Agent panel, then choose **Analyze audio**. Compare levels, see which sounds overlap and audition the result at matched loudness. Open an existing proposal to compare it with the original. Without a proposal, WIRELUDE tries level changes and measures each new render before offering a draft.

### Added

- [Agent feedback](docs/feedback.md) in the browser, MCP and CLI. Use `wirelude_listen` or `npm run cli -- listen <revision>` to inspect stereo loudness, dynamics, true peak, clipping indicators, overload locations and simultaneous spectral overlap. Stage a verified proposal, export a matched WAV pair or measure an existing draft.
- [Output protection](docs/safety.md) for monitoring, auditions and stereo WAV export. Includes a linked lookahead limiter, overload warnings, a performance readout, preloading and smoother audition, stop and loop transitions. Over-range recordings retain floating point samples.
- [Instrument bank](docs/instrument-lab.md) for local WAV layers, SFZ and SF2 subsets, with region editing, export and reload. Pedal events, release noise, legato, portamento and bowing controls extend instrument playback.
- [Mixing tools](docs/mix-tools.md) include a dynamic EQ and three-band compressor with sidechains and gain displays, six new presets, synchronized stem ZIP export, fixed processing delay compensation and opt-in VST3 parameter control. The sound library now has 39 instrument and 60 effect presets.

### Verification and scope

- Added `npm run test:mix` to the full studio suite. Covers output protection, recordings, instrument round trips, stem alignment and MCP, CLI and offline draft review. The optional Windows native test used a self-built VST3 effect.
- Mixing checks run offline for up to 90 seconds. Live inputs and native plugins need recording or bypass. Personal samples stay in their original browser. Indicators describe the rendered signal. They cannot diagnose speaker hardware or judge musical quality.
- 0.6 projects keep their existing routing and instrument defaults. Back up projects and personal sample libraries before updating.

## [0.6.0] - 2026-12-30

Open **Wirelude.html** and choose **Sound library** to hear the new instruments. For a full arrangement, open **Patch → Patches → Chamber ensemble**, then press Play. The template uses your current notes and replaces the patch in a single undoable edit.

### Added

- [Ten acoustic instruments](docs/instruments.md), built from 335 stereo CC0 single notes from Versilian Studios. The sound library now offers 39 instrument and 54 effect settings. Audition notes at different velocities and choose a recorded instrument as the input for an effect.
- [Tape, tube and transistor saturation](docs/tape.md) with filtered oversampling up to 8×, plus low-latency modes for pitch shifting and harmony.
- [Convolution, spatial positioning and mastering](docs/space.md) with room geometry, custom impulse responses, loudness metering and lookahead peak control.
- [ABX listening tests](docs/listening.md) for two presets, local audio files, or the current project's dry and processed output. Export scores locally. [Performance measurements](docs/latency.md) cover cold starts, live monitoring and offline throughput.
- Codex, Claude Code and other MCP clients can request the chamber template, audition a proposal and render built-in recordings offline. The recorded sounds run independently of Bespoke.

### Compatibility and limits

- The standalone HTML is approximately 21 MiB, including all recordings. Chrome and Edge were tested. Restart the local Node studio and MCP clients after upgrading. Existing projects retain their previous sound unless you choose a new instrument or processor.
- Recording zones are transposed between sampled keys. Low-latency pitch mode trades frequency resolution for quicker response. Hardware round-trip latency and listener preferences were not measured.

## [0.5.0] - 2026-12-30

Open **Wirelude.html** in Chrome or Edge, choose **Sound library** from the project menu and try **Seven skies**. Switch to **Effects → Blue hall** to compare the dry and processed signal. Use **F8** to stop. [Listening guide and measurements](docs/sound.md)

### Added

- 63 editable presets for 14 modules. The browser, CLI and MCP expose the same settings. Preview at matched levels, insert a module or apply a preset to an existing one with a single undo.
- Stereo unison, pulse width, hard sync and per-note filter envelopes, linked FM operators, a tuned string resonator and eight synthesized drum pads with four new kits. The arrangement adds 15 quick instrument settings.
- New modes for Freeverb, compression, stereo delay, distortion, bit reduction, EQ, filters and multi-tap delay. Spectral pitch shifting and harmony adapt the window size to the sample rate.
- Eight browser test suites and four optional C++ comparisons with [Bespoke Synth v1.3.0](docs/verification.md#sound-cases). The studio runs independently of Bespoke.

### Compatibility

- Older projects keep the earlier synthesis paths by default. Restart a local Node studio and its MCP clients after upgrading so they recognize the new controls.
- Spectral processing delays the shifted signal. The checks cover selected inputs and parameter combinations. There is no listening panel score or claim of complete sonic equivalence.

## [0.4.0] - 2026-12-30

Open **Wirelude.html** in Chrome or Edge. Change languages from the project menu or press **Ctrl+K / ⌘K** and search for your language. Try **Patch → Audio router · outputs** and **F8** to silence the studio.

### Added

- [19 interface languages](docs/languages.md) in both local and standalone editions, including Cantonese, traditional and simplified Chinese. Arabic and Hebrew mirror the interface while timelines and signal flow keep their direction. Search modules in English or the selected language.
- An eight-slot browser project shelf, parameter blending between snapshots, an emergency stop for audio and MIDI, a 99-destination audio router and effect chain editing.
- Five expanded workflows from the [Bespoke 1.3.0 comparison](docs/verification.md). Note expressions support bounded loops and local variables. Sample Player can browse folders and authorized catalogs, with up to 128 MIDI cues. Python can receive live pad and MIDI callbacks. DVS reads stereo timecode. Stem groups can follow MIDI tempo maps when playing and rendering.

### Verification and limits

- The [inventory](docs/parity.md) describes the entry points and remaining differences. The 60 focused checks cover specific workflows. Exact sound, file compatibility, native extensions and hardware equivalence are outside these results.
- Advanced translations include machine-assisted text and need native review. Project content, type IDs, code, agent messages and technical diagnostics may stay in their original language.
- Use the local studio to execute Python or access local bridges. Standalone HTML can replay saved script events. Samples in local project slots need their original browser library. Test signals and simulated MIDI were used for the hardware paths.

## [0.3.0] - 2026-12-30

**Try the new workspace** · Open **Wirelude.html** in Chrome or Edge. Drag over bars 5–6 in Arrangement and press Play. Open **Notes** to loop one bar, or press **⌘K / Ctrl+K** and search for **Patch**. In Patch, the same search inserts modules.

### Added

- The studio adapts to light and dark system preferences. Override the appearance in the project menu, collapse Agent or resize the editor by dragging the divider. Appearance and split preferences stay in your browser.
- The command palette searches actions and all 250 modules in Patch. Common studio actions also accept Chinese search terms.
- Tap quarter notes with **T** or **Tap** to preview tempo. Pausing for 1.15 seconds commits a single undoable edit. Escape cancels the pending tempo.
- The metronome follows transport, meter and master level. Set click level and downbeat accent with the arrow beside it. The click starts off and stays out of WAV exports and recorded stems.
- Drag the eight-bar ruler in either direction to loop bars. Double-click to clear the range. The piano roll now shows beat markings and playback position.

### Compatibility

The project format, local MCP connection and CLI are unchanged. Use the local studio for live agents. Arrangement range editing uses eight bars of 4/4 with the internal clock. Use Patch for other meters and lengths. See the [studio guide](docs/modular.md).

## [0.2.0] - 2026-12-30

**Try it in one minute.** Download **Wirelude.html**, open it in Chrome or Edge, then choose **Patch → Patches → Scale lab · Lead + chords**. Press Play and switch from Minor to Dorian in the inspector. The preset uses your lead notes and replaces the current routing. Undo restores the previous patch.

### Added

- One patch scale for eight module types. Choose from 15 modes, detect a scale from incoming notes, or let a module keep its local settings. The new `harmony` edit is individually reviewable from Codex, Claude Code and other MCP clients.
- A live scale filter bank for Pitch to notes, with up to 40 channels, octave suppression and matching offline analysis.
- Beat blocks now shows five analysis layers. Audition a region, pin it, drag it into a remix and keep its original duration.
- Harmonic bank now edits all 320 partials. Freeze 100 frames of spectral history, shape peaks in Hz and control high-frequency roll-off.
- Loop rewrite can switch downstream Send levels after a successful take. Note expression supports conditional, range, arithmetic and logic functions across five outputs.

### Compatibility

Existing patches retain local scales, the original pitch detector, harmonic settings and equal-length beat slices by default. Keep the original file if you need to open a project in an older build. Native bridges and MCP require the local studio. See the [module guide](docs/modular.md) and [verification notes](docs/verification.md).

## [0.1.0] - 2026-12-30

First public release of WIRELUDE, a local-first modular music workstation for the browser.

Download **Wirelude.html** and open it in Chrome or Edge for the standalone editor. For MCP and the local studio, extract **WIRELUDE-v0.1.0.zip** and run `npm ci`, `npm run build` and `npm start` in the extracted folder.

### Added

- Edit a four-track arrangement or build a patch from 250 module types. Route notes, audio, control signals and delayed feedback.
- Share one revisioned local project across the studio, CLI and MCP clients including Codex and Claude Code. Compare proposals, keep selected changes and undo a batch.
- Record and layer loops, slice local samples, draw automation, switch scenes and edit note sequences. Export stereo WAV, stems and portable HTML.
- Run Python callbacks in the studio. Opt in to local OSC, MIDI clock, Link or VST3 bridges separately.
- Review the [module comparison](docs/parity.md) and [60 focused checks](docs/verification.md).

### Known limits

- This is a pre-1.0 release. Keep backups of projects and samples. The offline HTML player cannot run local model or native bridges.
- The comparison documents behavioral differences. Physical MIDI controllers, multichannel hardware and third-party VSTs have not been verified.

[2.9.8]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.9.8
[2.9.7]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.9.7
[2.9.6]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.9.6
[2.9.5]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.9.5
[2.9.4]: https://github.com/JimmyLu69/WIRELUDE/tree/v2.9.4
[2.9.3]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.9.3
[2.9.2]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.9.2
[2.9.1]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.9.1
[2.9.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.9.0
[2.8.2]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.8.2
[2.8.1]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.8.1
[2.8.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.8.0
[2.7.1]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.7.1
[2.7.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.7.0
[2.6.9]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.9
[2.6.8]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.8
[2.6.7]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.7
[2.6.6]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.6
[2.6.4]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.4
[2.6.3]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.3
[2.6.2]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.2
[2.6.1]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.1
[2.6.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.0
[2.5.0]: docs/2.5.md
[2.4.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.4.0
[2.3.1]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.3.1
[2.3.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.3.0
[2.2.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.2.0
[2.1.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.1.0
[2.0.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.0.0
[1.0.0]: https://github.com/JimmyLu69/WIRELUDE/tree/03b18a4
[0.7.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v0.7.0
[0.6.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v0.6.0
[0.5.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v0.5.0
[0.4.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v0.4.0
[0.3.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v0.3.0
[0.2.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v0.2.0
[0.1.0]: https://github.com/JimmyLu69/WIRELUDE/releases/tag/v0.1.0
