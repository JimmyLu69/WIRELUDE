# WIRELUDE 与 Bespoke Synth v1.3.0 模块对照

[查看 60 项专项核验与复现步骤](verification.md)。其中 60 项已覆盖所列核心流程，各项仍有范围限制。

逐项核对 [ModuleFactory](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/ModuleFactory.cpp) 与 [EffectFactory](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/EffectFactory.cpp) 的注册标识，参考[官方手册](https://www.bespokesynth.com/docs/)和[上游功能说明](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/autodoc/module_documentation.json)。[库存快照](inventory.json)包含 204 个常规模块、17 个效果和 30 个隐藏项。隐藏项单列，可能含内部工具和实验功能。

WIRELUDE 目前注册 259 种[图节点](../src/patch.ts)。在 Find module 中搜索表内的代码名，或按给出的菜单路径操作。界面名称与代码名差异较大时两者并列。多项可共享入口，同一任务也可能需要多个节点。表中数量按上游条目统计，不能换算成功能或音质还原率。

## 对接方式

| 上游范围 | 条目 | 节点 | 部分 | 整合 | 外接 | 缺项 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 常规 | 204 | 180 | 0 | 13 | 11 | 0 |
| Effect | 17 | 17 | 0 | 0 | 0 | 0 |
| 隐藏 | 30 | 16 | 0 | 9 | 5 | 0 |
| 合计 | 251 | 213 | 0 | 22 | 16 | 0 |

- **节点**提供所列核心操作。**部分**表示还缺少该操作的关键步骤。即使核心流程已覆盖，算法、调节范围、设备支持和交互方式仍可有差异。未做逐参数对照或等响盲听。
- **整合**通过其他节点、接线或菜单完成部分任务。**外接**依赖浏览器授权、外部设备或单独启动的本机脚本。**缺项**表示没有找到直接实现。
- 音符表情字段只在支持它们的下游生效。采样检测可以使用接入的现场输入或导入的文件。采样素材在浏览器本地保存，普通工程 JSON 仅引用采样。
- 本机版的 [MIDI 入口](../src/MidiHub.tsx)可学习 7 位 CC 和成对的 14 位 CC。参数自动化仅适用于[已声明的调制目标](../src/PatchTools.tsx)。便携 HTML 可回放已保存的脚本事件，不能接通本机 Python、OSC、同步或 VST3 服务。

## 怎样读证据列

链接指向可复查的用例或实现，生成清单时不执行测试。未注明专项用例的行为均待单独验证。所有条目均未据此验证与上游工程、预设、脚本、硬件或音质兼容。

- [注册](../tests/patch.test.ts)检查默认参数、校验与端口，**源码**仅表示查到实现。**图**、**图与 MIDI**检查事件路由、段落或文件往返。
- [事件范围](../tests/events.test.ts)覆盖各节点参数边界、可重复性及输出范围。**事件用例**另有该节点的直接调用，仍只覆盖特定输入。**检测**使用合成信号，**网格**检查格点或时钟，**模拟**使用虚拟消息或端口。
- [效果](../tests/effects-browser.mjs)和[音源与调制](../tests/voices.browser.mjs)在浏览器内渲染测试信号。[音色与效果器专项](verification.md#sound-cases)列出 15 个条目的频谱、脉冲或控制核验，以及哪些测试编译了上游代码。没有用听感评分检验同名算法。
- **脚本**、**录音**链接到专项浏览器测试。**回环**验证本机 UDP，**时钟**涵盖模拟 MIDI 与可选本机 Link 测试，**乐器与效果桥**测试内置正弦乐器与增益。第三方插件、真实硬件及跨机器时延均未验证。

本机功能的安装和验证见[本机脚本及 OSC](native.md)、[外部时钟](sync.md)和[VST3 实时桥](plugin.md)。

## Audio · 32

| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |
| --- | --- | --- | --- | --- |
| `looperrecorder` | Loop overdub<br>`looperRecorder` | 节点 | 按工程拍号保留八小节历史，通过按钮或自动化脉冲在拍点或小节边界提交。支持自由录音、推算 BPM、半速与倍速。可按输入速度重采样本机和选中目标，或按十二平均律吸附并同步项目调名。 每段上限为 96 秒或 470 万帧中较短者。变速通过保存确认，整数 BPM 取整误差由短交叉淡化校正。调名只更新项目标签，不改动其他轨道的音符。未实现硬件灯光。 | [专项 1](verification.md#looperrecorder) |
| `waveformviewer` | Oscilloscope<br>`waveformViewer` | 节点 | 显示实时波形并透传音频，限当前信号窗口。 | [源码](../src/PatchTools.tsx) |
| `effectchain` | Inspector → Effect chain · `gain` · `delay` | 整合 | 在检查器选定音频路径，可插入、重排、旁通、编辑和移除效果器。保留辅助发送、侧链与调制。效果链直接修改接线图，分支需选择路径，反馈和循环录音模块不能作为普通插入效果。 | [重接与保留](../tests/effectChain.test.ts) · [面板与波形](../tests/audioRouter.browser.mjs) |
| `ringmodulator` | `ringModulator` | 节点 | 双极振荡器乘输入，可用音符改变载波频率。 | [效果](../tests/effects-browser.mjs) |
| `looper` | Loop capture<br>`looper` | 节点 | 支持下一轮捕获、正负速率、独立音高、左右拍位、折返切片、加倍长度、烘焙增益、载入和导出 WAV。保存会将录音存入样本库，打包时携带音频。 保存需主动触发。撤销仅保留上次缓存替换，未复刻原生波形拖拽与 Push 触控。 | [专项 2](verification.md#looper) |
| `looperrewriter` | Loop rewrite<br>`looperRewriter` | 节点 | 支持从 Side 或主输入回溯写回，按目标长度、最近小节或自由时长录音。成功写回才开启目标下游的直连 Send。可逐路选择仅写回前、仅写回后、保持原电平并试听。手动切换时全部录音与电平一次提交，自动化脉冲也能在实时和离线渲染中切换。 电平带自动化曲线或 CV 的 Send 不参与切换。跨节点切换可能延迟一个渲染块，电平用 5 毫秒淡变。自动化脉冲只影响运行时。 | [专项 3](verification.md#looperrewriter) |
| `audiorouter` | Audio router · outputs<br>`audioRouter` | 节点 | 立体声输入可切换到 1–99 号输出，支持 0–1000 毫秒交叉淡化、离散自动化和控制信号。未标注的连线使用第 1 路，选中空路或禁用后静音。输出指向图内目标。 | [分路渲染](../tests/audioRouter.browser.mjs) · [端口边界](../tests/effectChain.test.ts) |
| `fftvocoder` | `fftVocoder` | 节点 | 重叠 FFT 窗口传递频谱包络，载波接 Side。未比对频谱分辨率和延迟。 | [效果](../tests/effects-browser.mjs) |
| `freqdelay` | Tuned delay<br>`freqDelay` | 节点 | 按频率或音符设梳状延迟，适合短时共鸣。 | [效果](../tests/effects-browser.mjs) |
| `gain` | `gain` | 节点 | 线性增益，可作为效果前后的电平调整。 | [效果](../tests/effects-browser.mjs) |
| `vocoder` | Channel vocoder<br>`vocoder` | 节点 | 分频带包络调制载波。未接 Side 时使用内部锯齿波。 | [效果](../tests/effects-browser.mjs) |
| `vocodercarrier` | `vocoderCarrier` | 节点 | 接入 Audio 后从首声道取载波，输出接 Vocoder 的 Side。断开时保留内置双振荡器。 载波连接和增益由图控制。 | [专项 4](verification.md#vocodercarrier) |
| `input` | Audio input<br>`input` | 外接 | 浏览器授权后接入麦克风或系统输入。离线渲染不含实时输入，未验证多路声卡。 | [注册](../tests/patch.test.ts) |
| `output` | `output` | 节点 | 支持 Master 和 1–32 声道，按音频设备能力检查范围。立体声导出折回额外总线。 未连接多输出音频接口。 | [专项 5](verification.md#output) |
| `samplergrid` | `samplerGrid` | 节点 | 最多 64 个可独立载入和试听的垫位，支持按键映射及键号与力度分层。未绑定时回退到主文件的等分切片。 | [采样垫](../tests/samplePads.browser.mjs) |
| `lissajous` | Stereo scope<br>`lissajous` | 节点 | 以左右声道绘制实时轨迹，用于观察相位关系。 | [源码](../src/PatchTools.tsx) |
| `stutter` | `stutter` | 节点 | 录取节拍片段并按速率反复回放，随后刷新缓冲。 | [效果](../tests/effects-browser.mjs) |
| `audiometer` | `audioMeter` | 节点 | 显示峰值与均方根电平。接到控制输入时自动输出平滑的均方根值，接音频时透传。 | [音频路由](../tests/taps-browser.mjs) |
| `feedback` | Feedback loop<br>`feedback` | 节点 | Through 和 Return 可分开连线，禁用后停止回送。 采用硬限幅，Chrome 闭环有额外 128 帧延迟。 | [专项 6](verification.md#feedback) |
| `audiosplitter` | 输出分接 · `send` | 整合 | 同一输出可分接多个输入，独立发送电平和声像可另接 send。 | [源码](../src/patchAudio.ts) |
| `splitter` | Stereo split<br>`splitter` | 节点 | 每条线可分别选择左声道、右声道、中或侧，未指定的线跟随模块选择。 | [音频路由](../tests/taps-browser.mjs) |
| `panner` | Stereo panner<br>`panner` | 节点 | 调左右位置，可用单侧短延迟加宽。 | [效果](../tests/effects-browser.mjs) |
| `send` | `send` | 节点 | 控制并行支路电平和声像，干声从源节点另接。 | [注册](../tests/patch.test.ts) |
| `multitapdelay` | `multiTapDelay` | 节点 | 四个抽头分别设时长、电平、反馈和声像。Classic 独立回送，Reference 共用五秒缓存，声像仅作用于反馈。超出正常电平的回送会软限幅，不保存延迟缓存。 | [频响与反馈](../tests/filters.browser.mjs) · [原生对照](../tests/filters-reference.mjs) |
| `inverter` | Polarity invert<br>`inverter` | 节点 | 反转波形极性，用于相消或并联实验。 | [效果](../tests/effects-browser.mjs) |
| `spectrum` | `spectrum` | 节点 | 展示当前输入的实时 FFT 频谱。 | [源码](../src/PatchTools.tsx) |
| `dcoffset` | `dcOffset` | 节点 | 向信号加直流偏置，后级可接 dcRemover。 | [效果](../tests/effects-browser.mjs) |
| `signalclamp` | `signalClamp` | 节点 | 正负方向各设硬限幅边界。 | [效果](../tests/effects-browser.mjs) |
| `waveshaper` | `waveShaper` | 节点 | 内置曲线或受限数学公式，可使用时间、五个控制变量和各声道两次历史输入与输出。不执行任意脚本。 | [公式](../tests/formula-browser.mjs) |
| `eq` | Parametric EQ<br>`eq` | 节点 | 三段钟形滤波器，各有频率、增益和 Q 值。 | [效果](../tests/effects-browser.mjs) |
| `samplecapturer` | Sample recorder<br>`sampleCapturer` | 节点 | 手动录制或按门限自动录制，可设预卷、静音时长、连续等待和单次上限，离开面板即结束等待。 | [阈值录音](../tests/thresholdCapture.browser.mjs) |
| `buffershuffler` | Buffer shuffle<br>`bufferShuffler` | 节点 | 对近期的节拍缓存切片重排，音符可选切片。 | [效果](../tests/effects-browser.mjs) |

## Synth · 12

| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |
| --- | --- | --- | --- | --- |
| `drumplayer` | `drumPlayer` | 节点 | 录音可按键号或力度层选片，也可为最多 64 个垫位单独载入文件。 | [采样垫](../tests/samplePads.browser.mjs) |
| `fmsynth` | `fmSynth` | 节点 | 六种双算子或三算子路由，含联动串联、起始相位、频比微调、力度到调制指数和调制器音高包络。Classic 保留双算子音色，未比对上游预设。 | [调频路由](../tests/fm-browser.mjs) · [联动频谱](../tests/strings.browser.mjs) |
| `karplusstrong` | `karplusStrong` | 节点 | 七种激励方式，含拨弦、短音频激励和连续输入共鸣。可调拨弦位置、亮度、衰减时间、反馈极性与力度响应。保留旧引擎，未验证上游琴弦模型逐样本一致。 | [激励与音准](../tests/strings.browser.mjs) |
| `metronome` | `metronome` | 节点 | 随速度打拍，首拍可重读。 | [音源与调制](../tests/voices.browser.mjs) |
| `oscillator` | `oscillator` | 节点 | 每音可叠一至八个振荡器，含脉宽、波形软化、长短周期交替、硬同步、立体声展开和独立滤波包络。对照五种周期波形，未比较随机噪声或完整音色。 | [频谱与试听](../tests/sound-bank.browser.mjs) · [周期波形对照](../tests/tone-reference.mjs) |
| `beats` | `beats` | 节点 | 片段按时间线适配节拍并在两组之间交叉混合，支持八行和 64 片段。采用变速适配，不保留原音高。 | [多文件渲染](../tests/clips-browser.mjs) · [编辑](../tests/clip-timeline-browser.mjs) |
| `sampler` | `sampler` | 节点 | Sampler 可录制选定的上游输出，去除录音开头未达到阈值的部分，检测根音，独立开关输入监听。支持选区、反向、循环、移调及 ADSR。 一次录一条上游主输出，命名支路需先接 Gain。结束后裁去阈值前的静默，录制期间须保持面板打开。 | [专项 7](verification.md#sampler) |
| `signalgenerator` | `signalGenerator` | 节点 | 连续波发生器，音符可重设频率，支持音频速率的频率调制。 | [音源与调制](../tests/voices.browser.mjs) |
| `drumsynth` | `drumSynth` | 节点 | 四套合成鼓和旧版音色，八个鼓位可独立调波形、音高、噪声、滤波包络和声像。支持踩镲互斥、过采样及固定随机种子。鼓组由 WIRELUDE 独立设计。 | [鼓声与包络](../tests/drums.browser.mjs) · [鼓组切换](../tests/drum-rack.browser.mjs) |
| `sampleplayer` | `samplePlayer` | 节点 | Sample Player 可搜索本机文件夹或用户指定的授权采样目录，试听后导入。支持 4、8、16、32 等分，也可用 Map all 128 keys 按 MIDI 键号直接触发独立提示点。保留相对循环映射、追加录音、拖动波形试听、切片抓取、WAV 导出及本机 OSC 轮盘控制。 远程目录须由用户提供，使用 HTTPS 或本机回环地址，音频与目录同源并允许浏览器读取。没有通用视频网站搜索或下载。OSC 须显式启动本机桥，实时轮盘操作不随离线导出重演。未接实体轮盘。 | [专项 8](verification.md#sampleplayer) |
| `seaofgrain` | `seaOfGrain` | 节点 | 将采样拆为重叠颗粒，可调扫描、密度、散布和音高。 | [音源与调制](../tests/voices.browser.mjs) |
| `samplecanvas` | `sampleCanvas` | 节点 | 多文件时间线支持八行和 64 片段，可拖放、叠加、裁切、倒放、调电平和变速拉伸。 | [多文件渲染](../tests/clips-browser.mjs) · [编辑](../tests/clip-timeline-browser.mjs) |

## Note · 68

| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |
| --- | --- | --- | --- | --- |
| `chorder` | `chorder` | 节点 | 按预设和弦、转位及间距扩展每个输入音高。 | [事件用例](../tests/events.test.ts) |
| `arpeggiator` | `arpeggiator` | 节点 | 只遍历仍在持续的和弦音，支持固定间隔或侧链脉冲。 | [事件用例](../tests/events.test.ts) |
| `portamento` | `portamento` | 节点 | 单音优先规则与前音滑入，结果取决于下游音源的弯音支持。 | [事件用例](../tests/events.test.ts) |
| `scaledetect` | Scale detector<br>`scaleDetect` | 节点 | 可清空历史、选择并向单个网格键盘或整个 Patch 应用候选音阶。八类模块共用根音和调式，允许单独脱离。支持 Agent 单项提议、保留与撤销。 全局音阶作用域是当前 Patch，原始四轨音符和工程标签保持不变。使用十二平均律与内置调式。 | [专项 9](verification.md#scaledetect) |
| `whitekeys` | `whiteKeys` | 节点 | 白键映射到所选音阶的连续级数，忽略黑键。 | [事件用例](../tests/events.test.ts) |
| `notewrap` | Pitch wrap<br>`noteWrap` | 节点 | 按指定间隔折回音域，音高受 MIDI 范围限制。 | [事件范围](../tests/events.test.ts) |
| `noterouter` | `noteRouter` | 节点 | 每条线可分别选主、侧、合并、分界组合或主输入的低区、高区。 | [事件路由](../tests/taps.test.ts) |
| `gridnotedisplayer` | Pitch grid<br>`gridNoteDisplayer` | 节点 | 按所选键盘布局显示同时匹配的所有格位和力度，未连接时提供半音预览。 反馈显示在网页上，未发送特定硬件的灯光协议。 | [专项 10](verification.md#gridnotedisplayer) |
| `velocitysetter` | `velocitySetter` | 节点 | 统一改写力度，可加随机变化。 | [事件范围](../tests/events.test.ts) |
| `noteoctaver` | Octaver<br>`noteOctaver` | 节点 | 按八度移调，可保留原声部。 | [事件范围](../tests/events.test.ts) |
| `capo` | `capo` | 节点 | 以固定半音数平移音高。 | [事件范围](../tests/events.test.ts) |
| `velocitystepsequencer` | Velocity sequence<br>`velocityStepSequencer` | 节点 | 文本填写循环增益，按时间格或音符序号索引。 | [事件范围](../tests/events.test.ts) |
| `sustainpedal` | `sustainPedal` | 节点 | 现场演奏可切换踏板，MIDI CC64 按端口与通道接收。静态音序可按窗口或侧链延长。 现场踏板仅控制支持按住和松键的路径，离线音序使用时值。 | [专项 11](verification.md#sustainpedal) |
| `pitchbender` | Pitch bend<br>`pitchBender` | 节点 | 提供固定音分及 0–48 半音范围的回弹滑杆，原生持续声部可在按住时改变音高。 现场滑杆不写入离线曲线。 | [专项 12](verification.md#pitchbender) |
| `noteflusher` | Flush notes<br>`noteFlusher` | 节点 | Flush now 按路由释放当前持续声部，保留侧链及定长截断，另支持手动模式。 不会向外部 MIDI 设备广播全通道复位。 | [专项 13](verification.md#noteflusher) |
| `midioutput` | `midiOutput` | 外接 | 选定 Web MIDI 输出，发送定时开关音。可按声部选通道，未验证外部合成器或完整 MPE。 | [源码](../src/patchAudio.ts) |
| `notedisplayer` | Note monitor<br>`noteDisplayer` | 节点 | 显示最近事件的音高、门长和力度。 | [源码](../src/events-monitors.ts) |
| `noteduration` | `noteDuration` | 节点 | 设定固定长度、限制长音或按比例伸缩。 | [事件范围](../tests/events.test.ts) |
| `pitchsetter` | Fixed pitch<br>`pitchSetter` | 节点 | 统一到一个键位，保留时值与力度。 | [事件范围](../tests/events.test.ts) |
| `notefilter` | Pitch filter<br>`noteFilter` | 节点 | 按文本列出的音高或音级过滤。 | [事件范围](../tests/events.test.ts) |
| `vibrato` | `vibrato` | 节点 | 写入逐音颤音深度和速率，需要兼容音源。 | [事件范围](../tests/events.test.ts) |
| `modulationvizualizer` | Expression monitor<br>`modulationVisualizer` | 节点 | 显示最多 16 个活动音的表情和声像，按键、端口与通道区分弯音、触后、CC1 与 CC74。 约 55 毫秒刷新一次，无活动音时不显示空闲通道数据。 | [专项 14](verification.md#modulationvizualizer) |
| `pitchdive` | `pitchDive` | 节点 | 从给定偏移量滑向目标音高，依赖音源支持。 | [事件范围](../tests/events.test.ts) |
| `previousnote` | `previousNote` | 节点 | 以先前音高替换当前音高，起点可回绕或留空。 | [事件范围](../tests/events.test.ts) |
| `pressuretovibrato` | `pressureToVibrato` | 节点 | 根据音符压力设置颤音深度。 | [事件范围](../tests/events.test.ts) |
| `modwheeltovibrato` | Wheel to vibrato<br>`modWheelToVibrato` | 节点 | 按调制轮值控制该音的颤音深度。 | [事件用例](../tests/events.test.ts) |
| `pressure` | `pressure` | 节点 | 赋予音符固定压力或使用力度派生值。 | [事件用例](../tests/events.test.ts) |
| `modwheel` | `modWheel` | 节点 | 写入逐音调制值，可随力度缩放。 | [事件范围](../tests/events.test.ts) |
| `pressuretomodwheel` | Pressure to wheel<br>`pressureToModWheel` | 节点 | 将压力映射到音符的调制轮字段。 | [事件用例](../tests/events.test.ts) |
| `modwheeltopressure` | Wheel to pressure<br>`modWheelToPressure` | 节点 | 将调制轮映射到音符的压力字段。 | [事件范围](../tests/events.test.ts) |
| `scaledegree` | `scaleDegree` | 节点 | 对齐所选音阶并按级数上下移动，音阶在节点内设置。 | [事件用例](../tests/events.test.ts) |
| `notedelayer` | Note delay<br>`noteDelayer` | 节点 | 按步数与毫秒移动音符，裁去循环外的部分。 | [事件用例](../tests/events.test.ts) |
| `velocityscaler` | `velocityScaler` | 节点 | 缩放力度并加偏移，非正结果静音。 | [事件范围](../tests/events.test.ts) |
| `notegate` | `noteGate` | 节点 | 手动放行或仅在侧链事件有效时通过。 | [事件用例](../tests/events.test.ts) |
| `notehumanizer` | Humanizer<br>`noteHumanizer` | 节点 | 随机微调起音、门长和力度，起音偏移以毫秒计。 | [事件范围](../tests/events.test.ts) |
| `volcabeatscontrol` | `volcaBeatsControl` | 外接 | 触发时发送所选 Volca Beats 参数的 CC 40–59，需启用设备短消息接收。仅模拟端口。 | [模拟](../tests/events-io.test.ts) |
| `notepanner` | Note pan<br>`notePanner` | 节点 | 给每个音符指定立体声位置，限支持声像的音源。 | [事件范围](../tests/events.test.ts) |
| `pitchpanner` | Pitch pan<br>`pitchPanner` | 节点 | 按音高范围映射声像，交换端点可镜像。 | [事件范围](../tests/events.test.ts) |
| `notepanalternator` | Alternating pan<br>`notePanAlternator` | 节点 | 逐音或逐和弦轮换两个声像位置。 | [事件用例](../tests/events.test.ts) |
| `chorddisplayer` | Chord display<br>`chordDisplayer` | 节点 | 支持转位和弦名、多个候选、指定根音的级数及半音间隔。 识别范围以本地和弦词典为限，未复制原和弦数据库。 | [专项 15](verification.md#chorddisplayer) |
| `notestrummer` | Strummer<br>`noteStrummer` | 节点 | 可按顺序和时间差展开和弦，或播放时在面板上来回拖动拨弦。手动拨弦不写回音符。 | [演奏](../tests/strummer-browser.mjs) |
| `linnstrumentcontrol` | LinnStrument lights<br>`linnstrumentControl` | 外接 | 用 CC 20、21、22 控制格灯，可按音高选列，停止时复位。仅模拟端口。 | [模拟](../tests/events-io.test.ts) |
| `notehocket` | `noteHocket` | 节点 | 根据种子与权重分配声部，两条输出线分别选 A 和 B，即可取得互补音符。 | [事件路由](../tests/taps.test.ts) |
| `noterangefilter` | Range filter<br>`noteRangeFilter` | 节点 | 按音域放行，支持反选。 | [事件范围](../tests/events.test.ts) |
| `notechance` | `noteChance` | 节点 | 按音独立决定是否通过，和弦内可只保留部分音。 | [事件用例](../tests/events.test.ts) |
| `notepanrandom` | Random pan<br>`notePanRandom` | 节点 | 在指定中心和宽度内为各声部随机分配声像。 | [事件范围](../tests/events.test.ts) |
| `notelatch` | `noteLatch` | 节点 | 同键第一次起音后保持，第二次起音时释放。 | [事件用例](../tests/events.test.ts) |
| `notestream` | `noteStream` | 节点 | SVG 实时显示活动及结束的音符、力度与小节线，可调整时间窗口、重新适配音域。 现场历史最多保留 256 个事件。 | [专项 16](verification.md#notestream) |
| `quantizer` | Time quantizer<br>`quantizer` | 节点 | 将起音推向最近、前一或后一格，可调整对齐程度。 | [事件范围](../tests/events.test.ts) |
| `unstablepitch` | Pitch drift<br>`unstablePitch` | 节点 | 以各声部独立的连续插值噪声驱动弯音，保持 MIDI 键号不变，可复现相同种子。 使用独立的插值噪声和控制速率更新，波形不逐样本匹配。 | [专项 17](verification.md#unstablepitch) |
| `unstablemodwheel` | Wheel drift<br>`unstableModWheel` | 节点 | 中心、范围、漂移和噪声参数叠加到原有调制轮，限定为 0 至 1。 使用独立的插值噪声和控制速率更新，波形不逐样本匹配。 | [专项 18](verification.md#unstablemodwheel) |
| `unstablepressure` | Pressure drift<br>`unstablePressure` | 节点 | 中心、范围、漂移和噪声参数驱动持续压力，限定为 0 至 1。 使用独立的插值噪声和控制速率更新，波形不逐样本匹配。 | [专项 19](verification.md#unstablepressure) |
| `chordholder` | `chordHolder` | 节点 | 同时按下的音持续到下一和弦。 | [事件范围](../tests/events.test.ts) |
| `pitchremap` | `pitchRemap` | 节点 | 文本指定源音与目标音，可保留未映射音符。 | [事件用例](../tests/events.test.ts) |
| `transposefrom` | Root shift<br>`transposeFrom` | 节点 | 按源调和目标调转调，可选最近、向上或向下。 | [事件范围](../tests/events.test.ts) |
| `notestepper` | Round robin<br>`noteStepper` | 节点 | 轮流分配至最多 16 路，可选择保持和弦完整。逐线指定第几路输出。 | [事件路由](../tests/taps.test.ts) |
| `notesorter` | Voice selector<br>`noteSorter` | 节点 | 根据音高或力度排列同时音，每条线可取第 1–16 个声部或固定 MIDI 键号。 | [事件路由](../tests/taps.test.ts) |
| `noteratchet` | Ratchet<br>`noteRatchet` | 节点 | 将一次门长细分为连续击打，可加速和衰减。 | [事件用例](../tests/events.test.ts) |
| `mpesmoother` | Expression smoothing<br>`mpeSmoother` | 节点 | 每个声部在起音时建立独立状态，各轴可调整响应、单独关闭平滑。 采用指数平滑，响应曲线与上游不同。 | [专项 20](verification.md#mpesmoother) |
| `midicc` | `midiCC` | 外接 | 每次触发向指定通道发一个控制值。直接使用 Web MIDI 输出，测试只用模拟端口。 | [模拟](../tests/events-io.test.ts) |
| `mpetweaker` | Expression shaper<br>`mpeTweaker` | 节点 | 持续处理三轴输入，支持负缩放反相并限制压力及调制轮范围。 弯音偏置的可调范围扩展到 ±24 半音。压力和调制轮在输出前限制为 0 至 1。 | [专项 21](verification.md#mpetweaker) |
| `noteexpression` | `noteExpression` | 节点 | A–E 五路独立判断音高、力度、时值、位置、序号、弯音、调制轮和压力。支持局部变量、分支、循环和数学函数。Reset all five · MIDI 将五路重置为全通，使用 0–127 力度。Match 和 Reject 取第一路判断及其反选。 使用独立表达式解释器，支持 ExprTk 的部分语法。每路最多 1024 字符、384 个词元和 48 层表达式，每次求值最多 256 次循环检查。原有归一化力度模式可保留。 | [专项 22](verification.md#noteexpression) |
| `notetable` | Pitch table<br>`noteTable` | 节点 | 以连续键号查表，每轮升一个八度。 | [事件用例](../tests/events.test.ts) |
| `velocitytochance` | `velocityToChance` | 节点 | 按力度决定通过概率，可将留下的音恢复为满力度。 | [事件范围](../tests/events.test.ts) |
| `noteecho` | `noteEcho` | 节点 | 生成多次延时音符，可逐次移调和衰减。 | [事件用例](../tests/events.test.ts) |
| `velocitycurve` | `velocityCurve` | 节点 | 使用幂函数和上下限重塑力度。 | [事件用例](../tests/events.test.ts) |
| `rhythmsequencer` | `rhythmSequencer` | 节点 | 用重复的重音模式切分长音，可由侧链定时。 | [事件用例](../tests/events.test.ts) |
| `voicesetter` | Voice index<br>`voiceSetter` | 节点 | 在 0–15 之间固定或循环分配声部编号。能否分声部响应取决于接收方。 | [事件用例](../tests/events.test.ts) |

## Instrument · 20

| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |
| --- | --- | --- | --- | --- |
| `drumsequencer` | `drumSequencer` | 节点 | 按键号分行的鼓机，逐格或拖动编辑击打和力度，也能读写文本或接外部脉冲。 | [序列器](../tests/sequencer-browser.mjs) |
| `gridkeyboard` | `gridKeyboard` | 节点 | 提供十种布局和分区音程栏。可暂按音程、独立锁住和弦音、再次点按取消、保护根音或旁路和声。支持页面触控、上游 MIDI 与录制音序。 和声按键盘内置音阶计算，不控制独立的外部和弦模块。未实现特定硬件灯光。 | [专项 23](verification.md#gridkeyboard) |
| `midicontroller` | MIDI controller<br>`liveKeys` | 外接 | 屏幕键盘与 Web MIDI 收音，参数面板可学习 7 位或成对 14 位 CC。无按设备定制的控制器布局。 | [模拟](../tests/midiHub.test.ts) |
| `polyrhythms` | `polyrhythms` | 节点 | 两个声部各自细分同一周期，更多声部可并联。 | [事件用例](../tests/events.test.ts) |
| `notesinger` | Pitch to notes<br>`noteSinger` | 节点 | Pitch to notes 支持音高跟踪和音阶滤波器组。按工程定音和选定音阶构建最多 40 个带通滤波器，比较四个八度的峰值、抑制弱倍频，显示实时分布，也可把录音分析为可编辑的音符。 采用独立的带通和抽取实现，音高选择为单音，实时读数受浏览器调度影响。离线渲染复用保存的分析结果。 | [专项 24](verification.md#notesinger) |
| `fouronthefloor` | `fourOnTheFloor` | 节点 | 每拍或隔拍生成指定键位的鼓点，需与鼓音源匹配。 | [事件范围](../tests/events.test.ts) |
| `notesequencer` | `noteSequencer` | 节点 | 文本步进支持和弦、重复、休止与力度，可由外部脉冲推进。 | [事件用例](../tests/events.test.ts) |
| `slidersequencer` | `sliderSequencer` | 节点 | 可拖动编辑周期内的时间和力度，支持键号、整体偏移及时间扭曲。与文本双向同步。 | [序列器](../tests/sequencer-browser.mjs) |
| `notecanvas` | `noteGrid` | 整合 | 循环音符网格可编辑时值、力度并导入或导出 MIDI。键位和时间按视窗编辑。 | [图与 MIDI](../tests/patch.test.ts) |
| `circlesequencer` | `circleSequencer` | 节点 | 四个同心圆可点选和拖动，分别设置休止、偏移和节数。 每环最多 64 步。 | [专项 25](verification.md#circlesequencer) |
| `randomnote` | `randomNote` | 节点 | 在限定音域按时钟抽取音高，可外接脉冲。 | [事件范围](../tests/events.test.ts) |
| `notecreator` | `noteCreator` | 节点 | 按位置或输入脉冲发音，也能在播放时点击 Play note 立即触发。 | [事件路由](../tests/taps.test.ts) |
| `notechain` | `noteChain` | 节点 | 给输入音符追加后续音符。线可选 Input 或 Next 单独传递原音或后续触发。 | [事件路由](../tests/taps.test.ts) |
| `keyboarddisplay` | MIDI controller<br>`liveKeys` | 整合 | 屏幕琴键可点击演奏，按音级查看经过的音符另用 gridNoteDisplayer。 | [模拟](../tests/midiHub.test.ts) |
| `notelooper` | `noteLooper` | 节点 | 从连线或面板采集按键至松键，支持叠录、擦除、按音高静音和四个版本。 以音符事件和工程步长存储。 | [专项 26](verification.md#notelooper) |
| `playsequencer` | `playSequencer` | 节点 | 滚动钢琴卷帘可量化、覆盖、调力度、静音及删除。 以工程节拍为时基。 | [专项 27](verification.md#playsequencer) |
| `notecounter` | `noteCounter` | 节点 | 按时钟和指定间隔推进音高，响应受支持的脉冲标记。 | [事件用例](../tests/events.test.ts) |
| `m185sequencer` | Stage sequencer<br>`m185Sequencer` | 节点 | 八段面板支持音高、0–8 拍、四种门控与外部时钟。 上游比较使用模拟脉冲时钟。 | [专项 28](verification.md#m185sequencer) |
| `dotsequencer` | `dotSequencer` | 节点 | 在 8×8 网格放置可调力度与门长的音符，可翻页、反向。 | [网格](../tests/events-pads.test.ts) |
| `euclideansequencer` | `euclideanSequencer` | 节点 | 按步数和击打数均匀分布并旋转节奏，不含圆形交互视图。 | [事件用例](../tests/events.test.ts) |

## Other · 26

| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |
| --- | --- | --- | --- | --- |
| `snapshots` | Patches → Blend snapshots | 整合 | 在浏览器中保存和加载接线图，也可混合两个快照或当前图与快照。仅修改编号与类型一致的模块，离散选项在中点切换。保留接线、采样、已自动化或接线控制的参数。 | [快照插值](../tests/presets.test.ts) · [混合操作](../tests/presets.browser.mjs) |
| `timerdisplay` | `timerDisplay` | 节点 | 显示循环内时间、剩余时长和位置，或切换到页面打开后持续计时的会话时钟。 | [源码](../src/PatchView.tsx) |
| `comment` | `comment` | 节点 | 给图中区域添加可编辑说明。 | [源码](../src/PatchView.tsx) |
| `label` | `label` | 节点 | 在画布上放置文本标记。 | [源码](../src/PatchView.tsx) |
| `eventcanvas` | `eventCanvas` | 节点 | 按目标和参数写入、吸附、录制或删除控制事件。事件轨与音频轨共用传输位置。 每节点最多 512 个控制事件。 | [专项 29](verification.md#eventcanvas) |
| `selector` | `selector` | 节点 | 支持手动选择和音高取模，可控制模块启用及 0–1 参数。 即时改变参数需目标支持实时更新。 | [专项 30](verification.md#selector) |
| `groupcontrol` | `groupControl` | 节点 | 可成组操作模块开关和 0–1 控件。 外部设备和原生插件仍需手动接入。 | [专项 31](verification.md#groupcontrol) |
| `prefab` | Save selection / Load prefab | 整合 | 保存选中模块与内部连线，导入本项目 JSON 子图。没有嵌套容器或原生预制件兼容性。 | [源码](../src/PatchView.tsx) |
| `radiosequencer` | `radioSequencer` | 节点 | 用 A–H 字母安排最多八路脉冲，每条线独立指定通路。 | [事件路由](../tests/taps.test.ts) |
| `oscoutput` | native.py osc-watch | 外接 | 本机 Python 脚本发送或镜像数值。仅回环 UDP 单消息，不支持图内任意事件或时间戳包。 | [回环](../tests/native_test.py) |
| `push2control` | Push 2 pads<br>`push2Control` | 外接 | Push 2 User Port 的 8×8 音垫输入与灯色反馈，只在面板打开时工作。无设备屏幕控制，未接真机。 | [模拟](../tests/events-pads.test.ts) |
| `script` | Python script<br>`script` | 节点 | 本机工作室在独立 Pyodide Worker 中执行整段代码或选区。Run + listen 接收音符、脉冲、网格、滑杆和 MIDI 回调。脚本可查询拍号、音阶和调音，分发至主输出及四路附加端口，安排延迟调用，编辑网格、音符画布和音序器。实时编辑可选择保留，已存结果可离线回放。 提供所列 Python 接口子集，无法保证任意上游脚本可直接运行。每次编译最多 4096 个音符事件和 512 个控制事件。实时回调受浏览器调度影响，单文件版仅回放已保存的结果。 | [专项 32](verification.md#script) |
| `scriptstatus` | Script monitor<br>`scriptStatus` | 节点 | 监视选定脚本的变量，支持手动脉冲与重置运行环境。 最多显示 128 个名字，单个值展示最多 240 字符。 | [专项 33](verification.md#scriptstatus) |
| `grid` | `grid` | 节点 | 支持 grid(id) 读写、清除、力度和网格按键回调，可与音符事件一并写回。 持久化网格修改需要执行脚本，未验证外置网格灯。 | [专项 34](verification.md#grid) |
| `globalcontrols` | 画布与全局工具栏 | 整合 | 画布平移、缩放、小地图、九个位置书签与播放控制。没有专用 MIDI 导航映射。 | [源码](../src/PatchView.tsx) |
| `valuestream` | `valueStream` | 节点 | 显示控制输出的动态轨迹，控制信号可继续下传。 | [源码](../src/PatchTools.tsx) |
| `loopergranulator` | 颗粒化循环 · `looper` · `granulator` | 整合 | 将 Looper 音频送入实时颗粒效果。只能读颗粒效果自己的近期音频缓存。 | [源码](../src/effects.ts) |
| `samplebrowser` | Sample Player → Sample library · `samplePlayer` | 整合 | 在 Sample Player 打开本机目录或连接获授权的采样目录，按名称、文件夹和标签筛选，先试听再导入本地采样库。每份目录最多 4096 条，单个采样不超过 64 MiB。浏览器只读取用户选择的目录或地址。 | [目录与试听](../tests/sample-catalog.browser.mjs) · [搜索与来源](../tests/sample-catalog.test.ts) |
| `multitrackrecorder` | Multitrack recorder | 整合 | 最多选八路模块输出，主限幅前同步录音或离线分轨，导出 PCM 16 WAV 或 ZIP。离线不含实时输入。 | [录音](../tests/recorder.browser.mjs) |
| `notetoggle` | `noteToggle` | 节点 | 合并重叠门控，实时演奏统计当前按键数，另保留原有切换模式。 实时开关作用于当前工作站图。 | [专项 35](verification.md#notetoggle) |
| `abletonlink` | sync.py link | 外接 | Python 与可选 aalink 跟随拍位、速度及可选启停。测试限本机引擎，未验证 Live 对端或局域网漂移。 | [时钟](../tests/sync_test.py) |
| `clockin` | sync.py midi | 外接 | 可选 python-rtmidi 读取 MIDI Clock、启停和定位，网页需启用 External sync。未实测设备抖动。 | [时钟](../tests/sync_test.py) |
| `clockout` | sync.py master | 外接 | 脚本主时钟每四分音符发 24 个脉冲。网页播放键不能反向指挥设备，仅模拟输出。 | [时钟](../tests/sync_test.py) |
| `songbuilder` | `songBuilder` | 节点 | A–Z 场景支持捕捉、覆盖、复制、命名和删除，按段长重复或停止。离散音源状态按音频时钟切换。 每节点最多 32 种额外离散状态。实时输入、外接插件和录音缓存不做并行场景复制。 | [专项 36](verification.md#songbuilder) |
| `timelinecontrol` | Patch timeline | 整合 | 单击标尺跳转，Shift 拖选循环区，双击清除。循环选区仅用于试听。 | [源码](../src/PatchView.tsx) |
| `savestateloader` | Project menu → Project slots | 整合 | 工程菜单提供八个浏览器本地槽位，支持保存、加载、二次确认覆盖或删除。加载可撤销，采样单独保存在本地库。仅支持 WIRELUDE 工程。 | [存档操作](../tests/presets.browser.mjs) |

## Modulator · 31

| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |
| --- | --- | --- | --- | --- |
| `vinylcontrol` | `vinylControl` | 节点 | DVS 模式在音频线程跟踪双声道的过零顺序，稳定后锁定参考转速及方向，输出带正负号的速度比。面板提供输入电平、校准和正转、反转、停转测试，也保留旧相位模式。 只输出相对速度，不解码唱片绝对位置。测试使用合成信号，未接入实体唱盘或控制唱片。可选 xwax 对照略过启动前 3 毫秒及近零速度块，不能推断所有时间码或硬件均兼容。 | [专项 37](verification.md#vinylcontrol) |
| `controlsequencer` | `controlSequencer` | 节点 | 八个步进值随速度同步，可设细分。 | [音源与调制](../tests/voices.browser.mjs) |
| `notetofreq` | Note to Frequency<br>`noteToFreq` | 节点 | 将音高换算成频率后归一化，需配合连线深度还原 Hz。 | [音源与调制](../tests/voices.browser.mjs) |
| `macroslider` | `macroSlider` | 节点 | 双极控制值分接多个目标，每条参数线可设深度。 | [音源与调制](../tests/voices.browser.mjs) |
| `valuesetter` | `valueSetter` | 节点 | 音符触发后保持指定控制值，或在门结束时归零。 | [音源与调制](../tests/voices.browser.mjs) |
| `notetoms` | Note to Period<br>`noteToMs` | 节点 | 输出音高对应周期的归一化值，需按选定量程换算毫秒。 | [音源与调制](../tests/voices.browser.mjs) |
| `curvelooper` | `curveLooper` | 节点 | 支持 129 点绘图、随机化和八步兼容模式，可选 1/4 到 128 小节。 使用线性插值。 | [专项 38](verification.md#curvelooper) |
| `ramper` | `ramper` | 节点 | 播放时从起值扫到终值，后续可用事件输入或面板按钮重新触发。 | [演奏](../tests/strummer-browser.mjs) |
| `envelope` | `envelope` | 节点 | 音符或脉冲触发的力度敏感 ADSR。 | [音源与调制](../tests/voices.browser.mjs) |
| `audiotocv` | `audioToCV` | 节点 | 双极音频可通过增益和偏置驱动支持该速率的参数。 | [音源与调制](../tests/voices.browser.mjs) |
| `add` | `add` | 节点 | 对两个控制信号加偏移后求和。 | [音源与调制](../tests/voices.browser.mjs) |
| `addcentered` | `addCentered` | 节点 | 以第一路为基准，叠加经范围缩放的第二路。 | [音源与调制](../tests/voices.browser.mjs) |
| `subtract` | `subtract` | 节点 | 主控制量减去侧路控制量。 | [音源与调制](../tests/voices.browser.mjs) |
| `pitchtocv` | `pitchToCV` | 节点 | 相对根音与音域输出双极键盘跟踪值。 | [音源与调制](../tests/voices.browser.mjs) |
| `velocitytocv` | `velocityToCV` | 节点 | 保持最近音符的归一化力度。 | [音源与调制](../tests/voices.browser.mjs) |
| `pressuretocv` | `pressureToCV` | 节点 | 跟随逐音压力或实时通道触后，外接设备未实测。 | [音源与调制](../tests/voices.browser.mjs) |
| `modwheeltocv` | `modWheelToCV` | 节点 | 读取音符调制轮字段或实时 CC 1，外接设备未实测。 | [音源与调制](../tests/voices.browser.mjs) |
| `mult` | Multiply<br>`mult` | 节点 | 两路控制量加偏移后相乘。 | [音源与调制](../tests/voices.browser.mjs) |
| `curve` | `curve` | 节点 | 以指数或手绘映射曲线重塑双极控制。 | [音源与调制](../tests/voices.browser.mjs) |
| `smoother` | `smoother` | 节点 | 对控制突变作时间平滑。 | [音源与调制](../tests/voices.browser.mjs) |
| `pitchtospeed` | `pitchToSpeed` | 节点 | 计算相对根音的变速比，按设定上限归一化。 | [音源与调制](../tests/voices.browser.mjs) |
| `leveltocv` | `levelToCV` | 节点 | 整流并以单极点滤波跟踪输入包络。 | [音源与调制](../tests/voices.browser.mjs) |
| `gravity` | `gravity` | 节点 | 以衰减反弹的落球轨迹重复调制。 | [音源与调制](../tests/voices.browser.mjs) |
| `fubble` | `fubble` | 节点 | 记录并循环 XY 手势，一次输出横向、纵向或半径中的一项。 | [音源与调制](../tests/voices.browser.mjs) |
| `expression` | `expression` | 节点 | 内置七种变换或安全数学表达式，支持输入、时间、五个可调制变量与常见数学函数。公式受长度和指令数限制。 | [公式](../tests/formula-browser.mjs) |
| `accum` | Accumulator<br>`accum` | 节点 | 对输入作带泄漏的时间积分。 | [音源与调制](../tests/voices.browser.mjs) |
| `gridsliders` | `gridSliders` | 节点 | 网页 8×8 网格、MIDI 键映射和八个独立控制出口。 未接硬件灯光控制器。 | [专项 39](verification.md#gridsliders) |
| `lfo` | `lfo` | 节点 | 双极低频振荡，可设波形、频率、相位和深度。 | [音源与调制](../tests/voices.browser.mjs) |
| `pitchtovalue` | `pitchToValue` | 节点 | 键号除以 127 后输出，接收端需设置相应量程。 | [音源与调制](../tests/voices.browser.mjs) |
| `controlrecorder` | `controlRecorder` | 整合 | 可手绘并回放控制轨迹。检查器另可实时录制支持自动化的滑杆，保留录制区外的数据。 | [滑杆录制](../tests/automationControl.browser.mjs) |
| `dataprovider` | `dataProvider` | 节点 | 57 项原始度量和三项归一化指标，支持连续或脉冲采样保持。 使用浏览器和本机图的实际数据，内部计数定义与桌面宿主有别。 | [专项 40](verification.md#dataprovider) |

## Pulse · 15

| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |
| --- | --- | --- | --- | --- |
| `pulserouter` | `pulseRouter` | 节点 | 可按线输出两路时钟、合并、交替或主输入的奇偶时间窗。 | [事件路由](../tests/taps.test.ts) |
| `notetopulse` | `noteToPulse` | 节点 | 每个起音触发，可把同时音合为一次脉冲。 | [事件范围](../tests/events.test.ts) |
| `pulser` | `pulser` | 节点 | 内部时钟可设摇摆、重音与脉冲时长。 | [事件范围](../tests/events.test.ts) |
| `pulsesequence` | `pulseSequence` | 节点 | 循环文本强弱模式，可由外部时钟推进。 | [事件范围](../tests/events.test.ts) |
| `pulsechance` | `pulseChance` | 节点 | 随机放行时钟，同时触发共享一次决定。 | [事件范围](../tests/events.test.ts) |
| `pulsedelayer` | Pulse delay<br>`pulseDelayer` | 节点 | 按步偏移时钟，循环边界可回绕或裁切。 | [事件范围](../tests/events.test.ts) |
| `pulsegate` | `pulseGate` | 节点 | 手动或按侧链门放行，支持反相。 | [事件用例](../tests/events.test.ts) |
| `pulsehocket` | `pulseHocket` | 节点 | 按种子和权重分配脉冲，每条线可获取 A 或 B，两路互补。 | [事件路由](../tests/taps.test.ts) |
| `pulsetrain` | `pulseTrain` | 节点 | 每个触发产生一串脉冲，可改变间隔和强度。 | [事件范围](../tests/events.test.ts) |
| `pulsebutton` | Cue pulse<br>`pulseButton` | 节点 | 指定循环内的触发位置，并可在播放时手动触发。 | [事件范围](../tests/events.test.ts) |
| `audiotopulse` | `audioToPulse` | 节点 | Audio to pulse 可监听输入或离线提取脉冲，显示峰值及重新就绪状态。正阈值采用峰值保持与释放门，阈值为零时自动检测起音。 数值对照使用离线单声道信号。实时检测按浏览器分析窗口更新，短脉冲时刻可能偏移。阈值为零的自动检测是本项目扩展。 | [专项 41](verification.md#audiotopulse) |
| `boundstopulse` | `boundsToPulse` | 节点 | 跟踪现场滑杆和自动化，按目标范围归一化，Min 和 Max 可单独接线。 自动化按控制点判定，未对点间插值求穿越时刻。 | [专项 42](verification.md#boundstopulse) |
| `pulseflag` | `pulseFlag` | 节点 | 支持清空、复位、随机、同步、反向、对齐、重复和额外跳步。 随机模式采用可复现的本地种子。 | [专项 43](verification.md#pulseflag) |
| `pulsedisplayer` | Pulse display<br>`pulseDisplayer` | 节点 | 显示时钟序号、位置、强度和方向标记。 | [源码](../src/events-monitors.ts) |
| `pulselimit` | `pulseLimit` | 节点 | 每个窗口只放行前若干脉冲，侧链可重置计数器。 | [事件用例](../tests/events.test.ts) |

## Effect · 17

| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |
| --- | --- | --- | --- | --- |
| `bitcrush` | Bit crusher<br>`bitcrush` | 节点 | 可调 1–24 位和 1–128 帧保持。Reference 按保持周期取样、向零截断并跨块保留计数。Classic 保留四舍五入量化。 | [效果](../tests/effects-browser.mjs) · [传递曲线对照](../tests/tone-reference.mjs) |
| `delay` | `delay` | 节点 | 自由或节拍同步延迟。Reference 提供分数采样插值、直通、重复、反相和输入开关，可让已有反馈继续循环。时间滑变、音色滤波与左右交替为独立处理。 | [动态与回声](../tests/dynamics.browser.mjs) · [原生对照](../tests/dynamics-reference.mjs) |
| `biquad` | `biquad` | 节点 | 八种滤波响应。Reference 使用线性 Q，支持峰值与两种搁架的增益和谐振。低通在 3–4 kHz 渐变至直通，Classic 保留浏览器滤波器。 | [频响与反馈](../tests/filters.browser.mjs) · [原生对照](../tests/filters-reference.mjs) |
| `distortion` | `distortion` | 节点 | Classic 保留四种曲线，Reference 提供七种传递曲线、输入去直流、峰值相关偏移和削波阈值。原生对照关闭了去直流滤波。 | [效果](../tests/effects-browser.mjs) · [传递曲线对照](../tests/tone-reference.mjs) |
| `tremolo` | `tremolo` | 节点 | 使用周期波形调制音量，可调速率和深度。 | [效果](../tests/effects-browser.mjs) |
| `compressor` | `compressor` | 节点 | Reference 按双声道峰值联动，提供驱动、预读、自动补偿及起落时间。另可调软拐点与混合比例。Classic 沿用浏览器压缩器。 | [动态与回声](../tests/dynamics.browser.mjs) · [原生对照](../tests/dynamics-reference.mjs) |
| `noisify` | `noisify` | 节点 | 输入乘以可复现的采样保持噪声。 | [效果](../tests/effects-browser.mjs) |
| `gate` | Noise gate<br>`gate` | 节点 | 双声道联动的包络门，提供阈值、保持和起落时间。 | [效果](../tests/effects-browser.mjs) |
| `muter` | Mute switch<br>`muter` | 节点 | 短渐变开关信号以减少切换爆音。 | [效果](../tests/effects-browser.mjs) |
| `pumper` | `pumper` | 节点 | 按节拍周期压低音量并恢复。外部音频触发需另用 sidechain。 | [效果](../tests/effects-browser.mjs) |
| `granulator` | `granulator` | 节点 | 从最近约两秒输入中取粒并重叠播放。 | [效果](../tests/effects-browser.mjs) |
| `dcremover` | `dcRemover` | 节点 | 10 Hz 高通去除直流偏移。 | [效果](../tests/effects-browser.mjs) |
| `freeverb` | Room reverb<br>`freeverb` | 节点 | Room reverb 保留旧音色。Freeverb 按固定采样点设置八路梳状延迟和四级扩散，直接用房间大小控制反馈。两种模式均支持预延迟、滤波、冻结和带淡变的切换。 对照限定于双声道、附加参数中性且控制值已稳定的情况。冻结测试在单位反馈、零阻尼下比较保持段。平滑过渡、滤波和预延迟是额外处理。 | [专项 44](verification.md#freeverb) |
| `basiceq` | Graphic EQ<br>`basicEq` | 节点 | Reference 为八段固定频率均衡，首段 40 Hz、相邻中心频率相差 2.2 倍，Q 为 0.1，增益 ±12 dB。Classic 保留三段音色调节，独立参量均衡另用 eq。 | [频响与反馈](../tests/filters.browser.mjs) · [原生对照](../tests/filters-reference.mjs) |
| `pitchshift` | Pitch shifter<br>`pitchShift` | 节点 | Spectral 在双声道间共享频谱峰和相位旋转，比例 0.25–4 倍。Legacy 使用两组重叠延迟窗。测量稳态音高、复音、串音和混叠，未验证真实录音的瞬态损失。 | [频谱移调](../tests/pitch-shift.browser.mjs) |
| `butterworth` | `butterworth` | 节点 | 四阶低通或高通。Reference 增加谐振，低通按上游两组极点与半幅通带标定，3–4 kHz 渐变至直通。高通属于扩展，用双精度实现。 | [频响与反馈](../tests/filters.browser.mjs) · [原生对照](../tests/filters-reference.mjs) |
| `gainstage` | `gainStage` | 节点 | 软拐点驱动后调整输出电平。 | [效果](../tests/effects-browser.mjs) |

## 隐藏项（_HIDDEN） · 30

| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |
| --- | --- | --- | --- | --- |
| `autotalent` | Pitch correction<br>`autoTalent` | 节点 | 差分周期检测和双读头移调，支持项目大小调、十二音自选、MIDI 音级锁定、量化振音和可移动的短时频谱包络。 周期估计约覆盖 60–1100 Hz。共振峰采用独立的频谱包络算法，未用真实人声作听感对照。 | [专项 45](verification.md#autotalent) |
| `takerecorder` | Record signal · `sampleCapturer` | 整合 | 可手动录取所选信号，重录后在采样库中选择。未验证原隐藏录音流程。 | [源码](../src/PatchTools.tsx) |
| `loopstorer` | Loop bank<br>`loopStorer` | 节点 | 支持 16 个按需分配的立体声槽位，可存入、调用、切换或重写关联循环。项目保存包含各槽实际波形和长度。 槽位固定为 16 个可选位置。使用独立样本 ID，不能读取上游二进制存档。 | [专项 46](verification.md#loopstorer) |
| `pitchchorus` | `pitchChorus` | 节点 | 五声部按序分配，满员不抢音。默认等增益起落各 100 毫秒，保留原声。可选八声部力度响应。Spectral 共用立体声频谱分析，Legacy 保留原双读头算法。 移调限制在正负两个八度。音符开关按渲染块调度，频谱窗随采样率采用 1024、2048 或 4096 帧，移调声部有处理延迟。未与上游作逐样本对照。 | [专项 47](verification.md#pitchchorus) |
| `combogrid` | `comboGrid` | 外接 | 最多四个 8×8 MIDI 网格横排、竖排或 2×2 组合，须指定设备与地址。未连真机。 | [模拟](../tests/controllers.test.ts) |
| `plugin` | VST3 bridge<br>`plugin` | 外接 | 显式本机配对后可接立体声 VST3 效果或乐器，支持音符和力度。无原生界面，导出需先录回。测试含内置增益、测试振荡器和 Windows x64 自编 VST3 增益插件。 | [乐器与效果桥](../tests/plugin-browser.mjs) |
| `samplefinder` | `sampleFinder` | 节点 | Sample finder 支持波形拖选、局部放大、偏移、反转、调速、1–16 小节适配、按键试听和保存切片。 保存到浏览器采样库的切片取自调速前素材。按小节对齐会同时改变音高。 | [专项 48](verification.md#samplefinder) |
| `producer` | Bar editor<br>`producer` | 节点 | Bar editor 从所选时段及标记的小节数推算 BPM，按键触发保留的小节或连续播放，可跳过指定小节、适配工程速度并保存或导出拼接结果。 按等长小节切分，未实现独立缩放编辑器、逐段滤波或原版文件写回。导出保留原速。 | [专项 49](verification.md#producer) |
| `chaosengine` | Chord progression<br>`chaosEngine` | 节点 | Chord progression 可编辑四个段落，插入、替换或删除和弦，选择三和弦或七和弦、转位、停留时长、固定位置及种子变异。 仅在当前节点内使用四种调式。没有原版歌曲数据库、全局调性切换或吉他指板。 | [专项 50](verification.md#chaosengine) |
| `multiband` | Multiband compressor<br>`multiband` | 节点 | 一至十段立体声联动压缩。四阶分频、相位对齐、对数频点、峰值记忆和上限可控，低中高三组阈值与补偿。 使用每频带独立峰值与压缩比。中间多个频带共用阈值和补偿设置。 | [专项 51](verification.md#multiband) |
| `controllingsong` | Stem leader<br>`controllingSong` | 节点 | Stem leader 同时导入本地歌单 JSON、MIDI 和音频，按顺序分配或新建同组从轨。Song 时钟按速度图驱动游标、音符、节拍器及渲染，支持选歌、顺序或随机切换、逐拍移动起点、偏移、循环、组增益和独立静音。切歌联动接线图音阶，X 保留原调性。旧工程可继续使用 Project 定速模式。 每组 8 首，每首最多 64 小节。MIDI 限格式 0 或 1、按拍计时、30–300 BPM 和 4096 个速度点，仅采用首个拍号与调号。首个有效主控取得时钟。上游该版本的 MidiReader.cpp 注释了读取和定位实现，速度固定返回 120。这里实现了实际变速，没有复刻上游调用处的 200 BPM 上限。 | [专项 52](verification.md#controllingsong) |
| `panicbutton` | Panic · F8 | 整合 | 使用紧急按钮、命令面板或 F8 停播并关闭外部同步，尝试清空当前 MIDI 输出队列，向全部 16 个通道发送 CC 64、120、123 归零。MIDI 测试使用模拟端口，未验证实体设备。 | [模拟 MIDI](../tests/presets.test.ts) · [紧急停止](../tests/presets.browser.mjs) |
| `debugaudiosource` | Test signal<br>`debugAudioSource` | 节点 | Test signal 选择 DC · left only 后输出左声道常量，右声道为零，电平可调。另有正弦、扫频、脉冲和左右交替模式。 默认使用低电平正弦。常量模式需要手动选择，建议只接测量节点。 | [专项 53](verification.md#debugaudiosource) |
| `followingsong` | Stem follower<br>`followingSong` | 节点 | Stem follower 跟随同组第一台启用的 Stem leader，按相同槽位选取录音，可独立调电平、静音和文件起始偏移。 要求录音具有共同的时间起点。文件不足一个指定区间时播完即静音，不单独循环或拉伸补齐。 | [专项 54](verification.md#followingsong) |
| `beatbloks` | Beat blocks<br>`beatBloks` | 节点 | Beat blocks 在本机生成五层分析图，可放大、跨区选择、试听、固定区域和存入采样库。拖入重混后按区域原长播放，支持反向、复制、休止、拖动重排、播放指针和分块触发。旧版数字分片仍按等长格同步。 依据用户指定的小节数和拍号对齐本地起音，用能量变化和四小节间隔估计曲段。未使用上游外部分析服务。最多固定 128 个区域并编排 128 格，超过两分钟与选区原长两者较大值时等比例压缩。 | [专项 55](verification.md#beatbloks) |
| `filterviz` | Filter response · `biquad` · `butterworth` · `eq` · `basicEq` | 整合 | 在双二阶、巴特沃思和两类均衡器面板中查看按 48 kHz 计算的静态频率响应。Reference 曲线含低通直通渐变，不显示外部调制。 | [曲线与实测](../tests/filters.browser.mjs) |
| `freqdomainboilerplate` | Spectral filter<br>`freqDomainBoilerplate` | 节点 | 立体声重叠窗 FFT，包含前置增益、相位、频谱斜率、门限及输出增益。可使用延迟对齐或直通的干声。 独立窗函数和重叠相加方式，频谱路径延迟为 1024 帧。 | [专项 56](verification.md#freqdomainboilerplate) |
| `ffttoadditive` | `fftToAdditive` | 节点 | 提供最多 512 个频点的幅相合成和最多 32 个峰值振荡器两种模式，另有移调、前置增益、相位和干湿控制。 全频点模式采用等价的逆变换叠加正弦分音，未使用原实现的查表振荡器。 | [专项 57](verification.md#ffttoadditive) |
| `slowlayers` | `slowLayers` | 节点 | 四层模式支持一至十二小节的立体声共享循环和各层增益，另保留双读头回声模式。 循环用可调保留比例和限幅约束累加峰值，录音层长度受浏览器缓存上限限制。 | [专项 58](verification.md#slowlayers) |
| `cliplauncher` | `clipLauncher` · `audioClipLauncher` | 节点 | Audio clip launcher 在八个槽中独奏一条本地录音，可设置每槽小节数、音量、切换和停止。已有 Clip launcher 继续处理事件段落，并能添加音频版。 音频与音符入口分离。音频版切换时按工作站当前相位重新起播，未核对上游跳转平滑曲线。 | [专项 59](verification.md#cliplauncher) |
| `kompletekontrol` | Komplete Kontrol · MIDI<br>`kompleteKontrol` | 外接 | 以普通 MIDI 模式的连续八个 CC 旋钮为源，无厂商专有协议或屏幕控制。 | [模拟](../tests/controllers.test.ts) |
| `psmove` | Gamepad / PS Move<br>`psMove` | 外接 | 使用 Gamepad API 的轴、按键或变化速度。PS Move 需要系统驱动暴露兼容手柄，未验证硬件。 | [模拟](../tests/controllers.test.ts) |
| `controltactilefeedback` | Tactile feedback<br>`controlTactileFeedback` | 外接 | 通过支持双马达的手柄接收音符或控制信号触发的震动。依赖浏览器与设备。 | [模拟](../tests/controllers.test.ts) |
| `envelopeeditor` | ADSR 参数 · `envelope` | 整合 | 用 ADSR 参数调节音量或控制包络，缺少通用独立包络编辑窗。 | [源码](../src/voices-cv.ts) |
| `lfocontroller` | 低频调制参数 · `lfo` | 整合 | 在 LFO 节点改参数并连接目标，无独立悬浮控制器。 | [源码](../src/voices-cv.ts) |
| `razor` | Harmonic bank<br>`razor` | 节点 | Harmonic bank 兼容旧工程，分页编辑 320 组正负电平与 ±100 音分。可选手动、八度、质数和间隔筛选、周期反相。三个 Center 参数各自设为 0 保留谐波序号塑形，设为 1–10000 Hz 按固定频率增强或削减。HF roll-off 设定从奈奎斯特频率向下 0–20000 Hz 的线性衰减区间，默认关闭。可冻结的频谱保留 100 帧。 固定频率塑形按起音时的音高计算，持续弯音期间不重新分配分音权重。历史显示声部包络估计的分音峰值。使用浏览器复音波表和正弦振荡器，未与上游二进制做听感或逐样本等价验证。 | [专项 60](verification.md#razor) |
| `midicapturer` | Overdub / Export MIDI · `liveKeys` | 整合 | 将输入演奏录为音符图案并导出 MIDI。没有逐字节 MIDI 流或 SysEx 抓取器。 | [模拟](../tests/midiHub.test.ts) |
| `scriptingreference` | Python scripting reference · `script` | 整合 | Python 面板内可展开函数、上下文与运行限制。接口为本项目定义。 | [源码](../src/PythonModule.tsx) |
| `scriptwarning` | Run Python 提示 · `script` | 整合 | 在脚本面板提示仅运行受信任代码，须用户主动执行。没有独立警告模块。 | [源码](../src/PythonModule.tsx) |
| `multitrackrecordertrack` | 分轨选择与下载 | 整合 | 录音器中的单路选项与分轨下载，无独立轨道节点。 | [录音](../tests/recorder.browser.mjs) |

## 复查与更新

另有以下注册名没有作为对照表的主入口或接线组成项单列。它们不计入上游条目，也不代表独有功能。

`acoustic`、`additive`、`analogTape`、`bandCompressor`、`bus`、`chordFollow`、`chorus`、`convolutionRoom`、`crossfade`、`diatonicChord`、`dynamicEq`、`flanger`、`instrumentBank`、`mastering`、`noise`、`noteScript`、`noteSwing`、`phaser`、`pitchMirror`、`pulseDivider`、`pulseLogic`、`pulseMultiply`、`randomWalk`、`retrograde`、`sampleHold`、`scale`、`sidechain`、`stereoSpace`、`stereoWidth`、`trackIn`、`trackNotes`

在项目根目录执行 `node scripts/parity.mjs`，从本地库存和注册表重建此文件。执行 `node scripts/parity.mjs --check` 只核对内容。若升级上游版本，先审阅[库存提取脚本](../scripts/inventory.mjs)和注册变化，再修改[逐项说明](../scripts/parity.mjs)。生成器检查重复、遗漏、入口、引用和已注册名称。对本轮 11 项还会检查对应源码和测试中的关键语句。行为描述仍需人工复核。
