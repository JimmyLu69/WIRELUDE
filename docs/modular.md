# WIRELUDE 模块化创作指南

## 0.2 版试听

**Scale lab**　打开 Patch，选择 **Patches → Scale lab · Lead + chords**，点 Play。Lead 送入 Scale，Diatonic stack 为每个音加入同调三度和五度，Harmonic bank 合成后通过混响输出。点击空白处或按 Esc，在右侧 Inspector 里改变 Patch scale 和根音。预设替换当前接线，可用 Undo 恢复。Lead 为空时可在 Grid keyboard 上演奏。

![Scale lab 接线与右侧全局音阶面板](scale-lab.png)

**全局调式**　Scale、Scale degree、White keys、Diatonic stack、Grid keyboard、Chord progression、Pitch to notes、AutoTalent 共用 15 种调式。取消模块里的 Follow 可保留它的独立音阶，选择 Local scales 可恢复所有本地设置。音符、原工程的调名标签和已录音频不会被重写。Scale detector 按最近的有效音确定根音，选好候选调式后可以点 Apply to patch，也可以只应用到一台键盘。

**声音转音符**　Pitch to notes 的 Detector 选择 Scale filter bank 后，每个音级可在四个八度内参与检测，最多 40 个频带。当一个八度泛音的峰值不到基频的两倍时保留基频。可从实时音频接线观察，也可用 Analyze audio 分析本地录音。人声以单音为宜。

**Harmonic bank**　选中 harmonics，在频谱面板点 Freeze 查看最近 100 帧的分音峰值估计。按页编辑最多 320 个分音。高于当前 Partials 数量的分音要先启用才会发声。Center 1–3 为 0 时按谐波序号定位，设为正数后按频率定位；HF roll-off 可衰减最高频段。旧工程保留原设置。

**Beat blocks**　导入本地音频并设好小节数及拍号。Sections、Bars、Beats、Tatums、Segments 从大段到起音区块提供五种取样方式。放大波形、拖选、试听，将选区拖入重混序列即可按原长播放，也能固定后多次复用。曲段与起音由本机估算，必要时手动调整边界。

**Loop rewrite**　设置回写目标后，默认在成功写入时将目标直连 Send 打开。可以分别选择 Before only、After only 或 Keep level。带电平自动化或 CV 的 Send 保持独立控制，自动化触发只在播放过程中切换。

**Note expression**　五条规则 A–E 支持独立判断。同一音可以通过多路。例如 `inrange(48,p,72) and vel >= 90` 选择 MIDI 音高 48–72 且力度不低于 90 的音。表达式只读，每条最多 256 个字符、96 个词元。

## 听到第一条信号链

