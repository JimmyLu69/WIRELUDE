// Regenerate the review offline with node scripts/parity.mjs. No browser, device or model is used.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tsImport } from 'tsx/esm/api'

const file = (name) => new URL('../' + name, import.meta.url)
const read = (name) => readFileSync(file(name), 'utf8').replaceAll('\r\n', '\n')
const { version, categories } = JSON.parse(read('docs/inventory.json'))
const output = 'docs/parity.md'
const { specs } = await tsImport('../src/patch.ts', import.meta.url)
const { eventSpecs } = await tsImport('../src/events.ts', import.meta.url)
const { effectSpecs } = await tsImport('../src/effects.ts', import.meta.url)
const { voiceSpecs, sourceSpecs, modSpecs } = await tsImport('../src/voices.ts', import.meta.url)
const synthesis = { ...voiceSpecs, ...sourceSpecs, ...modSpecs }
const labels = ['节点', '部分', '整合', '外接', '缺项']
const counts = {
  Audio: 32,
  Synth: 12,
  Note: 68,
  Instrument: 20,
  Other: 26,
  Modulator: 31,
  Pulse: 15,
  Effect: 17,
  _HIDDEN: 30,
}
const groups = Object.keys(counts)
if (
  version !== 'v1.3.0' ||
  Object.keys(categories).length !== groups.length ||
  groups.some((group) => categories[group]?.length !== counts[group])
)
  throw Error('Review the changed Bespoke inventory and expected counts before publishing.')
const code = (text) => '`' + text + '`'
const link = (label, path) => {
  if (!existsSync(file(path))) throw Error('Missing reference ' + path)
  return '[' + label + '](../' + path + ')'
}
const test = (label, name) => link(label, 'tests/' + name)
const source = (name) => link('源码', 'src/' + name)
const uses = (path, token) => {
  if (!read(path).includes(token)) throw Error('Recheck ' + token + ' in ' + path)
}

