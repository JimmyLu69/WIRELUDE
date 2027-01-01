# WIRELUDE 本机 Agent 接入指南

## 2.6.9 复核旋律、参数与跳播

检查“保留主旋律”时，先确认目标区间的轨道和上级编组都能出声。复核混音请求时，按轨道和插槽逐项核对参数，留意压缩比、反馈百分比、延迟与衰减时间的单位。对比跳播与整曲时，请使用同一采样率，跳过开头的短淡入。

[修复范围、时钟计数和复测方法](2.6.9.md)

## 2.6.8 复核试听结果

在大工程里检查实时播放时，分别记录测试前后的输出间隙、设备欠载和时钟重同步。浏览器可能连续报告相同的帧号，随后准确追上。原始计数会保留，效果器和自动化仍按已处理的采样推进。设备未提供欠载数据时，请注明无法测量。离线导出无法证明实际设备没有欠载。

[修复范围和 128 轨复测](2.6.8.md)

## 2.6.7 先确认主旋律，再改音符

1. 用 `wirelude_read` 确认修订号和锁。先看分析里的 `melodySelection`、`music.leadByBar` 和 `music.themeTransfers`。短句交接是推断，轨道标注明确时优先使用标注。可用“保留主旋律，把伴奏写得更稀”核对保护范围。
2. 试“最后两小节让大提琴回应钢琴，最后两拍不动”。比较末两拍改动前后的音高、时长、力度和表情。改成“最后两拍留白”后，只应清空目标声部。检查候选的原文验证结果，再提议试听。
3. 调效果时给出插槽号和单位，例如 `Q1.2`、`ratio 4:2`、`attack 0.02 s`。按相对比例收窄 30% 意味着保留原侧声道的 70%。用试听与测量校验结果。
4. 导出 40 小节的游戏配乐并指定 2 小节引子及 5 秒尾音时，调用 `wirelude_render`，传入当前修订号和 `"game":{"bars":40,"introBars":2,"tailSeconds":5}`。40 包含引子。确认时间线至少有 40 小节。读取 ZIP 的 `manifest.json` 核对 `layers`、`gains` 和循环帧，带引子时在 Godot 和 Unreal 使用 `sequence` 文件。

[十项回归验证与性能边界](2.6.7.md)

## 2.6.6 从草案到游戏循环

