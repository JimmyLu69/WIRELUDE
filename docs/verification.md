# WIRELUDE · 60 项功能核验

对照 Bespoke Synth v1.3.0 复查首轮标为部分实现的 60 项。其中 60 项已覆盖所列核心流程。[完整清单](parity.md)共 251 项。测试只验证列出的行为，未验证整套音色、界面、API 或工程兼容性。

控制、媒体与现场操作的补充核验包括 [noteexpression](#noteexpression)、[sampleplayer](#sampleplayer)、[script](#script)、[vinylcontrol](#vinylcontrol)、[controllingsong](#controllingsong)。每项都列出对应源码、操作入口、用例和限制。

运行 `npm run test:studio` 复查单测、构建和浏览器行为。完成构建后，也可单独运行本轮浏览器专项。

```sh
node tests/sample-catalog.browser.mjs
node tests/python-script.browser.mjs
node tests/vinyl.browser.mjs
node tests/songClock.browser.mjs
node tests/audioRouter.browser.mjs
node tests/presets.browser.mjs
```

OSC 回环测试另见[本机说明](native.md)。可选源码对照先运行 `node scripts/verify-source.mjs --fetch`，再运行 `npm run test:reference`。核对用的上游源码保存在忽略目录 .wirelude/reference，工作站不加载这些文件。

源码对照核对 62 份文件的指纹及 60 处类注册。[控制对照](../tests/control-reference.mjs)在临时目录编译 6 个方法，比对 M185、Pulse Flag、Grid Sliders 与 Curve Looper，需 C++17 编译器和模拟时钟。[媒体对照](../tests/media-reference.mjs)按原始常量核对 NoteSinger 的频带中心、Q 值与力度，以及脉冲检测、音频切片和测试信号。其余项按标记版本的源码行为设计用例。没有启动完整 Bespoke 桌面宿主、连接实体控制器或进行盲听。

可另行执行 `node tests/vinyl-reference.mjs --fetch`。该[转速对照](../tests/vinyl-reference.mjs)需 C11 编译器和浏览器，临时编译经指纹核对的 xwax 文件，比较 24、44.1、48、96 kHz 的合成立体声信号。有效块的速度比误差须小于 0.000002。关于歌单速度，请参阅同期的 [MidiReader.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/MidiReader.cpp)，该文件未包含在上述指纹清单中。

<a id="sound-cases"></a>

## 音色与效果器专项

0.6 和 0.7 增加实录音色、处理与测量模块。它们用于补齐声音制作流程，单独验证，不计入上游模块数量。

| 上游对照 | WIRELUDE 新增能力 | 复核 |
| --- | --- | --- |
| Sampler、Sample Player | [实录音色](instruments.md)的多层力度、交替演奏、延音与离线导出 | [逐音区解码与渲染](../tests/acoustic.browser.mjs) |
| Distortion、Gain Stage | [磁带、电子管、晶体管](tape.md)的非线性处理与抗混叠 | [过采样频谱](../tests/tape.browser.mjs) |
| Freeverb、Panner | [卷积与立体定位](space.md)，模型和外部脉冲响应 | [反射、耳间延迟和距离衰减](../tests/space.browser.mjs) |
| Compressor、Output | [母带处理](space.md)，电平、响度、预读与峰值控制 | [已知电平的合成信号](../tests/space.browser.mjs) |
| Pitch Shift、Pitch Chorus | [低延迟模式与整链性能](latency.md) | [四种采样率](../tests/pitch-latency.browser.mjs) |
| 听感评测 | [ABX 盲听](listening.md)，工程、实录音色与本地音频 | [盲标、统计和工程不变性](../tests/listening.browser.mjs) |
| Output、Gain Stage | [真峰值保护、平滑切换与过载定位](safety.md) | [监听与离线输出](../tests/safety.browser.mjs) |
| Sampler、Sample Player | [SFZ、SF2、自制音区与踏板](instrument-lab.md) | [导入、打包、重载和演奏](../tests/instrument-lab.browser.mjs) |
| EQ、Compressor、Recorder | [动态均衡、分段压缩、分轨、延迟补偿](mix-tools.md) | [频响与同步](../tests/mix-tools.browser.mjs) |
| VST Plugin | [本机插件桥](mix-tools.md) | [Windows 测试插件往返](../tests/vst3-native.mjs) |
| Agent 反馈 | [混音检查与复测](feedback.md) | [MCP、CLI、离线网页与等响度文件](../tests/feedback.browser.mjs) |

构建后运行 `npm run test:production`、`npm run test:mix`。VST3 测试单独执行。`npm run test:mix` 覆盖其余四项。 新算法与自带录音不属于下表的原生逐样本比较，性能数据不代表声卡往返延迟。

本组在[完整对照表](parity.md)中覆盖 15 项，其中 Freeverb、Pitch Chorus 也属于下列首轮核验。测量使用脉冲、噪声和合成测试信号。逐样本比较只适用于列出的参数组合，不能说明两套工作站的所有音色一致或哪套更悦耳。

| 模块 | 核验内容 | 主要边界 |
| --- | --- | --- |
| 振荡器、失真、位深 | [波形与传递曲线](../tests/tone-reference.mjs)对照五种周期波形、七种失真曲线和五组位深及保持长度。[音色试听](../tests/sound-bank.browser.mjs)另查频谱、音量、预设差异、试听和撤销。 | 波形只比较周期内的选定相位，排除噪声与跳变点。失真对照关闭去直流。浏览器限带、最终混音与主观音色未作原生对照。 |
| 鼓、弦与 FM | [鼓声](../tests/drums.browser.mjs)测量下滑音高、高频能量、互斥、旧工程和 WAV 输出。[弦模型](../tests/strings.browser.mjs)比较七种激励、基频与衰减，并检查联动 FM 边带。[调频路由](../tests/fm-browser.mjs)另查包络、调制和松键。 | 测量 WIRELUDE 自身的合成输出与兼容路径，未做上游逐样本比较。 |
| 移调与和声 | [频谱测试](../tests/pitch-shift.browser.mjs)在 24、44.1、48、96 kHz 检查五组稳态单音的移调误差低于 0.05 音分，并验证复音、声道隔离、越界频率、比例自动化和旧工程。 | 误差上限针对选定的单音探针。复音测的是目标频率能量，未用人声或鼓组作听感盲测。 |
| 压缩与延迟 | [解析测量](../tests/dynamics.browser.mjs)检查峰值联动、起落曲线、预读和延迟回送。[原生对照](../tests/dynamics-reference.mjs)使用 128 帧双声道块，核对四种采样率下的增益变化、延迟、同步、反相和输入开关。 | 对照固定参数下的处理方法，未复现上游完整的调度、图内反馈或滑杆平滑。 |
| 房间混响 | [浏览器测试](../tests/room.browser.mjs)比较新旧模式、预延迟、滤波、冻结与实时切换。[原生对照](../tests/room-reference.mjs)编译 Freeverb 库，对照四档采样率下的 20 组输出。 | 使用双声道。混合量为 1，预延迟和高通为 0，尾音时长为 1.75 秒，音色旋钮为 20 kHz。固定延迟点数在更高采样率下对应更短的时间。 |
| 均衡、滤波与多抽头延迟 | [浏览器测试](../tests/filters.browser.mjs)比较界面频响曲线与脉冲测量，另测自动化、实时回放与反馈。[原生对照](../tests/filters-reference.mjs)在 44.1、48、96 kHz 比较八段均衡、八种二阶响应、四阶低通和四个共享抽头。 | 编译上游滤波类、均衡初始化、延迟抽头和声像方法，使用测试宿主的环形缓存。四阶滤波按双精度计算。过载限幅、高通扩展和不同的块长未纳入原生对照。 |

先构建便携版，再在项目根目录运行浏览器测试。以下清单含旧模式回归用例。

```sh
node tests/sound-bank.browser.mjs
node tests/drums.browser.mjs
node tests/drum-rack.browser.mjs
node tests/strings.browser.mjs
node tests/fm-browser.mjs
node tests/pitch-shift.browser.mjs
node tests/effects-parity.mjs
node tests/room.browser.mjs
node tests/effects-browser.mjs
node tests/dynamics.browser.mjs
node tests/filters.browser.mjs
```

原生对照另需 C++17 编译器与 Chrome。使用 `--fetch` 会联网获取指定版本的源码并校验指纹，编译目录在测试结束后清理。离线可将该参数替换为上游仓库的 `Source` 目录，混响测试则传入 `libs/freeverb`。

```sh
node tests/tone-reference.mjs --fetch
node tests/room-reference.mjs --fetch
node tests/dynamics-reference.mjs --fetch
node tests/filters-reference.mjs --fetch
```

<a id="looperrecorder"></a>

## 1 · looperrecorder · 节点

- [LooperRecorder.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/LooperRecorder.cpp) 持续缓存输入，按最近 1、2、4、8 小节回溯，轮换目标或同时写入多台 Looper。自由定长后可按速度重采样，吸附到最近半音并更新调性。
- Loop overdub `looperRecorder`　按工程拍号保留八小节历史，通过按钮或自动化脉冲在拍点或小节边界提交。支持自由录音、推算 BPM、半速与倍速。可按输入速度重采样本机和选中目标，或按十二平均律吸附并同步项目调名。
- [验证用例](../tests/effects-parity.mjs)　分三段轮写及同写两台，验证自由录音、保存和恢复。120→128 BPM 直接重采样得到 469.33 Hz，吸附后为 127 BPM、F# min→G min、440→466.16 Hz。检查双声道、循环时长、未选中目标和实际保存参数。
- **边界**　每段上限为 96 秒或 470 万帧中较短者。变速通过保存确认，整数 BPM 取整误差由短交叉淡化校正。调名只更新项目标签，不改动其他轨道的音符。未实现硬件灯光。

<a id="looper"></a>

## 2 · looper · 节点

- [Looper.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/Looper.cpp) 按周期捕获、倒放、叠加、消减、位移和切片，可交换、复制、合并、撤销、保存并重新载入。
- Loop capture `looper`　支持下一轮捕获、正负速率、独立音高、左右拍位、折返切片、加倍长度、烘焙增益、载入和导出 WAV。保存会将录音存入样本库，打包时携带音频。
- [验证用例](../tests/effects-parity.mjs)　两台实时循环交叉交换、撤销、合并、复制、清空及长度加倍，点击保存后重载并在新上下文以不同采样率重放。
- **边界**　保存需主动触发。撤销仅保留上次缓存替换，未复刻原生波形拖拽与 Push 触控。

<a id="looperrewriter"></a>

## 3 · looperrewriter · 节点

- [Rewriter.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/Rewriter.cpp) 从音频链捕获已处理信号，按最近的循环时段或自由时长覆盖关联 Looper，写回后把它直连的 Send 电平设为 1。
- Loop rewrite `looperRewriter`　支持从 Side 或主输入回溯写回，按目标长度、最近小节或自由时长录音。成功写回才开启目标下游的直连 Send。可逐路选择仅写回前、仅写回后、保持原电平并试听。手动切换时全部录音与电平一次提交，自动化脉冲也能在实时和离线渲染中切换。
- [验证用例](../tests/effects-parity.mjs)　主输入与侧链轮流写入两台循环。真实音频图中量化写回前测得 0.055，直连开启后为 −0.35，保持电平时为 −0.0875。画布控件切换两路监听，验证写回采样、两路电平和链接只触发一次保存。
- **边界**　电平带自动化曲线或 CV 的 Send 不参与切换。跨节点切换可能延迟一个渲染块，电平用 5 毫秒淡变。自动化脉冲只影响运行时。

<a id="vocodercarrier"></a>

## 4 · vocodercarrier · 节点

- [VocoderCarrierInput.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/VocoderCarrierInput.cpp) 将外部载波首声道送入声码器。
- `vocoderCarrier`　接入 Audio 后从首声道取载波，输出接 Vocoder 的 Side。断开时保留内置双振荡器。
- [验证用例](../tests/studio-routing.mjs)　输入左右 0.8 和 −0.2，检查两路都只输出 0.8。
- **边界**　载波连接和增益由图控制。

<a id="output"></a>

## 5 · output · 节点

- [OutputChannel.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/OutputChannel.cpp) 选择一个物理声道或一对相邻声道，限制输出峰值。
- `output`　支持 Master 和 1–32 声道，按音频设备能力检查范围。立体声导出折回额外总线。
- [验证用例](../tests/studio-routing.mjs)　六通道渲染检查第 4、5 路限幅，单声道检查第 3 路，另测双声道导出。
- **边界**　未连接多输出音频接口。

<a id="feedback"></a>

## 6 · feedback · 节点

- [FeedbackModule.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/FeedbackModule.cpp) 保留主路并通过延时和限幅回送上游。
- Feedback loop `feedback`　Through 和 Return 可分开连线，禁用后停止回送。
- [验证用例](../tests/studio-routing.mjs)　冲激返回峰值依次为 0.25、0.125、0.0625，旁路无返回，普通连线成环会拒绝。
- **边界**　采用硬限幅，Chrome 闭环有额外 128 帧延迟。

<a id="sampler"></a>

## 7 · sampler · 节点

- [Sampler.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/Sampler.cpp) 从接入的音频录音，越过阈值后保留采样，可监听输入、估计根音并用音符及包络控制复音回放。
- `sampler`　Sampler 可录制选定的上游输出，去除录音开头未达到阈值的部分，检测根音，独立开关输入监听。支持选区、反向、循环、移调及 ADSR。
- [验证用例](../tests/media-browser.mjs)　用静音信号链录制 330 Hz，检测为 MIDI 64。离线输入去掉开头 0.25 秒静默，另验直通电平、衰减与释音。
- **边界**　一次录一条上游主输出，命名支路需先接 Gain。结束后裁去阈值前的静默，录制期间须保持面板打开。

<a id="sampleplayer"></a>

## 8 · sampleplayer · 节点

- [SamplePlayer.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/SamplePlayer.cpp) 查找和载入素材，按键触发不同播放区间，编辑提示点、速度及松键停播，支持录音、拖动试听、切片和导出。
- `samplePlayer`　Sample Player 可搜索本机文件夹或用户指定的授权采样目录，试听后导入。支持 4、8、16、32 等分，也可用 Map all 128 keys 按 MIDI 键号直接触发独立提示点。保留相对循环映射、追加录音、拖动波形试听、切片抓取、WAV 导出及本机 OSC 轮盘控制。
- [键位](../tests/sample-catalog.test.ts) · [目录](../tests/sample-catalog.browser.mjs) · [门控与轮盘](../tests/media-browser.mjs) · [切片对照](../tests/media-reference.mjs) · [OSC 回环](../tests/native_test.py)　逐键往返检查 128 个提示点的起点、长度、速度和松键开关。模拟目录只请求选中的音频，试听不入库，确认后离线重载 4800 帧测试信号。另测切片、门控与轮盘，四档切片对照共核对 60 段。
- **边界**　远程目录须由用户提供，使用 HTTPS 或本机回环地址，音频与目录同源并允许浏览器读取。没有通用视频网站搜索或下载。OSC 须显式启动本机桥，实时轮盘操作不随离线导出重演。未接实体轮盘。

<a id="scaledetect"></a>

## 9 · scaledetect · 节点

- [ScaleDetect.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/ScaleDetect.cpp) 累积演奏音级，以最近的音为根音，列出兼容音阶并可清空、套用。
- Scale detector `scaleDetect`　可清空历史、选择并向单个网格键盘或整个 Patch 应用候选音阶。八类模块共用根音和调式，允许单独脱离。支持 Agent 单项提议、保留与撤销。
- [验证用例](../tests/performance-browser.mjs)　浏览器按上游最近有效音的逻辑核对根音、音程和候选，实测应用到键盘、应用到整个图和清空。harmony.test.ts 覆盖 15 个调式，server.test.ts 从 MCP 提议再由 CLI 读取确认。
- **边界**　全局音阶作用域是当前 Patch，原始四轨音符和工程标签保持不变。使用十二平均律与内置调式。

<a id="gridnotedisplayer"></a>

## 10 · gridnotedisplayer · 节点

- [LaunchpadNoteDisplayer.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/LaunchpadNoteDisplayer.cpp) 透传音符，将力度及按下、松开状态同步到关联键盘。
- Pitch grid `gridNoteDisplayer`　按所选键盘布局显示同时匹配的所有格位和力度，未连接时提供半音预览。
- [验证用例](../tests/performance-browser.mjs)　检查键号 53 在显示器和所关联键盘上各亮两格。performance.test.ts 另验力度和释放时间。
- **边界**　反馈显示在网页上，未发送特定硬件的灯光协议。

<a id="sustainpedal"></a>

## 11 · sustainpedal · 节点

- [SustainPedal.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/SustainPedal.cpp) 踏板按下时推迟松键，重击同键替换旧声部，抬起时仅释放暂存音。
- `sustainPedal`　现场演奏可切换踏板，MIDI CC64 按端口与通道接收。静态音序可按窗口或侧链延长。
- [验证用例](../tests/performance-browser.mjs)　Chrome 中松键后仍有声部信号，点击释放后峰值为零。performance.test.ts 另测重奏和 MIDI 通道隔离。
- **边界**　现场踏板仅控制支持按住和松键的路径，离线音序使用时值。

<a id="pitchbender"></a>

## 12 · pitchbender · 节点

- [PitchBender.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/PitchBender.cpp) 演奏时对各声部现有弯音叠加可调范围的弯音。
- Pitch bend `pitchBender`　提供固定音分及 0–48 半音范围的回弹滑杆，原生持续声部可在按住时改变音高。
- [验证用例](../tests/performance.test.ts)　验证输入弯音、固定偏移与现场偏移相加，复位后不改变音符。performance-browser.mjs 另验滑杆释放归零。
- **边界**　现场滑杆不写入离线曲线。

<a id="noteflusher"></a>

## 13 · noteflusher · 节点

- [NoteFlusher.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/NoteFlusher.cpp) 按键立即释放经此模块输出的所有活动音符。
- Flush notes `noteFlusher`　Flush now 按路由释放当前持续声部，保留侧链及定长截断，另支持手动模式。
- [验证用例](../tests/performance-browser.mjs)　按住时点击 Flush now，检查音频峰值和活动音数量归零。performance.test.ts 另验重复清除及旁路隔离。
- **边界**　不会向外部 MIDI 设备广播全通道复位。

<a id="modulationvizualizer"></a>

## 14 · modulationvizualizer · 节点

- [ModulationVisualizer.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/ModulationVisualizer.cpp) 显示全局和各声部的弯音、调制轮、压力与声像。
- Expression monitor `modulationVisualizer`　显示最多 16 个活动音的表情和声像，按键、端口与通道区分弯音、触后、CC1 与 CC74。
- [验证用例](../tests/performance.test.ts)　模拟多通道 MIDI、逐键触后及弯音，检查各声部表情。performance-browser.mjs 另验第 4 通道的持续弯音显示。
- **边界**　约 55 毫秒刷新一次，无活动音时不显示空闲通道数据。

<a id="chorddisplayer"></a>

## 15 · chorddisplayer · 节点

- [ChordDisplayer.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/ChordDisplayer.cpp) 识别按住的和弦并选择多种解释、音阶级数和音程标注。
- Chord display `chordDisplayer`　支持转位和弦名、多个候选、指定根音的级数及半音间隔。
- [验证用例](../tests/performance.test.ts)　验证转位、级数与音程，检查同一组音的两种解释。performance-browser.mjs 另验转位名称显示。
- **边界**　识别范围以本地和弦词典为限，未复制原和弦数据库。

<a id="notestream"></a>

## 16 · notestream · 节点

- [NoteStreamDisplay.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/NoteStreamDisplay.cpp) 按滚动时间窗口显示力度、音符起止和小节线，支持重设音域。
- `noteStream`　SVG 实时显示活动及结束的音符、力度与小节线，可调整时间窗口、重新适配音域。
- [验证用例](../tests/performance.test.ts)　验证持续时长、历史上限、结束时清理记录。performance-browser.mjs 另验三个并发音符的图形数量。
- **边界**　现场历史最多保留 256 个事件。

<a id="unstablepitch"></a>

## 17 · unstablepitch · 节点

- [UnstablePitch.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/UnstablePitch.cpp) 为各声部连续叠加由幅度、速度及噪声控制的随机音高漂移。
- Pitch drift `unstablePitch`　以各声部独立的连续插值噪声驱动弯音，保持 MIDI 键号不变，可复现相同种子。
- [验证用例](../tests/performance-browser.mjs)　对比弯音持续变化和固定起音两次离线渲染，后半段波形存在差异。performance.test.ts 另验键号和种子重现。
- **边界**　使用独立的插值噪声和控制速率更新，波形不逐样本匹配。

<a id="unstablemodwheel"></a>

## 18 · unstablemodwheel · 节点

- [UnstableModWheel.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/UnstableModWheel.cpp) 各声部持续叠加可调幅度、速度和噪声的调制轮信号。
- Wheel drift `unstableModWheel`　中心、范围、漂移和噪声参数叠加到原有调制轮，限定为 0 至 1。
- [验证用例](../tests/performance-browser.mjs)　对比调制轮持续变化和固定起音两次离线渲染，后半段波形存在差异。performance.test.ts 另验独立声部及重现性。
- **边界**　使用独立的插值噪声和控制速率更新，波形不逐样本匹配。

<a id="unstablepressure"></a>

## 19 · unstablepressure · 节点

- [UnstablePressure.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/UnstablePressure.cpp) 持续生成每声部的压力扰动，并与输入压力相加。
- Pressure drift `unstablePressure`　中心、范围、漂移和噪声参数驱动持续压力，限定为 0 至 1。
- [验证用例](../tests/performance-browser.mjs)　对比压力持续变化和固定起音两次离线渲染，后半段波形存在差异。performance.test.ts 另验独立声部及重现性。
- **边界**　使用独立的插值噪声和控制速率更新，波形不逐样本匹配。

<a id="mpesmoother"></a>

## 20 · mpesmoother · 节点

- [MPESmoother.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/MPESmoother.cpp) 为声部的弯音、压力及调制轮分别平滑持续变化。
- Expression smoothing `mpeSmoother`　每个声部在起音时建立独立状态，各轴可调整响应、单独关闭平滑。
- [验证用例](../tests/performance.test.ts)　模拟表情阶跃，验证各轴速度、旁路和新声部无串扰。performance-browser.mjs 另验经过平滑器的长音由约 440 Hz 弯至约 880 Hz。
- **边界**　采用指数平滑，响应曲线与上游不同。

<a id="mpetweaker"></a>

## 21 · mpetweaker · 节点

- [MPETweaker.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/MPETweaker.cpp) 分轴设置弯音、压力、调制轮的缩放与偏置。
- Expression shaper `mpeTweaker`　持续处理三轴输入，支持负缩放反相并限制压力及调制轮范围。
- [验证用例](../tests/performance-browser.mjs)　按上游先乘后加手算，弯音、压力和调制轮输入 −1.25、0.75、0.25，经指定缩放与偏置得到 3、0.25、0.625。
- **边界**　弯音偏置的可调范围扩展到 ±24 半音。压力和调制轮在输出前限制为 0 至 1。

<a id="noteexpression"></a>

## 22 · noteexpression · 节点

- [NoteExpressionRouter.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/NoteExpressionRouter.cpp) 按音高和 MIDI 力度分别求值五条规则，同一音符可送往多个匹配的端口，并保留演奏表情。
- `noteExpression`　A–E 五路独立判断音高、力度、时值、位置、序号、弯音、调制轮和压力。支持局部变量、分支、循环和数学函数。Reset all five · MIDI 将五路重置为全通，使用 0–127 力度。Match 和 Reject 取第一路判断及其反选。
- [五路规则](../tests/expression-routing.test.ts)　输入音高 60 和 62，五路分别收到 60、62、60、60、62，第四路保留 0.9 的压力。另测重叠路由、反选、局部状态隔离、惰性条件、for、while 和 repeat，验证无穷循环不能激活端口。
- **边界**　使用独立表达式解释器，支持 ExprTk 的部分语法。每路最多 1024 字符、384 个词元和 48 层表达式，每次求值最多 256 次循环检查。原有归一化力度模式可保留。

<a id="gridkeyboard"></a>

## 23 · gridkeyboard · 节点

- [LaunchpadKeyboard.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/LaunchpadKeyboard.cpp) 网格键盘可切换音程、音阶、和弦、吉他、鼓等布局与分区，并支持保持音符。
- `gridKeyboard`　提供十种布局和分区音程栏。可暂按音程、独立锁住和弦音、再次点按取消、保护根音或旁路和声。支持页面触控、上游 MIDI 与录制音序。
- [验证用例](../tests/performance-browser.mjs)　依据上游源码手算 8×8 网格九组布局和分区的 36 个坐标，逐项核对键号和空格。页面锁住三度，保留根音得到 48、52，取消根音保护后可只发 52。另测模拟 MIDI 松开和录制音序。未运行上游程序。
- **边界**　和声按键盘内置音阶计算，不控制独立的外部和弦模块。未实现特定硬件灯光。

<a id="notesinger"></a>

## 24 · notesinger · 节点

- [NoteSinger.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/NoteSinger.cpp) 从输入声音选择当前主音，按音阶和八度输出音符，音高变化时释放前一个音。
- Pitch to notes `noteSinger`　Pitch to notes 支持音高跟踪和音阶滤波器组。按工程定音和选定音阶构建最多 40 个带通滤波器，比较四个八度的峰值、抑制弱倍频，显示实时分布，也可把录音分析为可编辑的音符。
- [验证用例](../tests/media-browser.mjs)　浏览器输入 330 Hz 后切至 440 Hz，检查 28 个大调频带、升八度后的 MIDI 76 与 81、断开后松键。harmony.test.ts 另测 A4=432 Hz、倍频抑制及静音。 media-reference.mjs 根据上游数值检查 28 个频带的中心音高、Q 值和力度 80。
- **边界**　采用独立的带通和抽取实现，音高选择为单音，实时读数受浏览器调度影响。离线渲染复用保存的分析结果。

<a id="circlesequencer"></a>

## 25 · circlesequencer · 节点

- [CircleSequencer.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/CircleSequencer.cpp) 每圈独立设置音高、步数、相位与力度。
- `circleSequencer`　四个同心圆可点选和拖动，分别设置休止、偏移和节数。
- [验证用例](../tests/session-controls.test.ts)　比较四个不同长度的环产生的六次触发位置、音高与力度。
- **边界**　每环最多 64 步。

<a id="notelooper"></a>

## 26 · notelooper · 节点

- [NoteLooper.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/NoteLooper.cpp) 按演奏时值记录循环，支持擦除和分轨静音。
- `noteLooper`　从连线或面板采集按键至松键，支持叠录、擦除、按音高静音和四个版本。
- [验证用例](../tests/session-controls.test.ts)　模拟时钟与松键，检查时值、四槽保存、覆盖和静音。
- **边界**　以音符事件和工程步长存储。

<a id="playsequencer"></a>

## 27 · playsequencer · 节点

- [PlaySequencer.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/PlaySequencer.cpp) 编辑与录制可循环的音符序列。
- `playSequencer`　滚动钢琴卷帘可量化、覆盖、调力度、静音及删除。
- [验证用例](../tests/session-controls.test.ts)　检查吸附位置、力度、替换范围、静音和重复触发。
- **边界**　以工程节拍为时基。

<a id="m185sequencer"></a>

## 28 · m185sequencer · 节点

- [M185Sequencer.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/M185Sequencer.cpp) 按分段脉冲数进行跳步、重复、保持、休止和复位。
- Stage sequencer `m185Sequencer`　八段面板支持音高、0–8 拍、四种门控与外部时钟。
- [验证用例](../tests/session-controls.test.ts)　单测覆盖复位及四种门控。可选 C++ 对照 24 组程序、1,152 拍及 1,032 次音符起止。
- **边界**　上游比较使用模拟脉冲时钟。

<a id="eventcanvas"></a>

## 29 · eventcanvas · 节点

- [EventCanvas.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/EventCanvas.cpp) 定时修改控制参数，并从操作记录事件。
- `eventCanvas`　按目标和参数写入、吸附、录制或删除控制事件。事件轨与音频轨共用传输位置。
- [验证用例](../tests/session-controls.test.ts)　检查第 4 步改音高和越界拒绝。浏览器另测定时增益与开关。
- **边界**　每节点最多 512 个控制事件。

<a id="selector"></a>

## 30 · selector · 节点

- [Selector.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/Selector.cpp) 按键切换多路控制目标中唯一的活动目标。
- `selector`　支持手动选择和音高取模，可控制模块启用及 0–1 参数。
- [验证用例](../tests/session-controls.test.ts)　三路选择后仅第二路开启，另测激活关闭的音频总线。
- **边界**　即时改变参数需目标支持实时更新。

<a id="groupcontrol"></a>

## 31 · groupcontrol · 节点

- [GroupControl.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/GroupControl.cpp) 一键同时启用或关闭多个控制目标。
- `groupControl`　可成组操作模块开关和 0–1 控件。
- [验证用例](../tests/session-controls.test.ts)　比较布尔参数与启用状态，并渲染全组静音的波形。
- **边界**　外部设备和原生插件仍需手动接入。

<a id="script"></a>

## 32 · script · 节点

- [ScriptModule.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/ScriptModule.cpp) 用 Python 响应演奏和控制事件，安排延时音符、回调与参数变化，读写其他模块。
- Python script `script`　本机工作室在独立 Pyodide Worker 中执行整段代码或选区。Run + listen 接收音符、脉冲、网格、滑杆和 MIDI 回调。脚本可查询拍号、音阶和调音，分发至主输出及四路附加端口，安排延迟调用，编辑网格、音符画布和音序器。实时编辑可选择保留，已存结果可离线回放。
- [Python 回调](../tests/python-script.browser.mjs) · [工作站](../tests/patch-browser.mjs)　用真实 Python Worker 验证 7/8 拍、442 Hz 调音、主路与附加路的音高和时值、三次定时参数写入及四类网格或序列编辑。模拟 MIDI、松键和滑杆回调，检查保留编辑时合并手动修改，重置后释放持续音、撤销待执行调用并保留离线结果。
- **边界**　提供所列 Python 接口子集，无法保证任意上游脚本可直接运行。每次编译最多 4096 个音符事件和 512 个控制事件。实时回调受浏览器调度影响，单文件版仅回放已保存的结果。

<a id="scriptstatus"></a>

## 33 · scriptstatus · 节点

- [ScriptStatus.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/ScriptStatus.cpp) 查看脚本运行状态与作用域。
- Script monitor `scriptStatus`　监视选定脚本的变量，支持手动脉冲与重置运行环境。
- [验证用例](../tests/patch-browser.mjs)　浏览器观察计数从 32 变为 33，检查重置后清空。
- **边界**　最多显示 128 个名字，单个值展示最多 240 字符。

<a id="grid"></a>

## 34 · grid · 节点

- [GridModule.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/GridModule.cpp) 脚本可读写网格并响应按键。
- `grid`　支持 grid(id) 读写、清除、力度和网格按键回调，可与音符事件一并写回。
- [验证用例](../tests/patch-browser.mjs)　脚本在第 2 步写入音高 63、力度 0.75，并核验事务结果。
- **边界**　持久化网格修改需要执行脚本，未验证外置网格灯。

<a id="notetoggle"></a>

## 35 · notetoggle · 节点

- [NoteToggle.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/NoteToggle.cpp) 保持目标打开直至最后一个按住的音释放。
- `noteToggle`　合并重叠门控，实时演奏统计当前按键数，另保留原有切换模式。
- [验证用例](../tests/session-controls.test.ts)　交叠音合并期间不提前关闭，最后释放时才关闭。
- **边界**　实时开关作用于当前工作站图。

<a id="songbuilder"></a>

## 36 · songbuilder · 节点

- [SongBuilder.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/SongBuilder.cpp) 存储并按顺序调用控制场景。
- `songBuilder`　A–Z 场景支持捕捉、覆盖、复制、命名和删除，按段长重复或停止。离散音源状态按音频时钟切换。
- [验证用例](../tests/session-controls.test.ts)　检查调用、重复、停止和未启用场景。另测音频切换时从直流到脉冲再返回直流。
- **边界**　每节点最多 32 种额外离散状态。实时输入、外接插件和录音缓存不做并行场景复制。

<a id="vinylcontrol"></a>

## 37 · vinylcontrol · 节点

- [VinylTempoControl.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/VinylTempoControl.cpp) 从立体声唱盘时间码读取方向和相对转速，校准参考速度，切换控制并识别停转。
- `vinylControl`　DVS 模式在音频线程跟踪双声道的过零顺序，稳定后锁定参考转速及方向，输出带正负号的速度比。面板提供输入电平、校准和正转、反转、停转测试，也保留旧相位模式。
- [调制与校准](../tests/vinyl.browser.mjs) · [锁定](../tests/vinyl.test.ts) · [可选 C 对照](../tests/vinyl-reference.mjs)　以立体声测试信号调制增益，验证 1 倍、1.25 倍和反转时输出 0.2、0.25、−0.2。检查单声道、同相、低幅度与停转保护，另测反向锁定、切回现场输入及离开面板后释放测试源。可选 C 对照按 128 帧比较四档采样率的有效转速。
- **边界**　只输出相对速度，不解码唱片绝对位置。测试使用合成信号，未接入实体唱盘或控制唱片。可选 xwax 对照略过启动前 3 毫秒及近零速度块，不能推断所有时间码或硬件均兼容。

<a id="curvelooper"></a>

## 38 · curvelooper · 节点

- [CurveLooper.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/CurveLooper.cpp) 按节拍循环读取绘制的曲线。
- `curveLooper`　支持 129 点绘图、随机化和八步兼容模式，可选 1/4 到 128 小节。
- [验证用例](../tests/session-controls.test.ts)　检查跨周期插值。可选 C++ 对照 12 档长度共 84 个相位。
- **边界**　使用线性插值。

<a id="gridsliders"></a>

## 39 · gridsliders · 节点

- [GridSliders.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/GridSliders.cpp) 用网格位置操作一组横向或竖向滑杆。
- `gridSliders`　网页 8×8 网格、MIDI 键映射和八个独立控制出口。
- [验证用例](../tests/session-controls.test.ts)　检查端点。可选 C++ 比较横竖方向全部 128 个位置。
- **边界**　未接硬件灯光控制器。

<a id="dataprovider"></a>

## 40 · dataprovider · 节点

- [DataProvider.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/DataProvider.cpp) 提供时钟、设备、日期和工程数据作为调制源。
- `dataProvider`　57 项原始度量和三项归一化指标，支持连续或脉冲采样保持。
- [验证用例](../tests/session-controls.test.ts)　枚举 60 项数值，检查三拍子、日历和采样率，另测浏览器时钟采样与保持。
- **边界**　使用浏览器和本机图的实际数据，内部计数定义与桌面宿主有别。

<a id="audiotopulse"></a>

## 41 · audiotopulse · 节点

- [AudioToPulse.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/AudioToPulse.cpp) 跟踪音频峰值并在包络越过门限时输出脉冲，释放时间控制何时允许下一次触发。
- `audioToPulse`　Audio to pulse 可监听输入或离线提取脉冲，显示峰值及重新就绪状态。正阈值采用峰值保持与释放门，阈值为零时自动检测起音。
- [验证用例](../tests/media-reference.mjs)　从上游读取 1 毫秒起音、10 毫秒峰值半衰期与 0.01 触发边界。在 48 kHz、阈值 0.4、释放 50 毫秒下，向第 0、2808、6000 帧输入三次激励，只有第 0 和 6000 帧触发。
- **边界**　数值对照使用离线单声道信号。实时检测按浏览器分析窗口更新，短脉冲时刻可能偏移。阈值为零的自动检测是本项目扩展。

<a id="boundstopulse"></a>

## 42 · boundstopulse · 节点

- [BoundsToPulse.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/BoundsToPulse.cpp) 滑杆到达上界或下界分别输出脉冲。
- `boundsToPulse`　跟踪现场滑杆和自动化，按目标范围归一化，Min 和 Max 可单独接线。
- [验证用例](../tests/session-controls.test.ts)　检查两种阈值模式、重复停在边界不会连发、两路输出分离。
- **边界**　自动化按控制点判定，未对点间插值求穿越时刻。

<a id="pulseflag"></a>

## 43 · pulseflag · 节点

- [PulseFlag.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/PulseFlag.cpp) 对输入脉冲附加或替换控制标志。
- `pulseFlag`　支持清空、复位、随机、同步、反向、对齐、重复和额外跳步。
- [验证用例](../tests/session-controls.test.ts)　检查组合与覆盖。可选 C++ 验证 84 组标志输入。
- **边界**　随机模式采用可复现的本地种子。

<a id="freeverb"></a>

## 44 · freeverb · 节点

- [FreeverbEffect.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/FreeverbEffect.cpp) 提供算法混响，房间与高频阻尼分别改变衰减，独立调节湿声、干声和立体声宽度。
- Room reverb `freeverb`　Room reverb 保留旧音色。Freeverb 按固定采样点设置八路梳状延迟和四级扩散，直接用房间大小控制反馈。两种模式均支持预延迟、滤波、冻结和带淡变的切换。
- [混响与冻结](../tests/room.browser.mjs) · [原生对照](../tests/room-reference.mjs)　在 44.1、48、96 kHz 检查旧模式尾音能量、新模式首个反射、冻结释放和实时与离线的一致性。另在这三档及 24 kHz 下，编译上游 Freeverb 库，对照脉冲、噪声、立体声宽度和冻结保持，共 20 组。
- **边界**　对照限定于双声道、附加参数中性且控制值已稳定的情况。冻结测试在单位反馈、零阻尼下比较保持段。平滑过渡、滤波和预延迟是额外处理。

<a id="autotalent"></a>

## 45 · autotalent · 节点

- [Autotalent.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/Autotalent.cpp) 把单声部输入向音阶或单一 MIDI 音级校正，提供平滑、移调、音级旋转、LFO 与共振峰控制。
- Pitch correction `autoTalent`　差分周期检测和双读头移调，支持项目大小调、十二音自选、MIDI 音级锁定、量化振音和可移动的短时频谱包络。
- [验证用例](../tests/effects-parity.mjs)　415 Hz 输入由 MIDI 锁定至 440 Hz，自选单音 G 得到 392 Hz，验证量化方波振音与两种共振峰偏移产生不同输出。
- **边界**　周期估计约覆盖 60–1100 Hz。共振峰采用独立的频谱包络算法，未用真实人声作听感对照。

<a id="loopstorer"></a>

## 46 · loopstorer · 节点

- [LoopStorer.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/LoopStorer.cpp) 保存多个关联 Looper 缓存，在即时、按拍或按小节模式下切换和改写选中槽位。
- Loop bank `loopStorer`　支持 16 个按需分配的立体声槽位，可存入、调用、切换或重写关联循环。项目保存包含各槽实际波形和长度。
- [验证用例](../tests/effects-parity.mjs)　关联 Looper 在下一拍从 0.32 切到 −0.4 再恢复。另验证多槽存入、回调与跨浏览器上下文恢复。
- **边界**　槽位固定为 16 个可选位置。使用独立样本 ID，不能读取上游二进制存档。

<a id="pitchchorus"></a>

## 47 · pitchchorus · 节点

- [PitchChorus.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/PitchChorus.cpp) 以 MIDI 60 为原音基准，先用首个空闲声部，五声部满时忽略新音。等增益、100 毫秒起音和松键淡出，允许原声直通。
- `pitchChorus`　五声部按序分配，满员不抢音。默认等增益起落各 100 毫秒，保留原声。可选八声部力度响应。Spectral 共用立体声频谱分析，Legacy 保留原双读头算法。
- [声部分配](../tests/effects-parity.mjs) · [复音移调](../tests/pitch-shift.browser.mjs)　220 Hz 输入加 MIDI 67 和 72 得直通、329.63 Hz 和 440 Hz。六音齐发验证前五音保留、第六音静音和空位复用，测量线性起落与逐音释放。另用双频输入检查三个和声音高、八声部中的最后一音和旧工程回放。
- **边界**　移调限制在正负两个八度。音符开关按渲染块调度，频谱窗随采样率采用 1024、2048 或 4096 帧，移调声部有处理延迟。未与上游作逐样本对照。

<a id="samplefinder"></a>

## 48 · samplefinder · 节点

- [SampleFinder.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/SampleFinder.cpp) 选择采样区间并循环试听，按小节数对齐速度，调整偏移、方向和缩放，写出选区。
- `sampleFinder`　Sample finder 支持波形拖选、局部放大、偏移、反转、调速、1–16 小节适配、按键试听和保存切片。
- [验证用例](../tests/media-browser.mjs)　在分段恒定电平的信号中将偏移设为 250 毫秒，检查第二段电平。反向并对齐一小节后检查下一轮读到第四段，另测小节翻倍及缩放按钮。
- **边界**　保存到浏览器采样库的切片取自调速前素材。按小节对齐会同时改变音高。

<a id="producer"></a>

## 49 · producer · 节点

- [Producer.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/Producer.cpp) 按节拍划分录音，选择范围、估算速度、取舍小节并重新播放或写出素材。
- Bar editor `producer`　Bar editor 从所选时段及标记的小节数推算 BPM，按键触发保留的小节或连续播放，可跳过指定小节、适配工程速度并保存或导出拼接结果。
- [验证用例](../tests/media-browser.mjs)　将一秒测试录音分为四小节，去掉中间两节后结果恰为 24000 帧，后半段与第四节的电平一致。另验界面切换第二小节。
- **边界**　按等长小节切分，未实现独立缩放编辑器、逐段滤波或原版文件写回。导出保留原速。

<a id="chaosengine"></a>

## 50 · chaosengine · 节点

- [ChaosEngine.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/ChaosEngine.cpp) 按歌曲段落组织和弦级数、类型与转位，可推进、保持及随机生成和弦进行。
- Chord progression `chaosEngine`　Chord progression 可编辑四个段落，插入、替换或删除和弦，选择三和弦或七和弦、转位、停留时长、固定位置及种子变异。
- [验证用例](../tests/media.test.ts)　指定第二段和第二个和弦的第一转位，确认两次出现的音高均为 67、59、62。恢复循环后验证首音回到 MIDI 50。
- **边界**　仅在当前节点内使用四种调式。没有原版歌曲数据库、全局调性切换或吉他指板。

<a id="multiband"></a>

## 51 · multiband · 节点

- [MultibandCompressor.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/MultibandCompressor.cpp) 按可选频带数和上下分频点分解信号，通过峰值记忆与单段上限改变动态范围。
- Multiband compressor `multiband`　一至十段立体声联动压缩。四阶分频、相位对齐、对数频点、峰值记忆和上限可控，低中高三组阈值与补偿。
- [验证用例](../tests/effects-parity.mjs)　用 56 Hz 与 7000 Hz 混合输入对比单段、十段和开启上限，确认低频受压而高频保持约 0.08。
- **边界**　使用每频带独立峰值与压缩比。中间多个频带共用阈值和补偿设置。

<a id="controllingsong"></a>

## 52 · controllingsong · 节点

- [ControllingSong.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/ControllingSong.cpp) 切换歌单中的录音和配套分轨，联动共享音阶，通过 MIDI 时间位置接口驱动拍位和速度，让从轨同步播放。
- Stem leader `controllingSong`　Stem leader 同时导入本地歌单 JSON、MIDI 和音频，按顺序分配或新建同组从轨。Song 时钟按速度图驱动游标、音符、节拍器及渲染，支持选歌、顺序或随机切换、逐拍移动起点、偏移、循环、组增益和独立静音。切歌联动接线图音阶，X 保留原调性。旧工程可继续使用 Project 定速模式。
- [音频与切歌](../tests/songClock.browser.mjs) · [速度与拍位](../tests/songClock.test.ts)　合成一小节 120→60→120 BPM，混音和分轨均长 3 秒，双速为 1.5 秒。第 8 步的合成器和编曲轨在 1 秒测得静音，1.5 秒出现信号。主轨静音后仍测得从轨电平 0.025 和 0.05。播放中切歌重置位置并从 D 小调切到降 E 大调。单测另核对不同轨道的速度事件合并、定位反算、节拍器与负偏移。
- **边界**　每组 8 首，每首最多 64 小节。MIDI 限格式 0 或 1、按拍计时、30–300 BPM 和 4096 个速度点，仅采用首个拍号与调号。首个有效主控取得时钟。上游该版本的 MidiReader.cpp 注释了读取和定位实现，速度固定返回 120。这里实现了实际变速，没有复刻上游调用处的 200 BPM 上限。

<a id="debugaudiosource"></a>

## 53 · debugaudiosource · 节点

- [DebugAudioSource.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/DebugAudioSource.cpp) 在启用时向第一个声道连续写入单位常量，便于检查信号通路。
- Test signal `debugAudioSource`　Test signal 选择 DC · left only 后输出左声道常量，右声道为零，电平可调。另有正弦、扫频、脉冲和左右交替模式。
- [验证用例](../tests/media-reference.mjs)　直接从上游读取目标通道 0 和常量 1。将电平设为 1，在浏览器离线渲染 8192 帧并逐样本核对，两声道各有 0 个不匹配样本。
- **边界**　默认使用低电平正弦。常量模式需要手动选择，建议只接测量节点。

<a id="followingsong"></a>

## 54 · followingsong · 节点

- [FollowingSong.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/FollowingSong.cpp) 按主控指定的录音、播放位置、速率与音量同步输出，并单独控制静音。
- Stem follower `followingSong`　Stem follower 跟随同组第一台启用的 Stem leader，按相同槽位选取录音，可独立调电平、静音和文件起始偏移。
- [验证用例](../tests/media-browser.mjs)　对从轨从第二步开始读入合成分段录音，检查对应电平为 0.25。切换到没有当前分轨的槽位，断言整段渲染为零。
- **边界**　要求录音具有共同的时间起点。文件不足一个指定区间时播完即静音，不单独循环或拉伸补齐。

<a id="beatbloks"></a>

## 55 · beatbloks · 节点

- [BeatBloks.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/BeatBloks.cpp) 按曲段、小节、拍、拍内细分和声音片段查看录音。试听和复用区块，在重混波形上插入、移动、删除区块并从指定位置播放。
- Beat blocks `beatBloks`　Beat blocks 在本机生成五层分析图，可放大、跨区选择、试听、固定区域和存入采样库。拖入重混后按区域原长播放，支持反向、复制、休止、拖动重排、播放指针和分块触发。旧版数字分片仍按等长格同步。
- [验证用例](../tests/beat-analysis.browser.mjs)　在 Chrome 从右声道检测八次脉冲并将第二拍对齐到 0.27 秒，验证两段能量区及 16 个半拍。检查 54000 帧混排的左右声道、反转、静音和触发边界。实测跨选、放大、拖放、固定复用、试听及保存 0.48 秒选区。
- **边界**　依据用户指定的小节数和拍号对齐本地起音，用能量变化和四小节间隔估计曲段。未使用上游外部分析服务。最多固定 128 个区域并编排 128 格，超过两分钟与选区原长两者较大值时等比例压缩。

<a id="freqdomainboilerplate"></a>

## 56 · freqdomainboilerplate · 节点

- [FreqDomainBoilerplate.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/FreqDomainBoilerplate.cpp) 1024 点滚动频谱转换、幅相调整、逆变换及干湿混合。
- Spectral filter `freqDomainBoilerplate`　立体声重叠窗 FFT，包含前置增益、相位、频谱斜率、门限及输出增益。可使用延迟对齐或直通的干声。
- [验证用例](../tests/effects-parity.mjs)　375 Hz 输入在 0.5 前置增益后幅度为 0.1。旋转 180 度后与原处理结果相消，直通模式没有 FFT 延迟。
- **边界**　独立窗函数和重叠相加方式，频谱路径延迟为 1024 帧。

<a id="ffttoadditive"></a>

## 57 · ffttoadditive · 节点

- [FFTtoAdditive.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/FFTtoAdditive.cpp) 使用 1024 点 FFT 提取各频带幅相，用分音合成重建单声部信号。
- `fftToAdditive`　提供最多 512 个频点的幅相合成和最多 32 个峰值振荡器两种模式，另有移调、前置增益、相位和干湿控制。
- [验证用例](../tests/effects-parity.mjs)　合成包含 375 Hz 与 3000 Hz 的双音，512 频点模式保留两个分量，限制到 19 个频点后仅保留 375 Hz。
- **边界**　全频点模式采用等价的逆变换叠加正弦分音，未使用原实现的查表振荡器。

<a id="slowlayers"></a>

## 58 · slowlayers · 节点

- [SlowLayers.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/SlowLayers.cpp) 按小节写入共享循环，同时以原速、一半、四分之一和八分之一速度读取，控制写入量、音量和清空。
- `slowLayers`　四层模式支持一至十二小节的立体声共享循环和各层增益，另保留双读头回声模式。
- [验证用例](../tests/effects-parity.mjs)　使用 480 Hz 信号，同时测得 480、240、120、60 Hz 四层，振幅符合各自增益，清空后无残留。
- **边界**　循环用可调保留比例和限幅约束累加峰值，录音层长度受浏览器缓存上限限制。

<a id="cliplauncher"></a>

## 59 · cliplauncher · 节点

- [ClipLauncher.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/ClipLauncher.cpp) 从多段录音中互斥选择当前循环，按各片段小节数对齐播放位置，调整主音量与单片段音量。
- `clipLauncher` · `audioClipLauncher`　Audio clip launcher 在八个槽中独奏一条本地录音，可设置每槽小节数、音量、切换和停止。已有 Clip launcher 继续处理事件段落，并能添加音频版。
- [验证用例](../tests/media-browser.mjs)　两段已知波形分别启动，在第二轮对应时刻检查电平为 0.0625 和 −0.0625，停止后全段为零。另验从事件面板添加音频版、分配和启动 B 槽。
- **边界**　音频与音符入口分离。音频版切换时按工作站当前相位重新起播，未核对上游跳转平滑曲线。

<a id="razor"></a>

## 60 · razor · 节点

- [Razor.cpp](https://github.com/BespokeSynth/BespokeSynth/blob/v1.3.0/Source/Razor.cpp) 以最多 320 个分音合成，按音符和弯音触发包络。支持三组固定频率谱峰、高频线性衰减、谐波筛选、相位反转、16 组手动电平和失谐控制，以及按对数频率排列的 100 帧峰值历史。
- Harmonic bank `razor`　Harmonic bank 兼容旧工程，分页编辑 320 组正负电平与 ±100 音分。可选手动、八度、质数和间隔筛选、周期反相。三个 Center 参数各自设为 0 保留谐波序号塑形，设为 1–10000 Hz 按固定频率增强或削减。HF roll-off 设定从奈奎斯特频率向下 0–20000 Hz 的线性衰减区间，默认关闭。可冻结的频谱保留 100 帧。
- [验证用例](../tests/media-browser.mjs)　基频由 440 升到 880 Hz，1760 Hz 的谱峰从第四分音落到第二分音。48 kHz 下只保留第 320 分音，MIDI 21 降 50 音分，8549.48 Hz 的同相投影为 −0.499994。启用 20000 Hz 衰减区后振幅比 0.772526，符合线性计算。另验超频静音、包络、频谱冻结和弯音，razor.test.ts 核对 320 组存取、旧格式和 44.1 kHz 衰减。
- **边界**　固定频率塑形按起音时的音高计算，持续弯音期间不重新分配分音权重。历史显示声部包络估计的分音峰值。使用浏览器复音波表和正弦振荡器，未与上游二进制做听感或逐样本等价验证。