// Each reviewed row provides a registry kind, or an explicit upstream=kind alias.
// Use + for a menu, bridge or composite route and - for a missing feature.
// 专项 rows take their descriptions and evidence from docs/verify-*.json.
// Descriptions are editorial judgments. Matching spelling alone cannot add a row.
const reviewed = `
looperRecorder 专项
waveformViewer 节点 显示实时波形并透传音频，限当前信号窗口。
effectchain=+ 整合 在检查器选定音频路径，可插入、重排、旁通、编辑和移除效果器。保留辅助发送、侧链与调制。效果链直接修改接线图，分支需选择路径，反馈和循环录音模块不能作为普通插入效果。
ringModulator 节点 双极振荡器乘输入，可用音符改变载波频率。
looper 专项
looperRewriter 专项
audioRouter 节点 立体声输入可切换到 1–99 号输出，支持 0–1000 毫秒交叉淡化、离散自动化和控制信号。未标注的连线使用第 1 路，选中空路或禁用后静音。输出指向图内目标。
fftVocoder 节点 重叠 FFT 窗口传递频谱包络，载波接 Side。未比对频谱分辨率和延迟。
freqDelay 节点 按频率或音符设梳状延迟，适合短时共鸣。
gain 节点 线性增益，可作为效果前后的电平调整。
vocoder 节点 分频带包络调制载波。未接 Side 时使用内部锯齿波。
vocoderCarrier 专项
input 外接 浏览器授权后接入麦克风或系统输入。离线渲染不含实时输入，未验证多路声卡。
output 专项
samplerGrid 节点 最多 64 个可独立载入和试听的垫位，支持按键映射及键号与力度分层。未绑定时回退到主文件的等分切片。
lissajous 节点 以左右声道绘制实时轨迹，用于观察相位关系。
stutter 节点 录取节拍片段并按速率反复回放，随后刷新缓冲。
audioMeter 节点 显示峰值与均方根电平。接到控制输入时自动输出平滑的均方根值，接音频时透传。
feedback 专项
audiosplitter=+ 整合 同一输出可分接多个输入，独立发送电平和声像可另接 send。
splitter 节点 每条线可分别选择左声道、右声道、中或侧，未指定的线跟随模块选择。
panner 节点 调左右位置，可用单侧短延迟加宽。
send 节点 控制并行支路电平和声像，干声从源节点另接。
multiTapDelay 节点 四个抽头分别设时长、电平、反馈和声像。Classic 独立回送，Reference 共用五秒缓存，声像仅作用于反馈。超出正常电平的回送会软限幅，不保存延迟缓存。
inverter 节点 反转波形极性，用于相消或并联实验。
spectrum 节点 展示当前输入的实时 FFT 频谱。
dcOffset 节点 向信号加直流偏置，后级可接 dcRemover。
signalClamp 节点 正负方向各设硬限幅边界。
waveShaper 节点 内置曲线或受限数学公式，可使用时间、五个控制变量和各声道两次历史输入与输出。不执行任意脚本。
eq 节点 三段钟形滤波器，各有频率、增益和 Q 值。
sampleCapturer 节点 手动录制或按门限自动录制，可设预卷、静音时长、连续等待和单次上限，离开面板即结束等待。
bufferShuffler 节点 对近期的节拍缓存切片重排，音符可选切片。

drumPlayer 节点 录音可按键号或力度层选片，也可为最多 64 个垫位单独载入文件。
fmSynth 节点 六种双算子或三算子路由，含联动串联、起始相位、频比微调、力度到调制指数和调制器音高包络。Classic 保留双算子音色，未比对上游预设。
karplusStrong 节点 七种激励方式，含拨弦、短音频激励和连续输入共鸣。可调拨弦位置、亮度、衰减时间、反馈极性与力度响应。保留旧引擎，未验证上游琴弦模型逐样本一致。
metronome 节点 随速度打拍，首拍可重读。
oscillator 节点 每音可叠一至八个振荡器，含脉宽、波形软化、长短周期交替、硬同步、立体声展开和独立滤波包络。对照五种周期波形，未比较随机噪声或完整音色。
beats 节点 片段按时间线适配节拍并在两组之间交叉混合，支持八行和 64 片段。采用变速适配，不保留原音高。
sampler 专项
signalGenerator 节点 连续波发生器，音符可重设频率，支持音频速率的频率调制。
drumSynth 节点 四套合成鼓和旧版音色，八个鼓位可独立调波形、音高、噪声、滤波包络和声像。支持踩镲互斥、过采样及固定随机种子。鼓组由 WIRELUDE 独立设计。
samplePlayer 专项
seaOfGrain 节点 将采样拆为重叠颗粒，可调扫描、密度、散布和音高。
sampleCanvas 节点 多文件时间线支持八行和 64 片段，可拖放、叠加、裁切、倒放、调电平和变速拉伸。

chorder 节点 按预设和弦、转位及间距扩展每个输入音高。
arpeggiator 节点 只遍历仍在持续的和弦音，支持固定间隔或侧链脉冲。
portamento 节点 单音优先规则与前音滑入，结果取决于下游音源的弯音支持。
scaleDetect 专项
whiteKeys 节点 白键映射到所选音阶的连续级数，忽略黑键。
noteWrap 节点 按指定间隔折回音域，音高受 MIDI 范围限制。
noteRouter 节点 每条线可分别选主、侧、合并、分界组合或主输入的低区、高区。
gridNoteDisplayer 专项
velocitySetter 节点 统一改写力度，可加随机变化。
noteOctaver 节点 按八度移调，可保留原声部。
capo 节点 以固定半音数平移音高。
velocityStepSequencer 节点 文本填写循环增益，按时间格或音符序号索引。
sustainPedal 专项
pitchBender 专项
noteFlusher 专项
midiOutput 外接 选定 Web MIDI 输出，发送定时开关音。可按声部选通道，未验证外部合成器或完整 MPE。
noteDisplayer 节点 显示最近事件的音高、门长和力度。
noteDuration 节点 设定固定长度、限制长音或按比例伸缩。
pitchSetter 节点 统一到一个键位，保留时值与力度。
noteFilter 节点 按文本列出的音高或音级过滤。
vibrato 节点 写入逐音颤音深度和速率，需要兼容音源。
modulationvizualizer=modulationVisualizer 专项
pitchDive 节点 从给定偏移量滑向目标音高，依赖音源支持。
previousNote 节点 以先前音高替换当前音高，起点可回绕或留空。
pressureToVibrato 节点 根据音符压力设置颤音深度。
modWheelToVibrato 节点 按调制轮值控制该音的颤音深度。
pressure 节点 赋予音符固定压力或使用力度派生值。
modWheel 节点 写入逐音调制值，可随力度缩放。
pressureToModWheel 节点 将压力映射到音符的调制轮字段。
modWheelToPressure 节点 将调制轮映射到音符的压力字段。
scaleDegree 节点 对齐所选音阶并按级数上下移动，音阶在节点内设置。
noteDelayer 节点 按步数与毫秒移动音符，裁去循环外的部分。
velocityScaler 节点 缩放力度并加偏移，非正结果静音。
noteGate 节点 手动放行或仅在侧链事件有效时通过。
noteHumanizer 节点 随机微调起音、门长和力度，起音偏移以毫秒计。
volcaBeatsControl 外接 触发时发送所选 Volca Beats 参数的 CC 40–59，需启用设备短消息接收。仅模拟端口。
notePanner 节点 给每个音符指定立体声位置，限支持声像的音源。
pitchPanner 节点 按音高范围映射声像，交换端点可镜像。
notePanAlternator 节点 逐音或逐和弦轮换两个声像位置。
chordDisplayer 专项
noteStrummer 节点 可按顺序和时间差展开和弦，或播放时在面板上来回拖动拨弦。手动拨弦不写回音符。
linnstrumentControl 外接 用 CC 20、21、22 控制格灯，可按音高选列，停止时复位。仅模拟端口。
noteHocket 节点 根据种子与权重分配声部，两条输出线分别选 A 和 B，即可取得互补音符。
noteRangeFilter 节点 按音域放行，支持反选。
noteChance 节点 按音独立决定是否通过，和弦内可只保留部分音。
notePanRandom 节点 在指定中心和宽度内为各声部随机分配声像。
noteLatch 节点 同键第一次起音后保持，第二次起音时释放。
noteStream 专项
quantizer 节点 将起音推向最近、前一或后一格，可调整对齐程度。
unstablePitch 专项
unstableModWheel 专项
unstablePressure 专项
chordHolder 节点 同时按下的音持续到下一和弦。
pitchRemap 节点 文本指定源音与目标音，可保留未映射音符。
transposeFrom 节点 按源调和目标调转调，可选最近、向上或向下。
noteStepper 节点 轮流分配至最多 16 路，可选择保持和弦完整。逐线指定第几路输出。
noteSorter 节点 根据音高或力度排列同时音，每条线可取第 1–16 个声部或固定 MIDI 键号。
noteRatchet 节点 将一次门长细分为连续击打，可加速和衰减。
mpeSmoother 专项
midiCC 外接 每次触发向指定通道发一个控制值。直接使用 Web MIDI 输出，测试只用模拟端口。
mpeTweaker 专项
noteExpression 专项
noteTable 节点 以连续键号查表，每轮升一个八度。
velocityToChance 节点 按力度决定通过概率，可将留下的音恢复为满力度。
noteEcho 节点 生成多次延时音符，可逐次移调和衰减。
velocityCurve 节点 使用幂函数和上下限重塑力度。
rhythmSequencer 节点 用重复的重音模式切分长音，可由侧链定时。
voiceSetter 节点 在 0–15 之间固定或循环分配声部编号。能否分声部响应取决于接收方。

drumSequencer 节点 按键号分行的鼓机，逐格或拖动编辑击打和力度，也能读写文本或接外部脉冲。
gridKeyboard 专项
midicontroller=liveKeys 外接 屏幕键盘与 Web MIDI 收音，参数面板可学习 7 位或成对 14 位 CC。无按设备定制的控制器布局。
polyrhythms 节点 两个声部各自细分同一周期，更多声部可并联。
noteSinger 专项
fourOnTheFloor 节点 每拍或隔拍生成指定键位的鼓点，需与鼓音源匹配。
noteSequencer 节点 文本步进支持和弦、重复、休止与力度，可由外部脉冲推进。
sliderSequencer 节点 可拖动编辑周期内的时间和力度，支持键号、整体偏移及时间扭曲。与文本双向同步。
notecanvas=noteGrid 整合 循环音符网格可编辑时值、力度并导入或导出 MIDI。键位和时间按视窗编辑。
circleSequencer 专项
randomNote 节点 在限定音域按时钟抽取音高，可外接脉冲。
noteCreator 节点 按位置或输入脉冲发音，也能在播放时点击 Play note 立即触发。
noteChain 节点 给输入音符追加后续音符。线可选 Input 或 Next 单独传递原音或后续触发。
keyboarddisplay=liveKeys 整合 屏幕琴键可点击演奏，按音级查看经过的音符另用 gridNoteDisplayer。
noteLooper 专项
playSequencer 专项
noteCounter 节点 按时钟和指定间隔推进音高，响应受支持的脉冲标记。
m185Sequencer 专项
dotSequencer 节点 在 8×8 网格放置可调力度与门长的音符，可翻页、反向。
euclideanSequencer 节点 按步数和击打数均匀分布并旋转节奏，不含圆形交互视图。

snapshots=+ 整合 在浏览器中保存和加载接线图，也可混合两个快照或当前图与快照。仅修改编号与类型一致的模块，离散选项在中点切换。保留接线、采样、已自动化或接线控制的参数。
timerDisplay 节点 显示循环内时间、剩余时长和位置，或切换到页面打开后持续计时的会话时钟。
comment 节点 给图中区域添加可编辑说明。
label 节点 在画布上放置文本标记。
eventCanvas 专项
selector 专项
groupControl 专项
prefab=+ 整合 保存选中模块与内部连线，导入本项目 JSON 子图。没有嵌套容器或原生预制件兼容性。
radioSequencer 节点 用 A–H 字母安排最多八路脉冲，每条线独立指定通路。
oscoutput=+ 外接 本机 Python 脚本发送或镜像数值。仅回环 UDP 单消息，不支持图内任意事件或时间戳包。
push2Control 外接 Push 2 User Port 的 8×8 音垫输入与灯色反馈，只在面板打开时工作。无设备屏幕控制，未接真机。
script 专项
scriptStatus 专项
grid 专项
globalcontrols=+ 整合 画布平移、缩放、小地图、九个位置书签与播放控制。没有专用 MIDI 导航映射。
valueStream 节点 显示控制输出的动态轨迹，控制信号可继续下传。
loopergranulator=+ 整合 将 Looper 音频送入实时颗粒效果。只能读颗粒效果自己的近期音频缓存。
samplebrowser=+ 整合 在 Sample Player 打开本机目录或连接获授权的采样目录，按名称、文件夹和标签筛选，先试听再导入本地采样库。每份目录最多 4096 条，单个采样不超过 64 MiB。浏览器只读取用户选择的目录或地址。
multitrackrecorder=+ 整合 最多选八路模块输出，主限幅前同步录音或离线分轨，导出 PCM 16 WAV 或 ZIP。离线不含实时输入。
noteToggle 专项
abletonlink=+ 外接 Python 与可选 aalink 跟随拍位、速度及可选启停。测试限本机引擎，未验证 Live 对端或局域网漂移。
clockin=+ 外接 可选 python-rtmidi 读取 MIDI Clock、启停和定位，网页需启用 External sync。未实测设备抖动。
clockout=+ 外接 脚本主时钟每四分音符发 24 个脉冲。网页播放键不能反向指挥设备，仅模拟输出。
songBuilder 专项
timelinecontrol=+ 整合 单击标尺跳转，Shift 拖选循环区，双击清除。循环选区仅用于试听。
savestateloader=+ 整合 工程菜单提供八个浏览器本地槽位，支持保存、加载、二次确认覆盖或删除。加载可撤销，采样单独保存在本地库。仅支持 WIRELUDE 工程。

vinylControl 专项
controlSequencer 节点 八个步进值随速度同步，可设细分。
noteToFreq 节点 将音高换算成频率后归一化，需配合连线深度还原 Hz。
macroSlider 节点 双极控制值分接多个目标，每条参数线可设深度。
valueSetter 节点 音符触发后保持指定控制值，或在门结束时归零。
noteToMs 节点 输出音高对应周期的归一化值，需按选定量程换算毫秒。
curveLooper 专项
ramper 节点 播放时从起值扫到终值，后续可用事件输入或面板按钮重新触发。
envelope 节点 音符或脉冲触发的力度敏感 ADSR。
audioToCV 节点 双极音频可通过增益和偏置驱动支持该速率的参数。
add 节点 对两个控制信号加偏移后求和。
addCentered 节点 以第一路为基准，叠加经范围缩放的第二路。
subtract 节点 主控制量减去侧路控制量。
pitchToCV 节点 相对根音与音域输出双极键盘跟踪值。
velocityToCV 节点 保持最近音符的归一化力度。
pressureToCV 节点 跟随逐音压力或实时通道触后，外接设备未实测。
modWheelToCV 节点 读取音符调制轮字段或实时 CC 1，外接设备未实测。
mult 节点 两路控制量加偏移后相乘。
curve 节点 以指数或手绘映射曲线重塑双极控制。
smoother 节点 对控制突变作时间平滑。
pitchToSpeed 节点 计算相对根音的变速比，按设定上限归一化。
levelToCV 节点 整流并以单极点滤波跟踪输入包络。
gravity 节点 以衰减反弹的落球轨迹重复调制。
fubble 节点 记录并循环 XY 手势，一次输出横向、纵向或半径中的一项。
expression 节点 内置七种变换或安全数学表达式，支持输入、时间、五个可调制变量与常见数学函数。公式受长度和指令数限制。
accum 节点 对输入作带泄漏的时间积分。
gridSliders 专项
lfo 节点 双极低频振荡，可设波形、频率、相位和深度。
pitchToValue 节点 键号除以 127 后输出，接收端需设置相应量程。
controlRecorder 整合 可手绘并回放控制轨迹。检查器另可实时录制支持自动化的滑杆，保留录制区外的数据。
dataProvider 专项

pulseRouter 节点 可按线输出两路时钟、合并、交替或主输入的奇偶时间窗。
noteToPulse 节点 每个起音触发，可把同时音合为一次脉冲。
pulser 节点 内部时钟可设摇摆、重音与脉冲时长。
pulseSequence 节点 循环文本强弱模式，可由外部时钟推进。
pulseChance 节点 随机放行时钟，同时触发共享一次决定。
pulseDelayer 节点 按步偏移时钟，循环边界可回绕或裁切。
pulseGate 节点 手动或按侧链门放行，支持反相。
pulseHocket 节点 按种子和权重分配脉冲，每条线可获取 A 或 B，两路互补。
pulseTrain 节点 每个触发产生一串脉冲，可改变间隔和强度。
pulseButton 节点 指定循环内的触发位置，并可在播放时手动触发。
audioToPulse 专项
boundsToPulse 专项
pulseFlag 专项
pulseDisplayer 节点 显示时钟序号、位置、强度和方向标记。
pulseLimit 节点 每个窗口只放行前若干脉冲，侧链可重置计数器。

bitcrush 节点 可调 1–24 位和 1–128 帧保持。Reference 按保持周期取样、向零截断并跨块保留计数。Classic 保留四舍五入量化。
delay 节点 自由或节拍同步延迟。Reference 提供分数采样插值、直通、重复、反相和输入开关，可让已有反馈继续循环。时间滑变、音色滤波与左右交替为独立处理。
biquad 节点 八种滤波响应。Reference 使用线性 Q，支持峰值与两种搁架的增益和谐振。低通在 3–4 kHz 渐变至直通，Classic 保留浏览器滤波器。
distortion 节点 Classic 保留四种曲线，Reference 提供七种传递曲线、输入去直流、峰值相关偏移和削波阈值。原生对照关闭了去直流滤波。
tremolo 节点 使用周期波形调制音量，可调速率和深度。
compressor 节点 Reference 按双声道峰值联动，提供驱动、预读、自动补偿及起落时间。另可调软拐点与混合比例。Classic 沿用浏览器压缩器。
noisify 节点 输入乘以可复现的采样保持噪声。
gate 节点 双声道联动的包络门，提供阈值、保持和起落时间。
muter 节点 短渐变开关信号以减少切换爆音。
pumper 节点 按节拍周期压低音量并恢复。外部音频触发需另用 sidechain。
granulator 节点 从最近约两秒输入中取粒并重叠播放。
dcRemover 节点 10 Hz 高通去除直流偏移。
freeverb 专项
basicEq 节点 Reference 为八段固定频率均衡，首段 40 Hz、相邻中心频率相差 2.2 倍，Q 为 0.1，增益 ±12 dB。Classic 保留三段音色调节，独立参量均衡另用 eq。
pitchShift 节点 Spectral 在双声道间共享频谱峰和相位旋转，比例 0.25–4 倍。Legacy 使用两组重叠延迟窗。测量稳态音高、复音、串音和混叠，未验证真实录音的瞬态损失。
butterworth 节点 四阶低通或高通。Reference 增加谐振，低通按上游两组极点与半幅通带标定，3–4 kHz 渐变至直通。高通属于扩展，用双精度实现。
gainStage 节点 软拐点驱动后调整输出电平。

autoTalent 专项
takerecorder=+ 整合 可手动录取所选信号，重录后在采样库中选择。未验证原隐藏录音流程。
loopStorer 专项
pitchChorus 专项
comboGrid 外接 最多四个 8×8 MIDI 网格横排、竖排或 2×2 组合，须指定设备与地址。未连真机。
plugin 外接 显式本机配对后可接立体声 VST3 效果或乐器，支持音符和力度。无原生界面，导出需先录回。测试含内置增益、测试振荡器和 Windows x64 自编 VST3 增益插件。
sampleFinder 专项
producer 专项
chaosEngine 专项
multiband 专项
controllingSong 专项
panicbutton=+ 整合 使用紧急按钮、命令面板或 F8 停播并关闭外部同步，尝试清空当前 MIDI 输出队列，向全部 16 个通道发送 CC 64、120、123 归零。MIDI 测试使用模拟端口，未验证实体设备。
debugAudioSource 专项
followingSong 专项
beatBloks 专项
filterviz=+ 整合 在双二阶、巴特沃思和两类均衡器面板中查看按 48 kHz 计算的静态频率响应。Reference 曲线含低通直通渐变，不显示外部调制。
freqDomainBoilerplate 专项
fftToAdditive 专项
slowLayers 专项
clipLauncher 专项
kompleteKontrol 外接 以普通 MIDI 模式的连续八个 CC 旋钮为源，无厂商专有协议或屏幕控制。
psMove 外接 使用 Gamepad API 的轴、按键或变化速度。PS Move 需要系统驱动暴露兼容手柄，未验证硬件。
controlTactileFeedback 外接 通过支持双马达的手柄接收音符或控制信号触发的震动。依赖浏览器与设备。
envelopeeditor=+ 整合 用 ADSR 参数调节音量或控制包络，缺少通用独立包络编辑窗。
lfocontroller=+ 整合 在 LFO 节点改参数并连接目标，无独立悬浮控制器。
razor 专项
midicapturer=+ 整合 将输入演奏录为音符图案并导出 MIDI。没有逐字节 MIDI 流或 SysEx 抓取器。
scriptingreference=+ 整合 Python 面板内可展开函数、上下文与运行限制。接口为本项目定义。
scriptwarning=+ 整合 在脚本面板提示仅运行受信任代码，须用户主动执行。没有独立警告模块。
multitrackrecordertrack=+ 整合 录音器中的单路选项与分轨下载，无独立轨道节点。
`