- 先 `wirelude_read`，用同一修订号调用 `wirelude_plan` 和 `wirelude_music`。前者传 `brief`，后者传 `director`。输入 `auto` 或“自动创作”会根据工程里的重复、力度与乐句证据选择有界指令。核对返回的具体指令、保护范围、有效覆盖和各候选的差异。没有可分析的音符时，请明确给出素材。
- 先读取 `reading.melodySelection` 和 `reading.lines`，核对实际轨道。可在时间线轨名旁指定独立乐器的音乐角色，或在生产编辑里为独立乐器轨设置 `musicalRole` 为 `melody` 或 `accompaniment`。手动指定优先。为新工程添加角色后重新读取修订号，再提出保留主旋律的要求。对不能确定的目标用轨道 ID。
- 钢琴和大提琴各一轨时，可试“最后两小节让大提琴回应钢琴，保留原来的旋律动机，鼓不要动，最后两拍留白”。留白针对回应声部。副歌通过音符推测，识别不出时请用明确小节。先检查 `reading.context` 和 `verified.originalWords`，再决定是否用 `wirelude_propose` 暂存。只按用户选择保留。
- 对已启用的参数均衡插槽，试 `Set piano slot 1 frequency 2 kHz gain -3 dB Q 1.2`。编号从 1 开始。效果器种类须匹配。只改湿声比例时单独发指令。检查回放与导出时，可依次选择源轨、插槽、Σ 总线合计和母带。
- `wirelude_render` 的 `game` 留空时输出 WAV。显式传 `{"revision":12,"game":{"introBars":2,"tailSeconds":4}}` 导出游戏分层 ZIP。支持进度令牌。传 `preview:true` 导出待审稿，修订号必须来自刚读取的会话。默认分层在编组和母带之前。需要还原成品时传 `"game":{"processed":true,"introBars":2,"tailSeconds":4}`，或运行 `node --import tsx server/cli.ts render 12 --game --processed --intro 2 --tail 4`（将 12 换成当前修订号）。检查清单的 `processed`、`signalPath`、`gain`。全部层在 100% 时合成带公共安全增益的最终循环，改变比例会改变非线性处理的贡献。详见 [2.7.0](2.7.0.md)。
- 2.9.2 遇到「结尾」「开头」等不明确的范围会中止，请写成「最后四小节加一点留白，别动弦乐」。轨道同时有房间与效果链混响时，用「弦乐的自带混响少一点」或「弦乐的插入混响少一点」。重写会检查同时发声的伴奏音，保留原有节奏。调用前仍要读取最新修订号和锁定状态。
- 2.9.8 的参考测听报告在 `quality.melodyParts` 中列出每件主奏的音符数、音符累计时长、轨道增益和进入小节（从 1 开始）。`theme` 分开列出回归、变化、应答和收束，证据不足时为 null。`structureFit` 单独报告曲式。`instrumentCandidates` 和 `backingCandidates` 分开记录主奏和铺底，已实际复听的替代方案见 `attempts`。网页版快速试听使用模拟音色，Agent 测听使用原乐器。
- 2.9.7 支持 60–200 BPM。检查 6/8 时先确认显示的是附点拍还是时间线的四分音符。参考创作的 `quality.recurrence` 表示短句重复度，越低代表过度重复越少。`quality.developmentFit` 表示主题与曲式匹配程度。它们与 `quality.independence` 的参考旋律查重分开报告。查重证据不足时保留未知值。木管与弦乐也能交接旋律。
- 2.9.6 的多曲参考可能由钢琴和弦乐接奏。检查主旋律时合并所有 `musicalRole: "melody"` 轨道，按时间线排序。先检查母带已有的 `trim`，再测量实际响度和真峰值。用工程文件保留当前音符，重新打开旧风格文件可能会改变编曲。
- 2.9.5 会区分「取消贝斯静音」和「取消刚才的指令」。前者需要指明要移除的静音自动化，后者会撤回请求。两者都不应新建静音操作。支持「倒数第二小节」「别碰」「保持原样」及撤回动作。明确时间限制无法定位时，保留原话询问，不要自动改成整曲。测听报告的 `quality.stems` 按 `report.windows` 顺序给出鼓、贝斯、主奏、伴奏进入总线前的合计能量级，单位为 dBFS，静音为 `null`。用 `quality.instrumentCandidates` 查看可供比较的主奏音色。只读风格文件无法完成与原录音的旋律查重。
- 2.9.3 会分别检查保护范围与实际改动。例如「前八小节别动，贝斯降低2dB」应从第 9 小节开始。遇到「尾巴」「最后四拍」等不能唯一定位的时间词，先确认具体小节。不要去掉时间词重试。测听报告的 `quality.ensemble` 分列鼓、贝斯、主奏、和声与动态，`quality.voiceCoverage` 表示查重覆盖率。打开风格文件时保留 `repairBacking`，以便复现长段落的局部伴奏改写。
- 2.9.2 的浏览器测听会在本地比较同一轮入围的最多三版。只有风格文件时，Agent 可以重建乐谱和测量匹配度，无法复查原音。此时 `quality.independence` 为 `null`，请在审阅说明里标明缺少原音。相似片段未命中也不能证明整曲原创。
- 2.9.1 的测听报告增加了 `report.after.raw` 和 `report.after.quality.rawStyle`，分别表示未按覆盖率折算的综合匹配分与风格分。手动拍号可通过 `scorecard.meterMatches` 核对，音频估计的拍号置信度单独计算。只把同一分析器在相同参考范围和相同时间段的结果用于版本比较。
- 2.9.0 允许风格文件用 `repairs` 保存每版局部改写的小节位图。请传入完整 JSON，报告见 `report.after.quality`。其中 `style`、`independence`、`musicality` 分别表示风格相似度、旋律独立性、音乐性，`coverage` 和 `confidence` 表示可比覆盖率和分析置信度。仅凭风格文件调用时，`independence` 为 `null`，不应解读为零分或已通过原音比对。
- 2.8.2 的「保存风格」可能带有 `variants`，记录留白和推进版各自的种子。将完整 JSON 原样传给 `wirelude_music` 的 `referenceStyle`，用 `variation` 指定 `balanced`、`sparse` 或 `driving`，用 `passes: 0` 复现并测量初版。参考音频和临时比对信息只在浏览器里处理。MCP 不能从风格文件复查原曲，重开带有分段乐句信息的配方时会保留主旋律。
- 从 2.8.1 起，查看 `report.windows` 确认实际测听范围。`report.before` 与 `report.after` 分别包含 `arrangement`、`mix`、六项 `components` 和全曲乐谱检查 `scorecard`。每次尝试会列出 `kind`、`kept`、峰值和得分。测听覆盖每轮最多 6 秒的音频，结论不能代替整曲试听。
- 2.8.0 支持直接使用保存的风格。先调用 `wirelude_read`，将 JSON 文件的完整文本传给 `wirelude_music` 的 `referenceStyle`，同时传 `revision`。可选 `variation` 为 `balanced`、`sparse` 或 `driving`，`passes` 为 0–3，默认 2。0 表示只渲染测量。不要与 `director`、`feedbackLoop` 或其他诊断参数混传。返回 `report.before`、`report.after`、`report.attempts`、试听范围及完整 `edits`。仅在用户要求试用且无待审草稿时才提交 `wirelude_propose`，该方案会替换四轨音符、时间线和母带链。
- 在制作工作区打开[参考创作](reference-studio.md)，导入音频后可把结果设为草稿。用 `wirelude_read` 的 `preview:true` 读取草稿，再用 `wirelude_review` 核对。开始下一次提案前，先让用户决定是否保留这一版。参考文件只在浏览器分析，MCP 收到的是可编辑的工程。

