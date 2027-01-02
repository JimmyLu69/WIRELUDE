# WIRELUDE

**Make music with Claude Code and Codex.** · 用 Claude Code 和 Codex 一起写音乐。

[![CI](https://github.com/JimmyLu69/WIRELUDE/actions/workflows/ci.yml/badge.svg)](https://github.com/JimmyLu69/WIRELUDE/actions/workflows/ci.yml)
[Releases](https://github.com/JimmyLu69/WIRELUDE/releases) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [GPL-3.0-only](LICENSE)

WIRELUDE is an open-source, browser-based modular music workstation. You and your coding agent share one local session. Try “Keep the melody, make the drums denser, lower the bass by 3 dB.” Inspect the notes, hear the alternatives at matched loudness and keep only the changes you like.

[Try it in your browser](https://wirelude.vercel.app/) · [Download the single-file editor](https://github.com/JimmyLu69/WIRELUDE/releases/latest/download/Wirelude.html) · [Connect an agent](#quick-start) · [中文指南](#中文指南) · [Release guide](docs/2.10.7.md) · [Create from references](https://wirelude.vercel.app/#reference)

在浏览器里打开工程，让 Claude Code、Codex 或其他 MCP 客户端直接修改音符、合成器和混音。你可以锁住主旋律，等响试听不同编曲，只留下喜欢的几小节。编辑器和音频引擎都在本机运行。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/arrangement-dark.png">
  <img alt="The WIRELUDE arrangement with four tracks, a bass synth and Agent quick edits" src="docs/arrangement.png">
</picture>

**[WIRELUDE 2.10.7](docs/2.10.7.md)** · [Write from references](https://wirelude.vercel.app/#reference). Drop up to six recordings into the browser. Blend the pulse, instruments and phrasing, then audition three editable arrangements. See which instruments entered each phrase. Ask your agent to check a passage, try a small change and play back the result. Your recordings stay on your device.

**Maintenance only.** Version 2.10.7 keeps the selected lead when a style reopens, preserves older duets in a new blend and fixes repetition scores and tempo limits. [Verification and known limits](docs/2.10.7.md)

**[WIRELUDE 2.9.0](docs/2.9.0.md)** · [Start with a few recordings](https://wirelude.vercel.app/#reference). Borrow the swing of one, the chord colors of another and the rise into a chorus from a third. WIRELUDE writes three editable takes and checks the lead and responses against the audio on your device. Listen & refine compares a second arrangement and reports style match, melody independence and musicality separately.

**[WIRELUDE 2.8.2](docs/2.8.2.md)** · [Create from references](https://wirelude.vercel.app/#reference) with up to six local recordings. Take the drum feel from one, the phrasing from another and the instrumentation from a third. Get three editable arrangements. The browser checks each new lead for recurring phrases in the analyzed audio and retries a match. [How it works and what it can miss](docs/2.8.2.md#melody-check).

**[WIRELUDE 2.8.1](docs/2.8.1.md)** · Hear the difference between a major seventh and a dominant seventh. Keep sixteenth-note accents, reuse unequal sections and swap the mix without moving a note. The public studio fetches the individual instrument takes needed for a preview. Listen & refine now checks the full score and renders up to two contrasting passages.

**[WIRELUDE 2.8.0](docs/2.8.0.md)** · Take a drum feel, a bass sound and a section shape from different references. Try swung or ternary arrangements in 4/4, 3/4 or 6/8, then measure a short render and compare two mixes. Share a style file with Claude Code or Codex to generate a proposal without sharing your recording.

**[WIRELUDE 2.7.1](docs/2.7.1.md)** · Choose just the opening, middle or ending of each reference. Listen to the source, compare your takes eight bars at a time, and save a style file to reproduce all three arrangements without sharing audio.

**[WIRELUDE 2.7.0](docs/2.7.0.md)** · [Drop in a reference](https://wirelude.vercel.app/#reference) or take the groove from one track and the instrumentation from another. Try three editable 8, 16 or 32-bar arrangements. Audio analysis runs in your browser. Long projects open on the full timeline. Game exports can now include groups and mastering.

**[WIRELUDE 2.6.9](docs/2.6.9.md)** · Fixes piano resonances after silence, low-frequency EQ on seek, timing in large sessions and Agent checks for muted melodies and insert settings.

**[WIRELUDE 2.6.8](docs/2.6.8.md)** · Large sessions spread audio work across time. Automation stays in step when the browser repeats a timestamp. This maintenance release also fixes silent lead detection, splits, compressor seeks and game exports.

**[WIRELUDE 2.6.7](docs/2.6.7.md)** · Ask Claude Code or Codex to thin the accompaniment while keeping the melody, even when it moves between instruments. Check the changed notes, audition a level-matched effect and export a game loop with a clean first pass and a separate repeat. [Connect an agent](docs/agents.md).

**[WIRELUDE 2.6.4](docs/2.6.4.md)** · Try “In bars 5 through 8 make the kick denser and the hi-hat sparser.” Check exactly which notes changed, hear the result and compare the full melody’s rhythm and intervals. Set a cutoff in Hz, seek through a reverb tail, or audition a high cello tremolo. Open the project menu to [check for updates](docs/web-updates.md).

**[WIRELUDE 2.6.2](docs/2.6.2.md)** · Tell Claude Code or Codex “Lower bass by 3 dB from bar 5 to bar 8.” Preview the plan, inspect each phrase and jump straight to the biggest audible change. Shape a recorded dizi with breath and bends, compare individual inserts at matched loudness, or blind-test a mix against a local recording. [41 MCP tools](docs/agents.md) · [Download 2.6.2](https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.6.2)

**[WIRELUDE 2.6.1](docs/2.6.1.md)** · Try “Leave bar 2 alone, make the drums denser.” Inspect the plan, compare up to three takes at matched loudness, and see which instruments mask the lead. Play 43 real dizi, guqin, pipa and guzheng samples offline. Mark cuts in local video, then export playable loops and layers for Unity or Godot. [Recording credits](public/isolated/CREDITS.txt)

**[WIRELUDE 2.5.0](docs/2.5.md)** · Open **Production → Live** to try a drum and bass variation at the next bar, or switch a game score from exploration to combat and export the synchronized layers. **Versions** compares A/B/C at matched loudness and lets you keep individual drum parts. Run `npm run doctor` to check the local MCP connection.

**[WIRELUDE 2.4.0](docs/2.4.md)** · In **Production → Versions**, try “Keep the melody. Vary the last four bars of drums.” Audition up to three takes and keep the notes you like. Explore a four-piece sampled band, six convolution spaces, dynamic resonance control and Match EQ. [2.4 release notes](https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.4.0)

**[WIRELUDE 2.3.1](docs/2.3.md#edit-one-repeat-in-231)** · Split a clip or start from the current mix, then use any of the six composition tools on a selected passage. Compare an edit to the second repeat while the original arrangement stays intact. Rose Pad notes and cobalt audio cables now work in both appearances.

**[WIRELUDE 2.3](docs/2.3.md)** · Follow sustained harmony and offbeat changes, develop a selected passage, inspect instrumental limits and compare a local reference in Coach. Mix through latency-aligned returns and keep live controls on long timelines. [40 MCP tools](docs/agents.md) · [Signal probes](docs/audio-2.3.json) · [Structure](docs/form-2.3.json) · [Render tests](docs/quality-2.3.json)

**[WIRELUDE 2.2](docs/2.2.md)** · Explore beat-level chord changes, develop a phrase and compare scoped alternatives in Coach. Stream long sessions, inspect sampled articulations, and mix with 48 processors. [Form benchmark](docs/form-2.2.json) · [Audio tasks](docs/quality-2.2.json) · [MCP workflow](docs/agents.md)

**[2.2 使用指南](docs/2.2.md)** · 在制作工作区打开音乐分析，选择音轨和小节范围，启用「发展乐句与配器」。试听等响度候选，决定保留哪些修改。时间线支持长工程分块播放、九套可选实录库、模态键盘和实时卷积。盲听记录由你控制。

**[WIRELUDE 2.0](docs/2.0.md)** · Analyze the score and rendered audio in Coach. Try edits with a bounded render budget, compare at matched loudness and send the best take to review. Explore 25 timeline voices, 34 rack effects, the live mixer and 24-bit lossless exports. Use `wirelude_music` through MCP or the [Node SDK](sdk/wirelude.mjs).

**[2.0 使用指南](docs/2.0.md)** · 从制作工作区进入音乐分析，查看逐小节和弦与能量，复测后再试听草稿。新增四套实录库、七种建模音色、分轨实时混合和无损导出。Windows 可双击 `Wirelude Desktop.cmd`。

**1.0** · Open [Production](http://127.0.0.1:4317/#production) to arrange a full song, record takes, automate a group or freeze a track. Compare three measured mixes, inspect overloaded signals and save independent Codex and Claude Code branches. [Production guide](docs/production.md) · [MCP workflow](docs/agents.md)

**0.7 mix feedback** · Open **Mix check** from the Agent panel. Render the project, inspect peaks before and after limiting, review overlapping sources and audition a level-matched draft. Agents can run the same [feedback loop](docs/feedback.md) with `wirelude_listen`. Explore [output protection](docs/safety.md), [SFZ, SF2 and instrument performance](docs/instrument-lab.md), and [dynamic EQ, three-band compression, stem export and delay compensation](docs/mix-tools.md).

**0.6 instruments** · Play [ten acoustic instruments](docs/instruments.md) sampled from 335 stereo recordings. Try **Patch → Patches → Chamber ensemble** to hear the piano, bass and cellos through [tape](docs/tape.md), [convolution, positioning and mastering](docs/space.md). Open the [ABX listening test](docs/listening.md) to compare with the same audio at matched levels.

Click the project name and choose one of [19 languages](docs/languages.md). In Patch, search all 259 module types by local name, English name or ID. Switch audio destinations, reorder effects, blend two snapshots, import cue maps or follow a MIDI tempo map. **F8** stops playback and releases MIDI notes. [Release notes](CHANGELOG.md)

### Quick start

**Try it without installing anything.** Download [Wirelude.html](https://github.com/JimmyLu69/WIRELUDE/releases/latest/download/Wirelude.html) and open it in Chrome or Edge. For live MCP editing, Python and native bridges, run the local studio below.

Use Node.js 22.12+ and Chrome or Edge. From a terminal run

```sh
git clone https://github.com/JimmyLu69/WIRELUDE.git
cd WIRELUDE
npm ci
npm run build
npm start
```

Open [the patch canvas](http://127.0.0.1:4317/#modular) and press Play. In a second terminal, run `npm run cli -- read` from this folder to inspect the shared session. See [AGENTS.md](AGENTS.md) for the MCP editing protocol. To use the standalone editor without the local server, open `dist/Wirelude.html` after building.

### 中文指南

[在线体验](https://wirelude.vercel.app/) · 点击播放，试试右侧的快速编辑。每位访客的工程保存在自己的浏览器里。要用 Codex 或 Claude Code 控制本机工作站，请按下方步骤启动服务。[检查更新和部署](docs/web-updates.md)

**[2.10.7](docs/2.10.7.md)** · [试试参考创作](https://wirelude.vercel.app/#reference)。拖入最多六首参考曲，分别调节律动、配器和乐句的来源，试听三版新编曲。可以查看每件乐器从哪一小节接奏，也能让 Agent 分段测听、试调后重新比较。录音留在本机。[操作指南](docs/reference-studio.md)

**已冻结新功能，后续只修复问题。** 2.10.7 修复了重开风格后旧主奏抢奏、旧版双主奏丢失、平移乐句影响重复评分和混合速度超限的问题。[验证记录与已知局限](docs/2.10.7.md)

**[2.9.0](docs/2.9.0.md)** · [试试参考创作](https://wirelude.vercel.app/#reference)。选一首歌的鼓和贝斯，另一首的和声，再选一首的段落起伏。生成三版新旋律，逐段检查主旋律和应答声部。点「测听并优化」，分别看风格相似度、旋律独立性和音乐性。[操作指南](docs/reference-studio.md)

**[2.8.2](docs/2.8.2.md)** · [参考创作](https://wirelude.vercel.app/#reference) 可以用 A 的鼓点、B 的乐句习惯、C 的配器，写出三版可编辑的新曲。浏览器会分段分析音域、短音、跳进和伴奏层次，遇到与参考片段相似的主旋律会自动重写。[中文操作指南](docs/reference-studio.md)

**[2.8.1](docs/2.8.1.md)** · [参考创作](https://wirelude.vercel.app/#reference) 能分辨大七和属七，保留十六分重音、鼓和低音的时间差，按段落安排声部进出。换混音时保留原编曲。网页测听按需加载单个采样，分开显示编曲分与混音分。

**[2.8.0](docs/2.8.0.md)** · [参考创作](docs/reference-studio.md) 可以分别指定鼓组、低音、和声、曲式和混音来源。自动估算拍号、摇摆和变速，生成最多八轨的编曲。点「测听并优化」对比修正前后，或把风格文件交给 Claude Code 和 Codex 生成可审阅的方案。

**[2.7.1](docs/2.7.1.md)** · [参考创作](https://wirelude.vercel.app/#reference) 可单独分析前段、中段或后段，试听原音，按 8 小节对比生成结果。点「保存风格」，下次把 JSON 拖入空列表就能恢复三版编曲。

**[2.7.0](docs/2.7.0.md)** · [打开参考创作](https://wirelude.vercel.app/#reference)，拖入 1–6 首音频，分别选律动、配器和情绪，试听三版 8、16 或 32 小节的可编辑草稿。也可以直接说「重写第 17 到 24 小节的主旋律，其他不动」。长曲打开即显示全曲，游戏分层可包含编组和母带。[使用方法](docs/reference-studio.md)

**[2.6.9](docs/2.6.9.md)** · 修复钢琴长音后的异常共鸣、低频高 Q 均衡器跳播偏差和大工程时钟错位。Agent 会排除实际静音的旋律，并逐项核对指定插槽的参数。[复测结果](docs/2.6.9.md)

**[2.6.8](docs/2.6.8.md)** · 修复大工程播放时重复时间戳引起的自动化错位，减少 128 轨同时切换音源带来的负载。修复主旋律保护、变速切割、管乐换气、压缩器跳播和游戏配乐导出。[查看复测结果和缓冲设置](docs/2.6.8.md)

**[2.6.7](docs/2.6.7.md)** · 让 Claude Code 或 Codex “保留主旋律，把伴奏写得更稀，最后两拍不动”。查看旋律交给了哪件乐器，对照实际改动并试听效果。游戏配乐可指定循环终点，分别导出干净的首遍和带余音的循环。

**[2.6.4](docs/2.6.4.md)** · 试试“第 5 到 8 小节让底鼓更密，踩镲更稀”。试听前先看修改范围，再对照整条旋律的音符、节奏和音程保留率。低通可以直接填 Hz 或 kHz，高音大提琴颤弓和跳播时的混响尾音也有改进。点击顶部工程名可[检查更新](docs/web-updates.md)。

**[2.6.2](docs/2.6.2.md)** · 在「制作 → 版本」输入“从第 9 小节开始不要改动，鼓密一点”。先看 Agent 能改哪些小节，再跳到差异最大的地方等响试听。给实录笛子写滑音和换气，单听效果器的侧链信号，用自己的参考音频做盲听。长工程遇到缺失采样时，后续正常片段能继续播放。

**[2.6.1](docs/2.6.1.md)** · 在「制作 → 版本」输入“不要动第 2 小节，鼓密一点”，先看修改范围，再等响试听候选。音乐总监会显示哪个声部在什么频率遮住主旋律。打开乐器的「我的实录音色」，就能离线使用笛子、古琴、琵琶和古筝。做游戏配乐时，可从本地录像识别镜头切换，一次导出分层、循环和 Unity、Godot 示例。[下载单文件版](https://github.com/JimmyLu69/WIRELUDE/releases/latest/download/Wirelude.html) · [录音授权](public/isolated/CREDITS.txt)

**[2.5.0](docs/2.5.md)** · 进入「制作 → 现场」试试鼓和贝斯合奏，或在游戏配乐里切换探索和战斗，导出 Unity 和 Godot 分层包。在「版本」里输入“贝斯和主旋律都别动，只改最后四小节的军鼓”，可以等响对比 A/B/C，再挑出喜欢的声部。

**[2.4.0](docs/2.4.md)** · 在「制作 → 版本」输入“保留主旋律，给最后四小节的鼓做三个版本”。点「生成变奏」，试听后合并，勾选想保留的音符。也可以从「实录乐队」开始，试试六种卷积空间、动态共振抑制和匹配均衡。[2.4 更新记录](https://github.com/JimmyLu69/WIRELUDE/releases/tag/v2.4.0)

**2.3.1** · 进入制作工作区，点「使用当前混音」。在默认 16 小节时间线上把创作范围设为 128–256 步，即可单独改写第二遍。切割后仍能继续创作。选中已改写的片段，点「跟随源轨」可恢复关联。[使用示例和限制](docs/2.3.md#edit-one-repeat-in-231)

[下载单文件网页版](https://github.com/JimmyLu69/WIRELUDE/releases/latest/download/Wirelude.html)，用 Chrome 或 Edge 打开即可试用。接入 Codex、Claude Code 或本机扩展请按下方步骤启动本地服务。

**1.0 制作工作区** · 在本机打开[时间线](http://127.0.0.1:4317/#production)，把循环扩展成整首歌。可录多遍并拼接、制作乐器声部、自动化编组和发送、对比三份混音，或并行保存 Codex 和 Claude Code 的方案。[操作与验证指南](docs/production.md)

**0.7 混音检查** · 从 Agent 面板打开[混音检查](http://127.0.0.1:4317/#mix)，点“分析音频”。查看限幅前后的峰值、响度、峰均比、过载时间和可能互相遮盖的声源。没有草稿时会尝试调整并复测。有草稿时可以直接等响对比 A/B。[Codex 和 Claude Code 的操作示例](docs/feedback.md)使用相同的渲染器。

- [输出保护](docs/safety.md)覆盖监听、试听和立体声 WAV，盾牌图标显示限幅、时钟、欠载与延迟。
- [乐器演奏](docs/instrument-lab.md)增加踏板、连奏、滑音、弓法和离键。导入自己的 SFZ、SF2 或多层 WAV，编辑音区并重新导出。
- [混音工具](docs/mix-tools.md)加入动态 EQ、三段压缩、分轨打包、固定延迟补偿与 VST3 实时参数。

**0.6 实录乐器** · 从[音色库](http://127.0.0.1:4317/#sounds)试听 39 个乐器音色和 60 个效果预设。在接线图打开预设，选择“室内乐合奏”，将当前乐句交给钢琴、低音提琴和大提琴组演奏。进入[盲听测试](http://127.0.0.1:4317/#listen)对比当前工程的干声和处理声。

[实录乐器与来源](docs/instruments.md) · [磁带与低延迟移调](docs/tape.md) · [卷积、空间与母带](docs/space.md) · [ABX 评测](docs/listening.md) · [整链性能](docs/latency.md) · [逐项验证](docs/verification.md#sound-cases)

点左上角工程名，在语言菜单切换简体中文、繁體中文、粵語等 [19 种语言](docs/languages.md)。按 **⌘K / Ctrl+K** 搜索命令，打开接线图后可用中文、英文或类型 ID 添加模块。试试[新功能操作指南](docs/modular.md)和[60 项验证记录](docs/verification.md)。

WIRELUDE 让你和自己的编码 Agent 编辑同一份音乐工程。你可以先调好贝斯，锁住主旋律，请 Agent 提议一版新结尾，再只留下其中一小节鼓或一个滤波器参数。合成器、鼓声、乐句和界面都在本地运行，不需要 Bespoke、外部音源或插件。

## 0.3 版快速上手

- 在时间线上方拖过第 5 和第 6 小节，按空格循环试听。双击标尺清除范围。在 **Notes** 中点 **Loop** 可以单独练习当前小节。
- 连续按 **T** 或点 **Tap** 输入四分音符的速度。点节拍器旁的小箭头设置音量和首拍重音，节拍声只用于监听。
- 按 **⌘K / Ctrl+K** 搜“混音”“节拍器”或“深色”。进入 Patch 后搜索 **FM Synth** 就能加模块。
- 点作品名切换外观。拖动编曲和设备之间的分隔条调整高度，双击复位。**⌘/ 或 Ctrl+/** 显示或收起 Agent。

## 进入模块化工作站

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/studio-dark.png">
  <img alt="Modular band 四轨接线和模块检查器" src="docs/studio.png">
</picture>

**试用 0.2 的音阶联动**　进入 **Patch → Patches → Scale lab · Lead + chords**，点播放后在右侧将 Minor 切换到 Dorian，或点根音按钮比较和弦。预设会替换接线，可撤销。原有 Lead 音符保持不变。

[直接打开 Patch 画布](http://127.0.0.1:4317/#modular)。已有工程也可通过 Arrangement 旁的 **Patch** 进入。先在 **Patches** 选择 **Modular band · 4 tracks**，再按空格播放。这个预设会替换当前接线，可以撤销。顶栏 **Stems** 可录音和导出分轨。

- [画布与创作指南](docs/modular.md) 包括模块、接线、自动化、采样、现场演奏、录音和脚本。
- [与 Bespoke Synth 1.3.0 的逐项对照](docs/parity.md) 列出 251 个注册项的对应能力、差异和验证范围。这是独立实现，不含其引擎、音源、预设或工程解析器。
- [60 项功能核验](docs/verification.md) 包含对照文件、行为测试、复现步骤与未覆盖范围。
- [本地 Agent](docs/agents.md) 可通过 MCP 或 CLI 直接改图、试听并离线导出 WAV。
- [本机脚本与 OSC](docs/native.md)、[MIDI Clock 与 Link](docs/sync.md)、[VST3 乐器和效果](docs/plugin.md) 是可选扩展，各自需要的运行条件见链接。

## 运行

使用 Node.js 22.12+ 和桌面 Chrome 或 Edge。Windows 可双击 [Start Wirelude.cmd](<Start Wirelude.cmd>)。脚本在首次运行时安装项目依赖和构建，之后启动本机工作站。已在运行时只打开浏览器。也可在项目目录执行以下命令。

```sh
npm ci
npm run build
npm start
```

打开 [本机工作站](http://127.0.0.1:4317)，点击蓝色播放键。上述服务只监听本机回环地址。停止服务可在启动它的终端按 Ctrl+C。开发时用 `npm run dev`，默认使用同一端口，一次开一种服务即可。

## 六十秒上手

1. 先听 **Night Signal**。这是内置的 120 BPM 原创循环，共四轨八小节。用空格键播放或暂停，点上方标尺定位。点轨道左侧的锁保护它。
2. 在右边点 **Rework the ending**。这是内置的快速试改，不消耗模型额度。点 **A · Original** 听原版，再点 **B · Selected** 听勾选后的组合。
3. 点 **Clear all**，只勾 **Bar 8 · Drums**，再听 B。点 **Keep 1** 只提交这一小节。整个选择只占一次撤销。音符按起音小节划分，旋钮和音色以整轨为单位。
4. 也可以先点 **Share → Download review HTML**。这份 HTML 内含原版、完整候选、勾选结果和播放器。合作者在浏览器里断网打开，能自己比较和另存一份。文件包含工程和候选名称，发送前自行检查内容。普通复制链接只适合同一台电脑。
5. 双击任一片段进入 **Notes**。点格子添加或删除音符，Gate 和 Velocity 决定新音符的长度和力度。**Devices** 中上下拖动旋钮，按 Shift 细调。把 LFO 的橙色插口拖到 Filter 或 Envelope，或从下拉菜单选路由。**Mixer** 可改声像、音量与延迟。
6. 用 **Export** 下载当前试听版本的 WAV 或 JSON。导出会使用当前静音、独听和总音量设置。用左上角工程菜单新建、重命名、打开 JSON 或恢复示例。

## 让自己的 Agent 修改

- **网页输入框**调用本机已安装、已登录且在 PATH 上的 Codex 或 Claude Code CLI。只在点击发送或按 Enter 时传递当前工程和请求给所选服务，使用该账号的模型额度。没有模型也能完成手动编辑、快速试改和导出。
- **外部工具**可直接从本目录的 Codex、Claude Code 或其他 stdio MCP 客户端读取、试听、提交修改。浏览器里手调的结果会反映到下次读取。先读 [接入指南](docs/agents.md)。用 `npm run cli -- read` 可验证服务。
- **试一句**「保持旋律不变。把第 7 小节的踩镲加密，第 8 小节收掉最后一拍的踩镲。铺底的截止频率调到 1200 Hz。先给我试听。」
- 新的提案会替代上一个草案。手动提交或撤销会使待审版本失效。范围锁只保护经本工作站接口提交的轨道编辑，不能防止另一个本地程序直接重写文件。全局速度仍然影响所有声部。

## 保存与备份

服务器在 `.wirelude/session.json` 自动保存当前工作区和最近 40 步历史。使用 `WIRELUDE_PORT` 和 `WIRELUDE_DATA_DIR` 可以分离多个开发会话。重要版本请额外导出 JSON。单文件版 `dist/Wirelude.html` 从浏览器本地存储恢复最近状态，保留 10 步历史。浏览器清理数据或限制存储时需要手动保存 JSON。单文件不运行模型 CLI，也不连接外部 MCP。

## 工程结构与验证

- `src/audio.ts` 和 `src/demo.ts` 负责独立合成、混音、循环、实时控制及 WAV 编码。
- `src/core.ts` 和 `src/cherry.ts` 负责工程校验和逐项比较。网页和 MCP 共用这些规则。
- `server/` 提供本地会话、SSE、命令行和 MCP，`harness.ts` 处理模型提案。
- `npm run test:studio` 运行构建、浏览器、控制器、录音、模块化与清单回归。需要本地桌面浏览器。用 `node scripts/parity.mjs` 更新清单。
- `npm test` 运行编辑核心、交接、模型适配替身、MCP 和持久化测试。`npm run build` 后执行 `npm run test:ui` 走真实 Chrome，设置环境变量 `BROWSER=msedge` 可切换 Edge。测试服务使用独立数据目录和端口。
- Arrangement 保留四轨、八小节、4/4 拍的快速编辑。Patch 支持 1–64 小节、自定义拍号、多文件采样时间线和可接线模块。工作站本机运行，不提供云端账户或在线多人同步。[产品定位与试用设计](docs/competition.md)说明要验证的假设。