// Where the entry is not a graph node, require the corresponding UI/script and any constituent kinds.
const actionMap = {
  filterviz: [
    'Filter response',
    'src/SampleLab.tsx',
    'getFrequencyResponse',
    ['biquad', 'butterworth', 'eq', 'basicEq'],
  ],
  scriptingreference: [
    'Python scripting reference',
    'src/PythonModule.tsx',
    'Python scripting reference',
    ['script'],
  ],
  effectchain: ['Inspector → Effect chain', 'src/EffectChainPanel.tsx', 'Insert effect', ['gain', 'delay']],
  audiosplitter: ['输出分接', 'src/patchAudio.ts', 'connect', ['send']],
  snapshots: ['Patches → Blend snapshots', 'src/Presets.tsx', 'Apply blend'],
  prefab: ['Save selection / Load prefab', 'src/PatchView.tsx', 'Load prefab'],
  oscoutput: ['native.py osc-watch', 'scripts/native.py', 'osc-watch'],
  globalcontrols: ['画布与全局工具栏', 'src/PatchView.tsx', 'function zoom'],
  loopergranulator: ['颗粒化循环', 'src/effects.ts', 'createEffect', ['looper', 'granulator']],
  samplebrowser: ['Sample Player → Sample library', 'src/SampleLibrary.tsx', 'Open folder', ['samplePlayer']],
  multitrackrecorder: ['Multitrack recorder', 'src/Recorder.tsx', 'Multitrack recorder'],
  abletonlink: ['sync.py link', 'scripts/sync.py', 'aalink'],
  clockin: ['sync.py midi', 'scripts/sync.py', '--midi-in'],
  clockout: ['sync.py master', 'scripts/sync.py', '--midi-out'],
  timelinecontrol: ['Patch timeline', 'src/PatchView.tsx', 'Click to seek'],
  savestateloader: ['Project menu → Project slots', 'src/Presets.tsx', 'ProjectSlots'],
  takerecorder: ['Record signal', 'src/PatchTools.tsx', 'Record signal', ['sampleCapturer']],
  panicbutton: ['Panic · F8', 'src/main.tsx', 'panicMidi()'],
  envelopeeditor: ['ADSR 参数', 'src/voices-cv.ts', 'envelope', ['envelope']],
  lfocontroller: ['低频调制参数', 'src/voices-cv.ts', 'lfo', ['lfo']],
  midicapturer: ['Overdub / Export MIDI', 'src/MidiHub.tsx', 'Overdub', ['liveKeys']],
  scriptwarning: ['Run Python 提示', 'src/PythonModule.tsx', 'Run only code you trust', ['script']],
  multitrackrecordertrack: ['分轨选择与下载', 'src/Recorder.tsx', 'stem.filename'],
}
const refs = {
  comboGrid: test('模拟', 'controllers.test.ts'),
  psMove: test('模拟', 'controllers.test.ts'),
  kompleteKontrol: test('模拟', 'controllers.test.ts'),
  controlTactileFeedback: test('模拟', 'controllers.test.ts'),
  producer: test('音轨', 'extra-browser.mjs'),
  razor: test('分音', 'extra-browser.mjs'),
  controllingSong: test('音轨', 'extra-browser.mjs'),
  followingSong: test('音轨', 'extra-browser.mjs'),
  chaosEngine: test('级数', 'extra.test.ts'),
  beatBloks: test('重排', 'patch-browser.mjs'),
  audioToPulse: test('检测', 'events-io.test.ts'),
  noteSinger: test('检测', 'events-io.test.ts'),
  grid: test('网格', 'events-pads.test.ts'),
  dotSequencer: test('网格', 'events-pads.test.ts'),
  push2Control: test('模拟', 'events-pads.test.ts'),
  plugin: test('增益桥', 'plugin-browser.mjs'),
  script: test('脚本', 'patch-browser.mjs'),
  liveKeys: test('模拟', 'midiHub.test.ts'),
  midiOutput: source('patchAudio.ts'),
  noteGrid: test('图与 MIDI', 'patch.test.ts'),
  songBuilder: test('图', 'patch.test.ts'),
  oscoutput: test('回环', 'native_test.py'),
  midicapturer: test('模拟', 'midiHub.test.ts'),
}
for (const id of ['midiCC', 'volcaBeatsControl', 'linnstrumentControl'])
  refs[id] = test('模拟', 'events-io.test.ts')