[完整流程与限制](2.6.6.md)

## 2.6.4 按实际修改验收

- 试试「第八小节之后不要改动，鼓密一点」和「第 5 到 8 小节让底鼓更密，踩镲更稀」。核对实际变化所在的小节和鼓件。只要无法确定目标，就先从返回的轨道里选一个 `@[id]`。没有可定位的静音或效果时，取消和移除请求会停止。
- 「把主旋律低通调到 2 kHz」会写入 `frequency: 2000`。「把主旋律的立体声宽度缩小 30%」按左右声道差值的 0.7 倍验收。对已有插槽可指定编号和湿声比例。
- 本地评分使用整条可分析旋律。`quality.melody.themes` 给出 `checked`、`total`、`coveragePct`、`retained`、`rhythmPct` 和 `intervalPct`。传输用的 `memory` 最多列出 128 个起音。遇到 `partial` 或空值，先听原版与草稿，避免把未知报成满分。
- [检查更新](web-updates.md) 后重启本机服务并重连 MCP。用 `npm run doctor` 确认版本。公开站点不连接本机 Agent。

## 2.6.3 对照指令、乐谱和实际声音

1. 工作站和 MCP 都从本仓库启动。更新后重连客户端，执行 `npm run doctor` 核对工作区、主机、stdio 三方版本及 41 个工具。便携 HTML 独立运行。
2. `wirelude_read` 取得修订号。用 `wirelude_plan` 传 `revision` 与 `brief`，先检查 `targetLane`、`parts`、`from`、`to`、`protectedBars` 和 `heldLanes`。面向用户的小节从 1 开始，内部十六分音符步数从 0 开始，终点不含。对同类乐器，用 `@[lane-id]` 前缀指定某一句的轨道。可读轨道名和 ID 取自当前工程。
3. 例如“保留钢琴的主题旋律，第二遍由大提琴回应，鼓不要动”。钢琴轨需要有主题，大提琴独立轨需要有可写音符片段。应答以相邻前段为参考，按和声、音域和主旋律位置选音。给出前几小节能明确指定第二遍的长度。若只写第二遍，对偶数小节的应答指令按后半段处理。
4. 用 `wirelude_music` 的 `director` 传相同原文和修订号。查看 `trials[].evidence.clauses[].signal` 的处理前后 RMS、右减左电平差变化、差分能量和通过状态。单个插槽示例为 `Cello slot 1 wet 35% in bars 3-4`，只适用于独立轨上已启用的插槽。没有映射或不支持的操作应先澄清目标。
5. `evidence.quality` 分开给出主题保留、和弦外音解决、段落活动、可演奏性、混音及本地盲听统计。浏览器选择记忆需要手动启用。独立渲染器取不到个人浏览器的投票和私人音色。最后仍用提案、审阅和保留流程，不自动提交。

## 2.6.2 先核对范围，再听修改

1. 在本地工作站启动后运行 `npm run doctor -- --tools=41`。客户端重连后，用 `wirelude_read` 取得当前 `revision`、时间线和锁。
2. 调用只读工具 `wirelude_plan`，传入 `{"revision":12,"brief":"从第9小节开始不要改动，鼓密一点"}`。把 12 换成当前版本。对于 16 小节工程，检查返回的可改范围为第 1 至 8 小节。乐句、调性和旋律轮廓来自乐谱。无法展开的素材会降低分析覆盖率。
3. 调用 `wirelude_music`，使用相同的 `revision`，把原文放入 `director`。每轮至多渲染三份。检查 `verified.protectedChanges`、`evidence.clauses`、`evidence.comparisons` 和 `report.coverage`。每个子指令的 `focus.seconds` 标记波形变化最大的小节起点。指令、乐句、混音和偏好分独立列出，评分是启发式结果。
4. 选定候选后将其 `edits`、当前 `revision` 和简短的 `label` 交给 `wirelude_propose`。通过 `wirelude_review` 和 `wirelude_keep` 保留选中的改动，或按用户决定接受或放弃整轮。工程版本变化时重新读取和测量。

