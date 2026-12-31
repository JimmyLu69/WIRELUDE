# 实录乐器与室内乐合奏

从工程菜单打开 **音色库**，或在本地服务运行时打开[试听页](http://127.0.0.1:4317/#sounds)。按小键盘改变音高，切换力度 24、72、127，关闭电平匹配即可听到力度带来的音量变化。打开匹配，更容易比较击键与运弓的音色。效果器页的输入菜单可选择任意一种内置乐器。

![音色库中的立式钢琴与试听键盘](acoustic-library.png)

## 2.6.3 弦乐和长笛

在制作时间线给小提琴、弦乐组或大提琴音符选短弓，给小提琴或弦乐组选拨奏，给大提琴选震弓，给长笛选断奏。展开演奏法可看录音文件、片段序号、根音、移调与校正音分、力度层和轮换。弦乐新增两层实录，长笛断奏四层，具体覆盖按根音不同。中间力度可混合邻层。呼吸、指尖和换弓噪声由模型补充。实录的音程过渡需要提供相应的音区，缺失时检查器会标记回退。

317 个单音取自 [Versilian Studios VSCO 2 Community Edition](https://versilian-studios.com/vsco-community/) 的 [固定版本](https://github.com/sgossner/VSCO-2-CE/tree/52ceb8232052f43e60090dbdccc6eff7d0252ac2)，使用 CC0 1.0。处理包括裁切、重采样、高通、淡变、增益校准和估算音高校正。保留录音本身的颤音。可使用 Python、NumPy、SciPy 和支持 Vorbis 的 soundfile 运行 `python scripts/articulations.py path/to/VSCO-2-CE`。源目录和校验值见 [manifest](../public/instruments/manifest.json)。现有竹笛、古琴等素材保留[各自署名及许可](../public/isolated/CREDITS.txt)。

## 使用现有乐句

- 在编曲页选择贝斯、主音或铺底，打开第一个设备的预设菜单，选择一种乐器。音符、音量、声像和延迟发送保留。选择合成器预设可以切回原引擎。鼓轨保留鼓组选择。
- 在接线图的 **Patches** 菜单选择 **Chamber ensemble**，用现有乐句驱动低音提琴、立式钢琴、大提琴组，与原来的鼓轨一起送入处理链。此操作替换整个接线图，可一次撤销。试听时可先旁通位置、磁带、混响和母带节点，再分别打开。
- 要独立搭建，可以连接 **Track notes** 或 **Live keys → Acoustic instruments → Output**。选择对应乐器后调节起音、释放、力度曲线、动态范围和高频。按键、松键、弯音、调制与工程调音均由原有演奏引擎调度。
- 乐器库可以在断网状态下播放。单文件版内嵌录音，本地服务器版在首次使用某种乐器时从同一台电脑读取对应文件。较慢的设备首次载入钢琴需等待解码。建议演出前先触发一次，参见[性能实测](latency.md)。

## 录音与映射

| 乐器 | 编曲轨 acoustic | 模块 instrument | 实录范围 | 根音数 | 同键最多力度层 | 录音数 |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| 立式钢琴 | 1 | 0 | A0–C8 | 23 | 3 | 69 |
| 低音提琴拨弦 | 2 | 1 | E1–B3 | 14 | 2 | 40 |
| 独奏小提琴 | 3 | 2 | G3–C7 | 15 | 2 | 30 |
| 大提琴组 | 4 | 3 | C2–F5 | 13 | 2 | 27 |
| 长笛 | 5 | 4 | C4–C7 | 10 | 2 | 19 |
| 音乐会竖琴 | 6 | 5 | E1–F7 | 23 | 1 | 23 |
| 小提琴组 | 7 | 6 | G3–D6 | 11 | 2 | 22 |
| 大提琴组拨弦 | 8 | 7 | C2–F5 | 13 | 2 | 52 |
| 单簧管 | 9 | 8 | D3–F6 | 11 | 3 | 33 |
| 小号 | 10 | 9 | F3–C6 | 10 | 2 | 20 |

合计 335 份立体声单音。没有单独录制的键使用最近根音变调，超出实录范围时仍可发声，极端移调的音色可能不自然。不同根音的力度层和演奏轮次可能不同。力度会控制增益和相邻层的等功率混合。轮替使用同键同层的其他录音。持续弓弦、管乐的长音使用交叠淡化后的延音循环。钢琴、竖琴和拨弦使用有限长度的衰减录音。没有独立录制延音踏板与离键机械声。

## Agent 操作

使用 `wirelude_modules` 查询 `{"template":"chamber"}` 得到完整接线图，或传入 `{"kind":"acoustic"}` 获取 12 个可编辑预设。终端可运行 `npm run cli -- template chamber`。先读取工程和锁定状态，在草案中应用所选操作。下例将编曲页主音改为钢琴。编曲轨取 0 可恢复合成器。接线图模块的编号从 0 起。

```json
[{"op":"track","track":"lead","set":{"acoustic":1,"attack":0.002,"release":0.34,"cutoff":15700,"resonance":0.71,"lfoTarget":"off"}}]
```

## 来源与复现

[Versilian Studios VSCO 2 Community Edition](https://versilian-studios.com/vsco-community/) 的录音采用 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。钢琴由 Ivy Audio 的 Simon Dalzell 录制。感谢参与录制的音乐家和工程师。音源的 CC0 声明与本项目的 GPL-3.0-only 代码许可分别适用。

使用[锁定版本的原始单音](https://github.com/sgossner/VSCO-2-CE/tree/52ceb8232052f43e60090dbdccc6eff7d0252ac2)，保留原有目录，在项目根目录用 Python 3.10、NumPy 2.2.6、SciPy 1.15.3、SoundFile 0.14.0 执行 `python scripts/instruments.py <VSCO-2-CE目录>`。日常构建不需要 Python 或原始库。[处理脚本](../scripts/instruments.py)按原键位图及基频核对映射，裁剪首尾、滤除次声、校准电平并生成 44.1 kHz 立体声 Vorbis 音源。单簧管文件名中的 F#5 实测为 F6 附近，按 MIDI 89 映射。[清单](../public/instruments/manifest.json)记录各组来源、数量和本次编码文件的 SHA-256。不同编码运行的 Ogg 序列号可能不同。

## 验证

运行 `npm run build` 后执行 `npm run test:production`。[音源测试](../tests/acoustic.browser.mjs)逐个检查 335 份录音的声道、采样率、有限值、起音能量及循环边界，渲染全部 10 件乐器，验证编曲页选择、撤销和合成器切换。基频测试使用 A4，24、44.1、48、96 kHz 均检查轻、中、重力度，换算增益后仍要求波形存在差别。长音覆盖 3 秒后的持续与松键，拨弦覆盖连续击键与关掉轮替后的复现。另以同一钢琴检查四种新处理器的干声与输出差异。真实硬件与主观偏好仍需另外测试。