for (const id of ['abletonlink', 'clockin', 'clockout']) refs[id] = test('时钟', 'sync_test.py')
for (const id of ['multitrackrecorder', 'multitrackrecordertrack'])
  refs[id] = test('录音', 'recorder.browser.mjs')
for (const id of [
  'noteDisplayer',
  'gridNoteDisplayer',
  'modulationVisualizer',
  'noteStream',
  'pulseDisplayer',
  'chordDisplayer',
  'scaleDetect',
])
  refs[id] = source('events-monitors.ts')
for (const id of ['timerDisplay', 'scriptStatus', 'label', 'comment'])
  refs[id] = source(id === 'scriptStatus' ? 'PatchTools.tsx' : 'PatchView.tsx')
for (const id of ['waveformViewer', 'spectrum', 'lissajous', 'audioMeter', 'valueStream', 'sampleCapturer'])
  refs[id] = source('PatchTools.tsx')
for (const id of ['samplerGrid', 'drumPlayer']) refs[id] = test('采样垫', 'samplePads.browser.mjs')
for (const id of ['beats', 'sampleCanvas'])
  refs[id] = test('多文件渲染', 'clips-browser.mjs') + ' · ' + test('编辑', 'clip-timeline-browser.mjs')
for (const id of ['drumSequencer', 'sliderSequencer', 'circleSequencer'])
  refs[id] = test('序列器', 'sequencer-browser.mjs')
for (const id of [
  'noteHocket',
  'pulseHocket',
  'noteStepper',
  'noteSorter',
  'noteRouter',
  'pulseRouter',
  'radioSequencer',
  'noteChain',
  'noteExpression',
  'noteCreator',
])
  refs[id] = test('事件路由', 'taps.test.ts')