独立渲染无法读取浏览器私有采样或本地偏好。仅对军鼓加混响这类操作需要独立路由。合并轨无法隔离时，工具会解释原因并停止。演奏层、试听与压力测试的边界见 [2.6.2 指南](2.6.2.md)。

## 2.6.1 指令范围、听评与个人偏好

先检查 `wirelude_read` 中的 revision 和锁。向 `wirelude_music` 传入当前 revision 和 `director`。例如“不要动第 2 小节，鼓密一点”会把受保护区从可编辑区间扣除。“从第 9 小节开始把贝斯降低 3 dB”只改变第 9 小节到结尾的贝斯增益。保护与编辑指令请用逗号分开。纯禁止、矛盾或无法判断的保护范围可能被拒绝。

查看 `plan`、每个候选的 `verified`、`comparedTo`、`report` 和 `scoreChange`。负值表示该候选的技术罚分下降。先核对 `sources` 和 `mask`，缺少测量时不要声称遮蔽为零。`playability` 提示音域、指法、气息及奏法问题，具体演奏者仍需听审。全曲 `shape` 模式可在候选上修复和复测。独立 `feedbackLoop` 最多复测三次，`rounds` 保留放弃的尝试。按当前 revision 提交最终 edits，等待用户审阅。

工作站的偏好统计只在用户开启后保存在该浏览器。独立无头渲染不继承这些偏好。多人或多 Agent 工作时，在同一基线保存各自版本，并在版本树按作者筛选。合并遇到同一步的冲突时先在浏览器选择，再提交草稿。参见 [使用边界](2.6.1.md)。

## 2.6 编曲、复测和实时性能

运行 `npm run doctor` 检查本机服务，更新后重启本地服务并重新连接 MCP。调用 `wirelude_read` 取得当前 `revision` 和锁定信息。以下示例中的 12 换成当前值。

`wirelude_music` 支持分句编曲。结果包含计划和最多三个候选，每项都有测量结果和可提交的 edits。按小节编号输入时第一小节是 1。精确增益调整可能只有一个有效结果。

```json
{"revision":12,"director":"鼓密一点，贝斯降低 3 dB"}
```

全曲编曲可以额外设置 `shape: true`，加入音色、效果和音量曲线。指定小节、声部或保护条件时不会套用全曲处理。

`wirelude_music` 或 `wirelude_improve` 的独立复测模式使用以下参数。

```json
{"revision":12,"feedbackLoop":true}
```

查看 before、可选的 after、restoredHeadroom 和 approved。只有通过复测的修复才带可提交编辑。没有必要改动时保留原版。两个模式都不写入工程。检查当前版本与待审草稿后，再以选定结果的 edits 调用 `wirelude_propose`。私人录音需要持有采样的浏览器主动授权本地分析。

播放期间，`wirelude_performance` 只带 revision 时返回 monitor、ageMs 和正在播放的效果链信息。使用 `{"revision":12,"action":"freeze","lane":"实际轨道ID"}` 请求临时预渲染，用 restore 恢复。请求收到后再查询同一版本的新报告，检查 frozen 和 errorDb。浏览器没有播放时无法验证临时渲染。详见 [2.6 指南](2.6.md)。

## 2.5 接入自检和局部修改

从仓库根目录运行 `npm run dev`，在另一个终端运行 `npm run doctor`。后者启动独立的 stdio 探针，核对工作区版本、服务版本、工具数和关键工具。若客户端只显示 12 个工具，用 `npm run doctor -- --tools=12` 把实际可见数量传给探针。版本不一致时重启服务，客户端列表过旧时重连 MCP。`wirelude_read` 的 `connection` 返回桥接进程和服务的版本，工作站的诊断页会显示最近一次读取。探针无法自动读取另一个客户端缓存的工具列表。

先调用 `wirelude_read`，再用当前的 `revision` 调用 `wirelude_branch`。下面的示例假定当前修订号为 12。

```json
{"revision":12,"author":"Studio","label":"Snare","brief":"贝斯和主旋律都别动，只改最后四小节的军鼓"}
```

检查返回的 `intent`、`feedback` 和 `branches`。指定增益通常只产生一个方案。用 `wirelude_versions` 传入候选的 `id` 和 `merge: true`，先检查 `conflicts`，再将 `edits` 作为草稿提交审阅。遇到未处理草稿，先让创作者决定如何处理。[合奏与游戏配乐](2.5.md)