先启动工作站，打开 [Patch](http://127.0.0.1:4317/#modular)。原有四轨编曲保持原声播放。选择 **Enable routing** 开始通过画布播放，或直接选预设。第一次改线或加节点也会启用画布。**Patches → Restore direct playback** 会清除当前画布并恢复编曲直通，可撤销。

**Patches → Modular band · 4 tracks** 用已有鼓、贝斯和主旋律的音符驱动三台独立合成器。铺底使用原轨音频，FM 的调制指数连到低频振荡器，旋律有延迟，铺底有混响。点播放，在 FM Synth 的 Inspector 拖动 Index，或点橙色线编辑 Amount。再次点播放为暂停，方块停止并回到起点。

从空白开始可选 **Patches → Empty patch**。按 / 搜索 Track notes，点选并在右侧选 Lead。再添加 Oscillator，把紫色输出拖到 Oscillator 左侧 events，把绿色音频输出连至 Output。选择连接线后再添加 Delay，就会把延迟插在中间。

## 画布操作

| 操作 | 方式 |
| --- | --- |
| 添加模块 | 搜索后按回车或拖放，右击空白处可就地搜索。拖输出到空白处只显示兼容输入的模块。 |
| 接线 | 从右侧输出拖到左侧输入，或点击起点再点击终点。检查器底部也有 Connect output 菜单。一个输出可以接多条线，同一输入可汇总多路。 |
| 信号 | 绿色为音频，紫色为音符和脉冲，橙色为控制信号。参数端口名以 @ 开头。脉冲接参数时按力度和线的 Amount 产生带门长的控制。 |
| 多路输出 | 点击线后，在 **Source output** 选独立输出。Note router 选 Low 和 High 分音区，Note hocket 与 Pulse hocket 选 A 和 B 分配互补节奏，Stereo split 可分左右声道或中侧声道。Follow module 跟随节点默认设置。 |
| 电平控制 | Audio meter 接音频输入时透传原声，接 @ 参数或控制输入时输出平滑后的均方根值。可用鼓声电平调制贝斯音量，Amount 设负值会在鼓声响起时压低贝斯。 |
| 删除、旁通 | 双击线删除，选中后可按 Delete。节点电源开关可旁通。音源旁通会静音。反馈通路要用 Feedback loop 等带内部缓存的节点，图内直接环路会被拒绝。 |
| 移动与导航 | 拖背景平移，滚轮缩放，0 适配画布。Map 显示小地图。Shift 加数字 1–9 保存视角，单按数字恢复。 |
| 复制和复用 | 按住 Shift 多选，Ctrl+C / Ctrl+V 复制，Ctrl+D 复刻选中模块及内部接线。Patches 允许保存全图快照或局部预设。Load 替换当前图，Add 插入一份副本。 |
| 保存 | 选中模块用 Save 导出组合 JSON，点画布空处的 Load prefab 插入。整个工程用 Ctrl+S。预设架及书签存于浏览器，服务器保存工程和历史。 |

**采样保存在导入它的浏览器中。** 工程 JSON、预设和命令行只拿到采样 ID。跨设备交接带有采样的工程，请用 Share 导出 HTML，并在新设备验证能播放。文件含采样、工程、草案、已保存的脚本和标签，请核对内容后分享。单文件在另一台设备离线打开前无需安装任何依赖。

## 时间和音符

- 画布空白处点一下，右侧可改小节数、拍号、调音、移调和摇摆。模块图为 1–64 小节，每小节 1–12 拍，分母为 2、4、8 或 16。速度为 60–180 BPM，单位是四分音符。曲首第一个十六分音符的 step 是 0。
- 点击时间标尺定位。按住 Shift 拖动可循环试听一段，双击取消选区。选区不是导出范围。长时间演奏请保持标签页在前台，后台节流可能影响事件调度。
- 原 Arrangement 仍是固定四轨、八个 4/4 小节。Track input 读取已混音的轨道音频，长工程中自动重复。Track notes 读取轨道音符，独立于轨道混音。用 Song builder 重排输入区块，A、B、C 依次代表第 1、2、3 段，短横线插入休止。Clip launcher 用场景控制来循环一个片段。
- Note grid、Event canvas 及 MIDI controller 允许逐格编辑和导入 MIDI。导入将合并 MIDI 音符轨并截到当前工程长度。事件节点可导出 MIDI。MIDI 文件接口侧重音符时值与力度，不保留完整控制器消息。
- 在右侧 Automation 选择参数，在图上选时刻和数值，点 Set point 写入线性自动化。也可以输入精确步数和值。选中同一时刻可覆盖或删除。支持调制的参数可由 LFO、包络、控制序列、手势图或数学处理器驱动。滑动调节未映射到 AudioParam 的设置时，松开提交后重建图。
- 播放中打开参数旁的 **○ REC**，拖动滑杆即可写入该参数曲线，松手时一次提交。只改写经过的时间段，保留其他时段和原静态值。每条曲线最多 512 点。完成后再点 **● REC** 退出录入状态。
- Strummer 接入持续和弦后可以手动来回拨弦。选 Manual only 可关闭自动展开。手动演奏可用 Stems 录音。Ramper 可接事件触发，或在面板点击 Restart sweep。

## 合成器与节奏

- FM Synth 的 Routing 默认 Classic，保留已有工程的双算子音色。选 C → B → A 或 B + C → A 可以听到串联与并联调制。其他路由还可分别调整算子相位、三组电平包络和两组音高包络。包络参数在触发新音时读取。
- Wave Shaper 和 Expression 支持 Formula。试试 `tanh(a*x)` 或 `sin(pi*x*a)`，x 是输入，t 是处理器启动后的秒数，a–e 可接调制线。Wave Shaper 还能用 x1、x2、y1、y2 访问该声道的前两次输入和输出。支持受限算术及函数，最多 256 字符和 96 条指令。重建图会复位时间和历史。
- Drum sequencer 横向拖动画鼓点，纵向拖动改力度。Circle sequencer 拖动圆环调整整体相位，点数改变等分数。Slider sequencer 在时间和力度两轴上直接拖动事件。这三个面板和下面的文本共用一份数据。

## 演奏、采样与录音

1. **Patches → Keys + lead → Synth → Reverb** 加载演奏模板。选中 MIDI controller，按 Play 后在屏幕上点键，或用电脑键盘 A W S E D 等演奏。Overdub 可保留实际按住的时长。暂停和关闭输入可停止现场演奏。
2. **Enable Web MIDI** 需要浏览器支持且经用户授权。选择输入或输出，在参数列表学习 CC。7 位使用单控制器，14 位使用 0–31 和 32–63 配对。推子、键盘、压力和弯音的表现取决于设备。Push 2、组合网格和手柄等只在对应检查器主动连接后使用。
3. **Sample finder** 可以导入音频、在波形上拖选区、倒放、按拍变速并另存剪辑。**Beat blocks** 将选区切成小块，点选拼接，Shift 点击倒放该块，0 表示静音。按小节适配时播放速度和音高一起改变。**Sampler** 接音符，**Sample player** 跟随播放启动。
4. **Audio input** 只有明确授权后才能使用。监听前先戴耳机并降低音量，避免回授。顶栏 Stop 或底部 Mic on 可关闭输入。Audio to pulse 和 Pitch to notes 可连接音频做实时分析，也可从导入文件提取事件。实时分析存在延迟，不会自动写入离线图案。
5. **Stems** 可选 1–8 路信号。Record live 录制当前播放的信号，Render loop 离线渲染完整循环。支持逐轨 WAV、整组 ZIP 和存入采样库。一次最多五分钟，实际时长受轨数及内存限制。可先录制再将录音接到 Sample player，避免丢失只存在内存的循环缓存。
6. **Export → Stereo WAV** 输出 48 kHz、16 位、立体声。离线麦克风、外部 MIDI 声音、硬件输入不会被录入 WAV。实时 VST3 节点需先录制并替换，或明确旁通。图的范围为 128 个节点、384 条线，离线立体声导出最多五分钟。

## 多文件工作流

- **Sampler Grid** 和 **Drum Player** 各支持最多 64 个独立垫位。用 Import to pads 批量载入本地文件，或把录音库的一条录音分配给单个垫。点垫试听前先播放，未分配的垫仍从主文件切片。Sampler Grid 选 Key × velocity 后，列对应键号，行对应力度层。
- **Sample Canvas** 和 **Beats** 的时间线支持八行、最多 64 个片段。选素材后点放、跨行拖动、拉伸两端、调整选区、音量和方向。片段的长度以十六分音符为单位，使用变速适配，音高随之变化。跨出工程末尾的部分不播放。Beats 的 A、B 两组交错排列，由 Crossfade 控制。删除全部片段后恢复单文件模式。
- **Sample recorder → Threshold capture** 可在播放时等待信号超过阈值再录音。设定预卷和静音时长，选 Re-arm after each take 可连续收集多段。单批最多 16 段或 90 秒，具体受采样率限制。切走检查器、停止或重建图会取消未完成的录音。若要保存当前录音，请先手动结束。

## 脚本与集成

选择 Python script 节点可查看示例与接口。点击 Run Python 时在浏览器专用工作线程加载本地 Python 运行时，将结果写成图案。工程打开或播放时仅使用保存的事件。只运行信任的脚本。每次限时 30 秒、最多 4096 个事件。独立 HTML 不附带 Python 运行时，仍能回放已编译的事件。

Codex、Claude Code 与其他 MCP 客户端使用[同一组工具](agents.md)。外部模型收到的是工程 JSON 和提示词，含已保存的脚本与文本。内置音频数据不随提示词发出。需要跨应用时钟、OSC 或本机插件时，按[同步](sync.md)、[原生接口](native.md)、[插件](plugin.md)说明单独启动。具体硬件、桌面插件及原版兼容性的限制见[逐项清单](parity.md)。