for (const id of ['splitter', 'audioMeter']) refs[id] = test('音频路由', 'taps-browser.mjs')
for (const id of ['noteStrummer', 'ramper']) refs[id] = test('演奏', 'strummer-browser.mjs')
for (const id of ['waveShaper', 'expression']) refs[id] = test('公式', 'formula-browser.mjs')
// These checks span regular, effect and hidden rows. They overlap two of the
// original 60 workflows, so report them separately rather than double-counting.
const soundChecks = [
  [['oscillator'], ['sound-bank.browser.mjs', '频谱与试听'], ['tone-reference.mjs', '周期波形对照']],
  [['drumsynth'], ['drums.browser.mjs', '鼓声与包络'], ['drum-rack.browser.mjs', '鼓组切换']],
  [['karplusstrong'], ['strings.browser.mjs', '激励与音准']],
  [['fmsynth'], ['fm-browser.mjs', '调频路由'], ['strings.browser.mjs', '联动频谱']],
  [['pitchshift'], ['pitch-shift.browser.mjs', '频谱移调']],
  [['pitchchorus'], ['effects-parity.mjs', '声部分配'], ['pitch-shift.browser.mjs', '复音移调']],
  [['freeverb'], ['room.browser.mjs', '混响与冻结'], ['room-reference.mjs', '原生对照']],
  [
    ['distortion', 'bitcrush'],
    ['effects-browser.mjs', '效果'],
    ['tone-reference.mjs', '传递曲线对照'],
  ],
  [
    ['delay', 'compressor'],
    ['dynamics.browser.mjs', '动态与回声'],
    ['dynamics-reference.mjs', '原生对照'],
  ],
  [
    ['basiceq', 'biquad', 'butterworth', 'multitapdelay'],
    ['filters.browser.mjs', '频响与反馈'],
    ['filters-reference.mjs', '原生对照'],
  ],
]
const soundCases = new Set()
const soundTests = new Set()
for (const [ids, ...tests] of soundChecks) {
  const links = tests.map(([name, label]) => {
    soundTests.add(name)
    if (!/\bassert[.(]/.test(read('tests/' + name))) throw Error('No assertions in ' + name)
    return test(label, name)
  })
  for (const id of ids) {
    if (soundCases.has(id)) throw Error('Duplicate sound review ' + id)
    soundCases.add(id)
    refs[id] = links.join(' · ')
  }
}
refs.controlRecorder = test('滑杆录制', 'automationControl.browser.mjs')
refs.filterviz = test('曲线与实测', 'filters.browser.mjs')
refs.sampleCapturer = test('阈值录音', 'thresholdCapture.browser.mjs')
refs.plugin = test('乐器与效果桥', 'plugin-browser.mjs')
uses('src/PatchView.tsx', 'PluginPanel')
uses('src/PatchTools.tsx', 'Automation')
uses('src/MidiHub.tsx', 'cc14')
uses('src/main.tsx', 'External sync')
for (const name of ['plugin', 'native', 'sync']) link(name, 'docs/' + name + '.md')
const eventCases = new Set(
  Array.from(read('tests/events.test.ts').matchAll(/\brun\(\s*['"]([a-zA-Z0-9]+)['"]/g), (m) => m[1]),
)
function evidence(kind, id, action) {
  if (refs[id] || refs[kind]) return refs[id] || refs[kind]
  if (action) return link('源码', action[1])
  if (Object.hasOwn(effectSpecs, kind)) return test('效果', 'effects-browser.mjs')
  if (Object.hasOwn(synthesis, kind)) return test('音源与调制', 'voices.browser.mjs')
  if (Object.hasOwn(eventSpecs, kind))
    return test(eventCases.has(kind) ? '事件用例' : '事件范围', 'events.test.ts')
  return test('注册', 'patch.test.ts')
}
const covered = new Set()
function checkKind(kind) {
  if (!Object.hasOwn(specs, kind)) throw Error('No registered kind ' + kind)
  covered.add(kind)
  return code(kind)
}
const details = new Map()
const reference = JSON.parse(read('docs/reference.json'))
for (const domain of ['studio', 'media', 'effects', 'performance']) {
  for (const [id, v] of Object.entries(JSON.parse(read('docs/verify-' + domain + '.json')))) {
    if (
      details.has(id) ||
      (v.partial !== undefined && typeof v.partial !== 'boolean') ||
      !['file', 'target', 'result', 'test', 'check', 'gap'].every(
        (k) => typeof v[k] === 'string' && v[k].trim().length,
      )
    )
      throw Error('Invalid verification ' + id)
    if (
      !/^[\w.-]+\.(?:mjs|ts)$/.test(v.test) ||
      !existsSync(file('tests/' + v.test)) ||
      !/\b(?:assert[.(]|throw (?:new )?Error\()/.test(read('tests/' + v.test)) ||
      !Object.hasOwn(reference, v.file)
    )
      throw Error('Evidence missing for ' + id)
    details.set(id, v)
  }
}
// Check the implementation and the corresponding assertions, not only the
// presence of a test file. A renamed entry point requires a manual review.
const workflows = {
  noteexpression: {
    implementation: [
      ['src/noteRules.ts', 'ruleLimit=1024', 'tokens.length>384', 'budget=256', 'locals.get(name)'],
      ['src/PerformanceTools.tsx', 'Reset five MIDI routes', 'Apply rules'],
      ['src/taps.ts', "case 'noteExpression'", 'index-2'],
    ],
    tests: [
      [
        'expression-routing.test.ts',
        '五路规则',
        'repeat {x+=1;} until',
        "streams.get('toD')",
        '[[60],[62],[60],[60],[62]]',
      ],
    ],
  },
  sampleplayer: {
    implementation: [
      ['src/MediaTools.tsx', '<SampleLibrary', 'Map all 128 keys'],
      ['src/media-kit.ts', 'function cueIndex', 'node.params.keyMode', '/wheel/z'],
      ['src/voices-samples.ts', 'cueIndex(', 'Absolute MIDI 0–127'],
    ],
    tests: [
      [
        'sample-catalog.test.ts',
        '键位',
        'points.length,128',
        'points[cueIndex(saved,key)]',
        'cueRoot(saved),0',
      ],
      ['sample-catalog.browser.mjs', '目录', 'Preview sound', 'setOffline(true)', "['Bell',4800,20]"],
      ['media-browser.mjs', '门控与轮盘', 'cue gate', 'wheel clamp', 'window.readDeck()'],
      ['media-reference.mjs', '切片对照', 'cuts=cues(', 'sourceFrames', 'cuts.length'],
      ['native_test.py', 'OSC 回环', 'event: samplePlayer', 'self.assertEqual(original,self.studio.read())'],
    ],
  },
  script: {
    implementation: [
      ['scripts/script-lab.py', 'def schedule_call(', 'def schedule_note(', 'def set_num_note_outputs('],
      [
        'src/scriptHost.ts',
        'function notifyScriptMidi(',
        'function keepStagedPython(',
        'scriptDelivery.set(',
      ],
      ['src/PythonModule.tsx', 'Run + listen', 'Run selection', 'Keep live edits'],
    ],
    tests: [
      [
        'python-script.browser.mjs',
        'Python 回调',
        'bespoke.get_time_sig_ratio()==7/8',
        'snapshot.replay.m5',
        'live.off,1',
        'live.notes[1].extra,1',
        'live.params[0][2],0.55',
      ],
      ['patch-browser.mjs', '工作站', 'Run Python', 'Reset Python'],
    ],
  },
  vinylcontrol: {
    implementation: [
      ['src/vinyl-worklet.ts', 'class Platter', 'tracker.observe(a,b)', 'this.speed / this.reference'],
      ['src/VinylPanel.tsx', 'Use DVS timecode', 'Lock measured speed'],
    ],
    tests: [
      [
        'vinyl.browser.mjs',
        '调制与校准',
        'near(readings.normal',
        'waitFor(-1000,-0.8,4)',
        'waitFor(0,0.0001,4)',
      ],
      ['vinyl.test.ts', '锁定', 'params.reference,945.51', 'params.polarity,1'],
      [
        'vinyl-reference.mjs',
        '可选 C 对照',
        'serato_2a',
        'timecoder_get_pitch',
        'assert.ok(err<2e-6',
        'count>0.99*expected.length',
      ],
    ],
  },
  controllingsong: {
    implementation: [
      ['src/songFiles.ts', 'function readPlaylist', 'parseMidi(bytes)', 'item.beatoffset', 'item.keyroot'],
      ['src/songClock.ts', 'songBeat', 'songAt', 'p.groupLevel**2'],
      ['src/audio.ts', 'clock?.duration', 'run.clock.step(', 'clock.selection'],
      ['src/patchAudio.ts', 'timeOf(step)', 'clock?.at'],
    ],
    tests: [
      [
        'songClock.browser.mjs',
        '音频与切歌',
        'data.taps,3',
        'data.twice,1.5',
        'data.synth,data.backing',
        'window.patch.harmony',
      ],
      [
        'songClock.test.ts',
        '速度与拍位',
        'clock.step(clock.at(s))',
        'clickSamples(signal',
        'stemFile(second.nodes[1],second),undefined',
      ],
    ],
  },
  audiorouter: {
    implementation: [
      ['src/audioRouter.ts', 'length:99', 'wirelude-audioRouter', 'this.levels[i]'],
      ['src/patchAudio.ts', 'audioRouterUnit(ctx,n,patch.cables)', 'isRoute('],
      ['src/taps.ts', 'audioRouter:routerTaps'],
    ],
    tests: [
      [
        'audioRouter.browser.mjs',
        '分路渲染',
        '99-way router',
        'interrupted fade',
        'unwired route',
        'CV route',
      ],
      ['effectChain.test.ts', '端口边界', "taps('audioRouter')", 'route:99'],
    ],
  },
  effectchain: {
    implementation: [
      ['src/EffectChainPanel.tsx', 'Chain path', 'Insert effect', 'editChain('],
      ['src/PatchView.tsx', '<EffectChainPanel'],
    ],
    tests: [
      ['effectChain.test.ts', '重接与保留', 'linkedInsert(', "tap: '99',amount:-0.375", '/Circular/'],
      [
        'audioRouter.browser.mjs',
        '面板与波形',
        'Move bias up',
        'Bypass bias',
        '[0.3125,-0.0625]',
        'Remove inverter1 from chain',
      ],
    ],
  },
  samplebrowser: {
    implementation: [
      ['src/SampleLibrary.tsx', 'folderSounds(', 'connectCatalog(', 'storeSample('],
      ['src/sampleCatalog.ts', 'url.origin!==base.origin', 'maxEntries=4096', "credentials:'omit'"],
    ],
    tests: [
      ['sample-catalog.browser.mjs', '目录与试听', 'Use sample', 'window.verify()', 'setOffline(true)'],
      ['sample-catalog.test.ts', '搜索与来源', 'WOOD clave dry', 'https://other.invalid/clip'],
    ],
  },
  snapshots: {
    implementation: [
      ['src/PatchView.tsx', '<SnapshotBlend', 'Save snapshot'],
      ['src/morph.ts', 'n.automation', 'current.cables.some', "key==='scene'"],
    ],
    tests: [
      [
        'presets.test.ts',
        '快照插值',
        'morph(destination,first,last,0.25)',
        'middle.patch.cables',
        'patchVoice.automation',
      ],
      ['presets.browser.mjs', '混合操作', 'Blend snapshots', 'Apply blend', 'applied.project,expected'],
    ],
  },
  panicbutton: {
    implementation: [
      ['src/main.tsx', 'panicMidi()', "e.key==='F8'", 'aria-label="Panic"'],
      ['src/patchAudio.ts', 'function panicMidi(', 'channel<16', '[64,120,123]'],
    ],
    tests: [
      ['presets.test.ts', '模拟 MIDI', 'panicMidi(', 'length:16', '[64,120,123]'],
      ['presets.browser.mjs', '紧急停止', 'Panic', 'window.peak()===0', 'sent.slice(cleared+1,cleared+49)'],
    ],
  },
  savestateloader: {
    implementation: [
      ['src/main.tsx', '<ProjectSlots'],
      ['src/Presets.tsx', 'length:8', 'localStorage.setItem(slot(i)', 'validateProject(JSON.parse(data))'],
    ],
    tests: [
      [
        'presets.browser.mjs',
        '存档操作',
        'Project slots',
        'Save slot',
        'Load slot',
        'loaded.project,original.project',
        'Deletion requires a second click',
      ],
    ],
  },
}
const compact = (text) => text.replace(/\s+/g, '').replaceAll('"', "'")
function markers(id, path, needles) {
  const text = compact(read(path))
  for (const token of needles)
    if (!text.includes(compact(token))) throw Error('Recheck ' + id + ' in ' + path + ' · ' + token)
}
for (const [id, { implementation, tests }] of Object.entries(workflows)) {
  for (const [path, ...tokens] of implementation) markers(id, path, tokens)
  for (const [path, , ...tokens] of tests) {
    markers(id, 'tests/' + path, tokens)
    if (!/\b(?:assert[.(]|self\.assert\w+\()/.test(read('tests/' + path)))
      throw Error('Missing assertions in ' + path)
  }
  if (details.has(id) && details.get(id).test !== tests[0][0])
    throw Error('Review primary evidence for ' + id)
  refs[id] = tests.map(([name, label]) => test(label, name)).join(' · ')
}
const verified = []
const rows = new Map()
for (const line of reviewed.trim().split('\n').filter(Boolean)) {
  const [, target, status, note] = line.match(/^(\S+) (\S+)(?: (.+))?$/u) ?? []
  const detailed = status === '专项'
  if (!target || (detailed ? !!note : !labels.includes(status) || !note) || line.includes('|'))
    throw Error('Malformed row ' + line)
  const [raw, kind = raw] = target.split('=')
  const id = raw.toLowerCase()
  if (rows.has(id)) throw Error('Duplicate review ' + id)
  if (kind === '-' && Object.keys(specs).some((k) => k.toLowerCase() === id))
    throw Error('Review newly registered node ' + id)
  if (status === '缺项' && kind !== '-') throw Error('Missing rows must not claim a mapping: ' + id)
  let name, proof
  if (kind === '-') {
    if (status !== '缺项') throw Error('Unexpected missing status ' + id)
    name = '—'
    proof = '无'
  } else if (kind === '+') {
    const entry = actionMap[id]
    if (!entry) throw Error('Missing operation ' + id)
    const [title, path, marker, kinds = []] = entry
    uses(path, marker)
    name = [title, ...kinds.map(checkKind)].join(' · ')
    proof = evidence(kind, id, entry)
  } else {
    name = checkKind(kind)
    const title = specs[kind].name
    if (title.toLowerCase().replace(/[^a-z0-9]+/g, '') !== kind.toLowerCase())
      name = title.replaceAll('|', '&#124;') + '<br>' + name
    proof = evidence(kind, id)
  }
  if (detailed) {
    const v = details.get(id)
    if (!v) throw Error('Missing verification ' + id)
    if (id === 'cliplauncher') name += ' · ' + checkKind('audioClipLauncher')
    verified.push(id)
    rows.set(id, {
      status: v.partial === true ? '部分' : '节点',
      name,
      note: v.result + ' ' + v.gap,
      proof: '[专项 ' + verified.length + '](verification.md#' + id + ')',
    })
  } else rows.set(id, { status, name, note, proof })
}
if (details.size !== 60 || verified.length !== 60)
  throw Error('Expected the 60 entries of the original review')
for (const id of soundCases) if (!rows.has(id)) throw Error('Sound test without a review row ' + id)
const ordered = groups.flatMap((g) => categories[g])
if (
  rows.size !== ordered.length ||
  new Set(ordered).size !== ordered.length ||
  ordered.some((id) => !rows.has(id))
) {
  throw Error(
    'Unreviewed upstream entries: ' +
      ordered.filter((id) => !rows.has(id)).join(', ') +
      ' / obsolete reviews: ' +
      [...rows.keys()].filter((id) => !ordered.includes(id)).join(', '),
  )
}

const regular = groups.filter((g) => g !== '_HIDDEN' && g !== 'Effect').flatMap((g) => categories[g])
const total = (ids, label) => ids.filter((id) => rows.get(id).status === label).length
const recent = Object.keys(workflows).filter((id) => details.has(id))
if (recent.length !== 5 || Object.keys(workflows).some((id) => !rows.has(id)))
  throw Error('Check workflow evidence coverage')
const suites = new Set(
  Object.values(workflows).flatMap(({ tests }) =>
    tests.map(([name]) => name).filter((name) => name.endsWith('.browser.mjs')),
  ),
)
const upstream = 'https://github.com/BespokeSynth/BespokeSynth/blob/' + version
const report = [
  '# WIRELUDE · ' + verified.length + ' 项功能核验',
  '',
  '对照 Bespoke Synth ' +
    version +
    ' 复查首轮标为部分实现的 ' +
    verified.length +
    ' 项。其中 ' +
    total(verified, '节点') +
    ' 项已覆盖所列核心流程' +
    (total(verified, '部分') ? '，' + total(verified, '部分') + ' 项仍为部分实现' : '') +
    '。[完整清单](parity.md)共 ' +
    ordered.length +
    ' 项。测试只验证列出的行为，未验证整套音色、界面、API 或工程兼容性。',
  '',
  '控制、媒体与现场操作的补充核验包括 ' +
    recent.map((id) => '[' + id + '](#' + id + ')').join('、') +
    '。每项都列出对应源码、操作入口、用例和限制。',
  '',
  '运行 `npm run test:studio` 复查单测、构建和浏览器行为。完成构建后，也可单独运行本轮浏览器专项。',
  '',
  '```sh',
  ...Array.from(suites, (name) => 'node tests/' + name),
  '```',
  '',
  'OSC 回环测试另见[本机说明](native.md)。可选源码对照先运行 `node scripts/verify-source.mjs --fetch`，再运行 `npm run test:reference`。核对用的上游源码保存在忽略目录 .wirelude/reference，工作站不加载这些文件。',
  '',
  '源码对照核对 62 份文件的指纹及 60 处类注册。[控制对照](../tests/control-reference.mjs)在临时目录编译 6 个方法，比对 M185、Pulse Flag、Grid Sliders 与 Curve Looper，需 C++17 编译器和模拟时钟。[媒体对照](../tests/media-reference.mjs)按原始常量核对 NoteSinger 的频带中心、Q 值与力度，以及脉冲检测、音频切片和测试信号。其余项按标记版本的源码行为设计用例。没有启动完整 Bespoke 桌面宿主、连接实体控制器或进行盲听。',
  '',
  '可另行执行 `node tests/vinyl-reference.mjs --fetch`。该[转速对照](../tests/vinyl-reference.mjs)需 C11 编译器和浏览器，临时编译经指纹核对的 xwax 文件，比较 24、44.1、48、96 kHz 的合成立体声信号。有效块的速度比误差须小于 0.000002。关于歌单速度，请参阅同期的 [MidiReader.cpp](' +
    upstream +
    '/Source/MidiReader.cpp)，该文件未包含在上述指纹清单中。',
  '',
  '<a id="sound-cases"></a>',
  '',
  '## 音色与效果器专项',
  '',
  '0.6 和 0.7 增加实录音色、处理与测量模块。它们用于补齐声音制作流程，单独验证，不计入上游模块数量。',
  '',
  '| 上游对照 | WIRELUDE 新增能力 | 复核 |',
  '| --- | --- | --- |',
  '| Sampler、Sample Player | [实录音色](instruments.md)的多层力度、交替演奏、延音与离线导出 | [逐音区解码与渲染](../tests/acoustic.browser.mjs) |',
  '| Distortion、Gain Stage | [磁带、电子管、晶体管](tape.md)的非线性处理与抗混叠 | [过采样频谱](../tests/tape.browser.mjs) |',
  '| Freeverb、Panner | [卷积与立体定位](space.md)，模型和外部脉冲响应 | [反射、耳间延迟和距离衰减](../tests/space.browser.mjs) |',
  '| Compressor、Output | [母带处理](space.md)，电平、响度、预读与峰值控制 | [已知电平的合成信号](../tests/space.browser.mjs) |',
  '| Pitch Shift、Pitch Chorus | [低延迟模式与整链性能](latency.md) | [四种采样率](../tests/pitch-latency.browser.mjs) |',
  '| 听感评测 | [ABX 盲听](listening.md)，工程、实录音色与本地音频 | [盲标、统计和工程不变性](../tests/listening.browser.mjs) |',
  '| Output、Gain Stage | [真峰值保护、平滑切换与过载定位](safety.md) | [监听与离线输出](../tests/safety.browser.mjs) |',
  '| Sampler、Sample Player | [SFZ、SF2、自制音区与踏板](instrument-lab.md) | [导入、打包、重载和演奏](../tests/instrument-lab.browser.mjs) |',
  '| EQ、Compressor、Recorder | [动态均衡、分段压缩、分轨、延迟补偿](mix-tools.md) | [频响与同步](../tests/mix-tools.browser.mjs) |',
  '| VST Plugin | [本机插件桥](mix-tools.md) | [Windows 测试插件往返](../tests/vst3-native.mjs) |',
  '| Agent 反馈 | [混音检查与复测](feedback.md) | [MCP、CLI、离线网页与等响度文件](../tests/feedback.browser.mjs) |',
  '',
  '构建后运行 `npm run test:production`、`npm run test:mix`。VST3 测试单独执行。`npm run test:mix` 覆盖其余四项。 新算法与自带录音不属于下表的原生逐样本比较，性能数据不代表声卡往返延迟。',
  '',
  '本组在[完整对照表](parity.md)中覆盖 ' +
    soundCases.size +
    ' 项，其中 Freeverb、Pitch Chorus 也属于下列首轮核验。测量使用脉冲、噪声和合成测试信号。逐样本比较只适用于列出的参数组合，不能说明两套工作站的所有音色一致或哪套更悦耳。',
  '',
  '| 模块 | 核验内容 | 主要边界 |',
  '| --- | --- | --- |',
  '| 振荡器、失真、位深 | [波形与传递曲线](../tests/tone-reference.mjs)对照五种周期波形、七种失真曲线和五组位深及保持长度。[音色试听](../tests/sound-bank.browser.mjs)另查频谱、音量、预设差异、试听和撤销。 | 波形只比较周期内的选定相位，排除噪声与跳变点。失真对照关闭去直流。浏览器限带、最终混音与主观音色未作原生对照。 |',
  '| 鼓、弦与 FM | [鼓声](../tests/drums.browser.mjs)测量下滑音高、高频能量、互斥、旧工程和 WAV 输出。[弦模型](../tests/strings.browser.mjs)比较七种激励、基频与衰减，并检查联动 FM 边带。[调频路由](../tests/fm-browser.mjs)另查包络、调制和松键。 | 测量 WIRELUDE 自身的合成输出与兼容路径，未做上游逐样本比较。 |',
  '| 移调与和声 | [频谱测试](../tests/pitch-shift.browser.mjs)在 24、44.1、48、96 kHz 检查五组稳态单音的移调误差低于 0.05 音分，并验证复音、声道隔离、越界频率、比例自动化和旧工程。 | 误差上限针对选定的单音探针。复音测的是目标频率能量，未用人声或鼓组作听感盲测。 |',
  '| 压缩与延迟 | [解析测量](../tests/dynamics.browser.mjs)检查峰值联动、起落曲线、预读和延迟回送。[原生对照](../tests/dynamics-reference.mjs)使用 128 帧双声道块，核对四种采样率下的增益变化、延迟、同步、反相和输入开关。 | 对照固定参数下的处理方法，未复现上游完整的调度、图内反馈或滑杆平滑。 |',
  '| 房间混响 | [浏览器测试](../tests/room.browser.mjs)比较新旧模式、预延迟、滤波、冻结与实时切换。[原生对照](../tests/room-reference.mjs)编译 Freeverb 库，对照四档采样率下的 20 组输出。 | 使用双声道。混合量为 1，预延迟和高通为 0，尾音时长为 1.75 秒，音色旋钮为 20 kHz。固定延迟点数在更高采样率下对应更短的时间。 |',
  '| 均衡、滤波与多抽头延迟 | [浏览器测试](../tests/filters.browser.mjs)比较界面频响曲线与脉冲测量，另测自动化、实时回放与反馈。[原生对照](../tests/filters-reference.mjs)在 44.1、48、96 kHz 比较八段均衡、八种二阶响应、四阶低通和四个共享抽头。 | 编译上游滤波类、均衡初始化、延迟抽头和声像方法，使用测试宿主的环形缓存。四阶滤波按双精度计算。过载限幅、高通扩展和不同的块长未纳入原生对照。 |',
  '',
  '先构建便携版，再在项目根目录运行浏览器测试。以下清单含旧模式回归用例。',
  '',
  '```sh',
  ...[...soundTests].filter((name) => !name.endsWith('-reference.mjs')).map((name) => 'node tests/' + name),
  '```',
  '',
  '原生对照另需 C++17 编译器与 Chrome。使用 `--fetch` 会联网获取指定版本的源码并校验指纹，编译目录在测试结束后清理。离线可将该参数替换为上游仓库的 `Source` 目录，混响测试则传入 `libs/freeverb`。',
  '',
  '```sh',
  ...[...soundTests]
    .filter((name) => name.endsWith('-reference.mjs'))
    .map((name) => 'node tests/' + name + ' --fetch'),
  '```',
  '',
]
for (const [i, id] of verified.entries()) {
  const v = details.get(id)
  const row = rows.get(id)
  report.push(
    '<a id="' + id + '"></a>',
    '',
    '## ' + (i + 1) + ' · ' + id + ' · ' + row.status,
    '',
    '- [' + v.file + '](' + upstream + '/Source/' + v.file + ') ' + v.target,
    '- ' + row.name.replaceAll('<br>', ' ') + '　' + v.result,
    '- ' + (workflows[id] || soundCases.has(id) ? refs[id] : test('验证用例', v.test)) + '　' + v.check,
    '- **边界**　' + v.gap,
    '',
  )
}
const reportPath = 'docs/verification.md'
if (process.argv.includes('--check')) {
  if (read(reportPath) !== report.join('\n')) throw Error('Outdated ' + reportPath)
} else writeFileSync(file(reportPath), report.join('\n'))
const lines = [
  '# WIRELUDE 与 Bespoke Synth ' + version + ' 模块对照',
  '',
  '[查看 ' +
    verified.length +
    ' 项专项核验与复现步骤](verification.md)。其中 ' +
    total(verified, '节点') +
    ' 项已覆盖所列核心流程，各项仍有范围限制。',
  '',
  '逐项核对 [ModuleFactory](' +
    upstream +
    '/Source/ModuleFactory.cpp) 与 [EffectFactory](' +
    upstream +
    '/Source/EffectFactory.cpp) 的注册标识，参考[官方手册](https://www.bespokesynth.com/docs/)和[上游功能说明](' +
    upstream +
    '/autodoc/module_documentation.json)。[库存快照](inventory.json)包含 ' +
    regular.length +
    ' 个常规模块、' +
    counts.Effect +
    ' 个效果和 ' +
    counts._HIDDEN +
    ' 个隐藏项。隐藏项单列，可能含内部工具和实验功能。',
  '',
  'WIRELUDE 目前注册 ' +
    Object.keys(specs).length +
    ' 种[图节点](../src/patch.ts)。在 Find module 中搜索表内的代码名，或按给出的菜单路径操作。界面名称与代码名差异较大时两者并列。多项可共享入口，同一任务也可能需要多个节点。表中数量按上游条目统计，不能换算成功能或音质还原率。',
  '',
  '## 对接方式',
  '',
  '| 上游范围 | 条目 | ' + labels.join(' | ') + ' |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
]
for (const [name, ids] of [
  ['常规', regular],
  ['Effect', categories.Effect],
  ['隐藏', categories._HIDDEN],
  ['合计', ordered],
]) {
  const values = labels.map((label) => total(ids, label))
  if (values.reduce((a, b) => a + b, 0) !== ids.length) throw Error('Unclassified entries in ' + name)
  lines.push('| ' + [name, ids.length, ...values].join(' | ') + ' |')
}
lines.push(
  '',
  '- **节点**提供所列核心操作。**部分**表示还缺少该操作的关键步骤。即使核心流程已覆盖，算法、调节范围、设备支持和交互方式仍可有差异。未做逐参数对照或等响盲听。',
  '- **整合**通过其他节点、接线或菜单完成部分任务。**外接**依赖浏览器授权、外部设备或单独启动的本机脚本。**缺项**表示没有找到直接实现。',
  '- 音符表情字段只在支持它们的下游生效。采样检测可以使用接入的现场输入或导入的文件。采样素材在浏览器本地保存，普通工程 JSON 仅引用采样。',
  '- 本机版的 [MIDI 入口](../src/MidiHub.tsx)可学习 7 位 CC 和成对的 14 位 CC。参数自动化仅适用于[已声明的调制目标](../src/PatchTools.tsx)。便携 HTML 可回放已保存的脚本事件，不能接通本机 Python、OSC、同步或 VST3 服务。',
  '',
  '## 怎样读证据列',
  '',
  '链接指向可复查的用例或实现，生成清单时不执行测试。未注明专项用例的行为均待单独验证。所有条目均未据此验证与上游工程、预设、脚本、硬件或音质兼容。',
  '',
  '- [注册](../tests/patch.test.ts)检查默认参数、校验与端口，**源码**仅表示查到实现。**图**、**图与 MIDI**检查事件路由、段落或文件往返。',
  '- [事件范围](../tests/events.test.ts)覆盖各节点参数边界、可重复性及输出范围。**事件用例**另有该节点的直接调用，仍只覆盖特定输入。**检测**使用合成信号，**网格**检查格点或时钟，**模拟**使用虚拟消息或端口。',
  '- [效果](../tests/effects-browser.mjs)和[音源与调制](../tests/voices.browser.mjs)在浏览器内渲染测试信号。[音色与效果器专项](verification.md#sound-cases)列出 ' +
    soundCases.size +
    ' 个条目的频谱、脉冲或控制核验，以及哪些测试编译了上游代码。没有用听感评分检验同名算法。',
  '- **脚本**、**录音**链接到专项浏览器测试。**回环**验证本机 UDP，**时钟**涵盖模拟 MIDI 与可选本机 Link 测试，**乐器与效果桥**测试内置正弦乐器与增益。第三方插件、真实硬件及跨机器时延均未验证。',
  '',
  '本机功能的安装和验证见[本机脚本及 OSC](native.md)、[外部时钟](sync.md)和[VST3 实时桥](plugin.md)。',
)
for (const group of groups) {
  const ids = categories[group]
  lines.push(
    '',
    '## ' + (group === '_HIDDEN' ? '隐藏项（_HIDDEN）' : group) + ' · ' + ids.length,
    '',
    '| Bespoke 标识 | WIRELUDE 入口 | 方式 | 实际能力与已知差异 | 证据 |',
    '| --- | --- | --- | --- | --- |',
  )
  for (const id of ids) {
    const { name, status, note, proof } = rows.get(id)
    lines.push('| ' + [code(id), name, status, note, proof].join(' | ') + ' |')
  }
}
const extras = Object.keys(specs)
  .filter((kind) => !covered.has(kind))
  .sort()
lines.push(
  '',
  '## 复查与更新',
  '',
  '另有以下注册名没有作为对照表的主入口或接线组成项单列。它们不计入上游条目，也不代表独有功能。',
  '',
  extras.map(code).join('、') || '无',
  '',
  '在项目根目录执行 ' +
    code('node scripts/parity.mjs') +
    '，从本地库存和注册表重建此文件。执行 ' +
    code('node scripts/parity.mjs --check') +
    ' 只核对内容。若升级上游版本，先审阅[库存提取脚本](../scripts/inventory.mjs)和注册变化，再修改[逐项说明](../scripts/parity.mjs)。生成器检查重复、遗漏、入口、引用和已注册名称。对本轮 ' +
    Object.keys(workflows).length +
    ' 项还会检查对应源码和测试中的关键语句。行为描述仍需人工复核。',
  '',
)
const result = lines.join('\n')
if (process.argv.includes('--check')) {
  if (!existsSync(file(output)) || read(output) !== result)
    throw Error('Outdated docs/parity.md. Run node scripts/parity.mjs.')
} else {
  writeFileSync(file(output), result)
}
console.log(output, ordered.length, 'entries,', Object.keys(specs).length, 'registered kinds')