## 2.3 结构、创作与试听

新版提供 41 个 MCP 工具。启动新版工作站，重连 stdio 客户端，先调用 `wirelude_read` 取得最新 `revision`。下表中的工具都只读。Node 客户端使用相同方法的驼峰拼写，例如 `createVariations(revision, options)`。

| 工具 | 用途 |
| --- | --- |
| `wirelude_analyze_structure` | 乐句重现与移调、持续发声、切分和弦、段落与置信度 |
| `wirelude_check_playability` | 检查时间线上的音域、同弦冲突、换气、弓向与建模过渡 |
| `wirelude_develop_motif` | 用起始乐句回答后半段，可选旋律倒影 |
| `wirelude_reharmonize` | 保留旋律，指定 `allowPitch: true` 后为低音与伴奏生成调内替代方案 |
| `wirelude_orchestrate` | 按音域重配整轨乐器。指定局部范围时仅调整声部进入与力度 |
| `wirelude_generate_transition` | 在选区末尾加入渐强与鼓组填充 |
| `wirelude_create_variations` | 用 `seed`、每小节 `pulses` 和每拍 `resolution` 控制可复现的节奏重音 |
| `wirelude_humanize_performance` | 调整力度和时间线非重拍的微小时差 |

六个创作工具默认返回未试听的 `plans`。指定 `budget` 大于零时返回试听报告与经筛选的 `edits`。用 `only`、`from` 与 `to` 限定范围，锁定、冻结与保护依赖保持不变。查看 `trials`，无改善时允许保留原作。只在准许试听时另调 `wirelude_propose`，由用户审阅。不要将工具的低成本分数当成听众投票。[使用指南与评测](2.3.md)

## 2.1 听觉反馈

2.1 版提供 30 个工具。先调用 `wirelude_read`，使用返回的 `revision`。下面九个新工具都不写工程。

| 工具 | 返回 |
| --- | --- |
| `wirelude_analyze_harmony` | 作者标注、音频与谱面调性、和弦、功能和转调线索 |
| `wirelude_analyze_melody` | 乐句、重复动机、轮廓和跳进 |
| `wirelude_analyze_groove` | 底鼓与贝斯的起音差、重合率、踩镲摇摆和瞬态 |
| `wirelude_analyze_arrangement` | 段落推测、参与声部与逐小节能量 |
| `wirelude_analyze_timbre` | 频段、瞬态、侧向能量和声部证据 |
| `wirelude_analyze_emotion` | 描述性情绪线索及不确定性 |
| `wirelude_critique` | 风险、对应证据、八个角色的建议 |
| `wirelude_improve` | 带预算的独立候选、复测数据与获选编辑，可能为空 |
| `wirelude_compare` | 同一修订号下原版与待审草稿的两份测量、等响度增益和谱面差异 |

需要完整结果时，调用一次 `wirelude_music` 可以避免六次独立分析。其默认候选预算为零。`wirelude_improve` 默认三轮，最多八轮。若要只改某个时间线声部，使用真实 lane ID。区间 `[from, to)` 以绝对十六分音符计，限定范围后只改音符。默认不允许改音高。以下为只读的 [SDK](../sdk/wirelude.mjs) 示例。

```js
import { connect } from './sdk/wirelude.mjs'

const studio = await connect()
try {
  const s = await studio.read()
  const result = await studio.improve(s.revision, {
    goal: 'natural',
    budget: 3,
    budgetMs: 60000,
    from: 0,
    to: 32,
    allowPitch: false,
  })
  console.log(result.critique, result.trials, result.edits)
} finally {
  await studio.close()
}
```

只有用户需要试听且当前无待审草稿时，才用 `wirelude_propose` 提交非空的 `edits`。重新读取修订号后调用 `wirelude_compare`，并用 `wirelude_review` 供用户选择。个人采样与按需实录库需在持有资源的浏览器里开启 **允许 MCP 在本工作区打开期间分析私人采样**。如果启用本机偏好记忆和分享，客户端可另传 `usePreferences: true`。详见[使用与评测指南](2.1.md)。

## 1.0 制作工作区

[时间线与多 Agent 操作说明](production.md)涵盖三方案混音、诊断、分支和局部编辑。并行工作时，每个客户端先用 `wirelude_branch` 保存独立改动。用 `wirelude_versions` 预检合并，只把无冲突的 edits 送进用户的试听草稿。不要用多次 propose 充当并行分支，后一次会覆盖之前的草稿。

## 让 Agent 听到修改结果

使用 [混音检查与复测](feedback.md) 串起读取、渲染、调整、试听和保留。用 `wirelude_read` 拿最新修订号，在 `wirelude_listen` 指定 `passes: 0` 只测量，或用 `propose: true` 把复测通过的调整放入草稿。已有草稿时用 `compare: true, exportPair: true` 渲染两份等响度 WAV，不改工程。

## 试奏室内乐合奏

用 `wirelude_modules` 查询 `{"template":"chamber"}` 或执行 `npm run cli -- template chamber`。返回的接线图使用当前工程已有音符。先检查锁定轨和现有路由，再用 `op: "patch"` 提议整图。仅需修改一个设备时使用 `op: "module"`。内置实录音色可直接由 Agent 渲染。导入个人脉冲响应后，需在浏览器中导出。查看[乐器编号、处理链和验证说明](instruments.md)。

## 只改全局调式

先用 `wirelude_read` 检查工程是否有 Patch。已有接线时可通过 `wirelude_propose` 提议下列操作。用 `wirelude_modules` 查询 `{"kind":"scale"}` 可获取全部调式。传入 `{"template":"harmony"}` 可查看 Scale lab 预设。

```json
[{"op":"harmony","value":{"root":2,"mode":"Dorian"}}]
```

根音 0–11 表示 C 到 B。全局音阶只覆盖支持该功能且未设 `localScale: true` 的模块，工程标题栏中的调名和四轨原始音符独立保留。传入 `{"op":"harmony","value":null}` 可恢复各模块的本地音阶。接线不变时，审阅界面可以单独保留换调，其他改动仍可丢弃。用 `wirelude_review` 返回的实际 ID 提交。

浏览器、Codex、Claude Code 和命令行共用同一份本地工程。第一次可以先试一句「只把铺底的滤波器调暗，留一份草案让我比较」。在网页决定是否保留，也可以在 Agent 会话里继续修改。

## 启动工作站

使用 Node.js 22.12 或更新版本。在 Windows PowerShell 中进入项目根目录，路径含空格时保留引号。首次安装或依赖更新后需要执行 `npm.cmd ci`。

```powershell
Set-Location -LiteralPath '.\WIRELUDE'
node --version
npm.cmd ci
npm.cmd run dev
```

保留这个窗口，打开 [本机工作站](http://127.0.0.1:4317)，点一次播放以启用浏览器声音。另开一个终端，进入同一目录，用下面任一种方式接入。

## 连接 Codex 或 Claude Code

| 客户端 | 项目内配置 | 检查方式 |
| --- | --- | --- |
| Codex | [项目配置](../.codex/config.toml) | 从项目根目录执行 `codex mcp get wirelude --json`。Codex 只在信任项目后加载项目配置。 |
| Claude Code | [项目配置](../.mcp.json) | 执行 `claude mcp get wirelude`。首次进入交互式会话时检查并允许该项目的服务器，在 `/mcp` 中确认连接。 |

项目已包含两个配置文件，无需全局注册。若工具列表尚未更新，从项目根目录重启会话。其他支持 stdio MCP 的客户端可将工作目录设为项目根目录，命令设为 `node`，参数设为 `["--import","tsx","server/mcp.ts"]`。MCP 客户端负责启动该进程。

配置检查通过后，让 Agent 调用 `wirelude_read`，输入 `{"summary":true}`。返回的工程名、速度、锁定轨和修订号应与当前工作站一致。[Codex 配置说明](https://developers.openai.com/codex/mcp)和 [Claude Code 项目作用域说明](https://code.claude.com/docs/en/mcp#project-scope)介绍了各自的信任机制。

网页里的模型输入框是另一条入口。它会调用服务端所在机器已安装、登录的模型 CLI，发送提示词和当前工程给所选模型，可能消耗相应账户的用量。浏览器外的 MCP 工具和下方命令行示例都可独立操作工程。查看 [CLI 检测结果](http://127.0.0.1:4317/api/harnesses) 可确认服务端找到哪些命令。检测结果不代表已经登录。

## 先试听再接受

假设 `wirelude_read` 刚返回 `revision` 为 7。调用 `wirelude_propose` 提交一份候选版本。

```json
{
  "revision": 7,
  "label": "调暗铺底",
  "edits": [{"op": "track", "track": "pad", "set": {"cutoff": 900}}]
}
```

用 `wirelude_playback` 依次发送 `{"command":"original","step":64}` 和 `{"command":"preview","step":64}`，从第 5 小节对齐比较。返回的 `listeners` 只说明有几个网页连接。使用 `{"command":"stop"}` 停止播放。

在网页保留或丢弃草案，也可以让 Agent 调用 `wirelude_accept` 或 `wirelude_reject`。若提案响应里的新修订号为 8，输入就是 `{"revision":8}`。随后的手动编辑会清除旧草案，重复提案会从已提交版本重新生成候选。发生版本冲突时，先重新读取工程并核对最新改动。

## 只留下几项修改

在完整草案出现后调用 `wirelude_review`，它返回最新的 revision、每项变更的 id、说明和前后差异。想听原版和任意组合可以在网页勾选，或者让 Agent 通过 `wirelude_keep` 一次性合并你点名的几项。例如，如果 review 返回的当前修订号为 8 且有下面两项，调用参数如下。

```json
{"revision":8,"ids":["drums:bar:7","bass:cutoff"]}
```

这里的小节索引从零开始，对应第 8 小节鼓点和整条贝斯的截止频率。请用实际读取的 ID，不猜测。未选项会丢弃，可在提交前通过 Share 下载含完整候选的 HTML。MCP 的 preview 播放指令只发给打开的工作站，需先解锁浏览器声音。

## 直接应用

明确要立即生效时，调用 `wirelude_apply`。以下示例假设最新修订号为 9。

```json
{
  "revision": 9,
  "label": "设置铺底调制",
  "edits": [{"op":"track","track":"pad","set":{"lfoTarget":"volume","lfoRate":2,"lfoDepth":0.25}}]
}
```

`wirelude_undo` 和 `wirelude_redo` 都使用操作前最新的修订号。直接应用、撤销和重做都会清除当前候选。锁轨、解锁和整个工程的导入由网页控制。

## 在 PowerShell 中直接操作

下面的脚本会读取修订号并提交上面的试听草案。它会替换已有草案。先在网页检查是否有需要保留的版本。

```powershell
$session = node --import tsx server/cli.ts read | ConvertFrom-Json
$session.project.tracks | Select-Object id,locked,cutoff
$edits = '[{"op":"track","track":"pad","set":{"cutoff":900}}]'
$draft = $edits | node --import tsx server/cli.ts propose $session.revision - "Darker pad" | ConvertFrom-Json
$draft
node --import tsx server/cli.ts playback preview 64
```

满意后执行 `node --import tsx server/cli.ts accept $draft.revision`，或将 `accept` 换成 `reject` 丢弃。将编辑数组保存为 JSON 文件时，可用文件路径代替 `-`。运行 `node --import tsx server/cli.ts --help` 查看所有命令。

修改音符时用绝对十六分音符步数，范围为 0 到 127。每小节 16 步。`replace` 会替换指定轨道从 `from` 开始、在 `to` 之前起音的所有音符。只改踩镲时，也要保留同一区间的底鼓和军鼓。空工程可在同一批操作里对四条轨分别提交 `replace`。完整字段和范围见 [工程类型](../src/types.ts)。

## 模块图与无界面渲染

用 `wirelude_modules` 查询模块。空对象返回清单，传 `{"kind":"oscillator"}` 查看插口、参数上下界及初值。用 `{"template":"tracks"}`、`{"template":"synth"}` 或 `{"template":"band"}` 取得可直接提议的接线图。读取接口 `GET /api/modules` 返回注册表。

带[音色库](sound.md)的模块还会在 MCP 或 CLI 的单模块查询中返回 `presets`。每项含 `name` 和 `set`。先核对工程版本、目标节点与轨道锁，再将所选条目的 `set` 原样放进 `op: "module"` 的提议，`id` 使用已有节点的 ID。预设包含该模块的全部参数。若用户只要改变一个旋钮，仅提交这个参数。

- 新建或修改连线时，先用 `wirelude_read` 取回完整 patch，再提交 `{"op":"patch","value":完整接线图}`。value 为 null 时清除画布并使用原四轨直通。整个图是一项审核决定。图里的音频可以影响锁定轨道听起来的效果，轨道锁只保护原轨数据。
- 只调参数时用 `{"op":"module","id":"voice","set":{"cutoff":980}}`。ID 看当前工程，不能猜。将多次改动放在一个 `wirelude_propose` 批次里，若只改了旋钮，最多 24 个独立改动可以分开审核。更多改动作为一整张图审核。
- 接线对象包含 from、to、port 和可选的 amount。port 对应目标插口，例如 audio、side、events、control 和 @cutoff。模块 id 以字母开头，限 32 字符。每个节点必须带 id、kind、x、y 和 params，未填写的参数按默认值补齐。
- `wirelude_render` 输入 revision 和可选 preview。它用已构建的播放器在断网的无头浏览器里导出 48 kHz WAV，返回文件、时长、峰值、RMS、综合响度、真峰值与声道相关度。默认写入仓库的 artifacts 目录。配置了 WIRELUDE_DATA_DIR 时输出保存在该数据目录的 artifacts 子目录。使用默认主音量 80%，每次最多 20 分钟，不支持当前用户浏览器中的采样、麦克风和已连接的 VST3。外部 MIDI 输出不会录入。离线峰值不能衡量音乐品质。

单个模块的查询结果包含 `taps`。当这个数组非空时，连接可加 `tap` 选择输出。例如 `{"from":"router","tap":"Low","to":"bass","port":"events"}` 与 `{"from":"router","tap":"High","to":"lead","port":"events"}` 能让同一个 noteRouter 给两台合成器分配音区。省略 `tap` 时跟随节点面板的设置。audioMeter 接音频输入时透传原声，接控制输入时发送平滑后的 RMS。

处理已有采样节点时保留 `sample`、`pads` 和 `clips` 中的本地 ID。不要用本机路径或下载链接代替 ID。采样分配保存在工程中，源音频由浏览器保管。可以在浏览器中导出含录音的 HTML。

如下提案将原轨 Lead 音符接到 FM 合成器并混响后输出，会替换原图。先检查工程中是否有需要保留的其他信号。

```json
[
  {
    "op": "patch",
    "value": {
      "bars": 8,
      "beats": 4,
      "nodes": [
        {"id":"leadNotes","kind":"trackNotes","x":20,"y":80,"params":{"track":2}},
        {"id":"voice","kind":"fmSynth","x":280,"y":80,"params":{"level":0.2,"index":1.8}},
        {"id":"room","kind":"freeverb","x":540,"y":80,"params":{"mix":0.22}},
        {"id":"master","kind":"output","x":800,"y":80,"params":{}}
      ],
      "cables": [
        {"from":"leadNotes","to":"voice","port":"events"},
        {"from":"voice","to":"room","port":"audio"},
        {"from":"room","to":"master","port":"audio"}
      ]
    }
  }
]
```

命令行示例使用 PowerShell 读取当前修订并渲染，不提交任何修改。

```powershell
node --import tsx server/cli.ts modules fmSynth
$s = node --import tsx server/cli.ts read | ConvertFrom-Json
node --import tsx server/cli.ts render $s.revision
if ($s.draft) { node --import tsx server/cli.ts render $s.revision preview }
```

## 2.4.0 按段落修改与逐音符审阅

先调用 `wirelude_read` 取得修订号，再调用 `wirelude_analyze_structure` 查看 `music.form`。核对段落标签、出现次数和置信度。创作工具的 `section`、`occurrence`、`firstBar`、`lastBar`、`parts`、`only` 和步数范围取交集。段落次数和首尾小节从 1 开始，首尾都包含。审阅中的 `bar` 仍从 0 开始。

例如，修订号为 12 时可向 `wirelude_create_variations` 传入以下参数。

```json
{ "revision": 12, "section": "chorus", "occurrence": 1, "parts": ["drums"], "preserveMelody": true, "budget": 2 }
```

正预算会渲染候选，对照 `trials[].audible`、安全指标和返回的 `edits`。没有改进时允许返回空集。若只想存版本，可调用 `wirelude_branch`，传入 `revision`、`author`、`label` 和中文或英文 `brief`。这条快捷路径不复测音频。使用 `wirelude_versions` 预检合并冲突，再将确认的编辑交给 `wirelude_propose`。用 `wirelude_review` 的 `{"notes":true}` 展开编曲音符，按本次返回的修订号和 ID 调用 `wirelude_keep`。未选修改会丢弃。[完整示例与限制](2.4.md)

## 2.3.1 片段创作

六个创作工具均可处理 Split 后的正向乐器片段、当前混音和独立分轨。传入时间线的轨道 ID 作为 `only` 数组元素，`from` 和 `to` 使用绝对十六分音符步数。第二遍默认八小节循环对应 `{ "from": 128, "to": 256 }`。重新配和声需显式传入 `allowPitch: true`。

混音或原编曲分轨的局部改动通过 `production` 编辑返回，片段的 `patternNotes` 仅保存被改写声部的完整音符列表。空数组表示静音，缺少的声部继续读取源轨。请使用最新 revision 暂存返回的编辑，避免覆盖其他人的后续修改。普通乐器片段仍优先使用 `region` 编辑。[试听与恢复](2.3.md#edit-one-repeat-in-231)

## 2.0 听感分析

调用 `wirelude_music`，传入最新 revision、可选 goal、budget 和 budgetMs。分析只读，使用 `wirelude_propose` 试听通过复测的 edits。旧连接刷新工具列表后应有 21 个工具。[完整工作流与 SDK](2.0.md)
