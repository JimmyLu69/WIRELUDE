# WIRELUDE · 音色库与效果器

0.6 增加了[实录乐器](instruments.md)、[模拟磁带和低延迟移调](tape.md)、[卷积混响、空间与母带处理](space.md)以及[ABX 盲听](listening.md)。新音色库提供 39 个乐器音色和 54 个效果预设。下文保留 0.5 引入的测试案例。

Open **Sound library** from the project menu, the waveform button or **⌘K / Ctrl+K**. Select an instrument to hear a single note. In **Effects**, compare **Dry** and **Processed**. **Match level** only changes the preview. To change a connected module in place, open its inspector and use **Original**, **Preview** and **Apply**. **F8** stops audio and releases held notes.

![WIRELUDE Sound library with the Seven skies preset playing](sound-library.png)

## 用一分钟听出差别

启动本机工作站后打开[音色库](http://127.0.0.1:4317/#sounds)。也可以下载 [Wirelude.html](https://github.com/JimmyLu69/WIRELUDE/releases/latest/download/Wirelude.html)，用 Chrome 或 Edge 打开，从工程菜单进入。点击音色才会发声。

| 操作 | 听什么 |
| --- | --- |
| 将音高保持在 A3，依次点 **Hollow reed** 和 **Seven skies** | 前者是单声部窄脉冲，后者让七个略有音差的锯齿波铺向两侧。戴耳机听起音、左右声道和松键后的余音。 |
| 点 **Steel**，在 A2 和 A4 间切换 | 注意拨弦瞬间的高频和随后较长的共振。进入模块还能改变拨弦位置，或将其他音源送入音频输入做共振。 |
| 切到效果器，点 **Blue hall**，来回切换干声和处理声 | 固定的短测试音之后会出现一段扩散的尾音。比较 **Prism taps** 的四次独立回声，留意左右声像。 |
| 选 **Wave prism**，先打开再关闭电平匹配 | 先比较音色变化，再判断实际的输出增益。峰值保护在两次试听中都有效。 |

试听在独立的 48 kHz 双声道缓冲区中渲染 2.4 秒。乐器用一个持续 0.77 秒的音，效果器默认使用相同的左右不等幅测试音，也可以切换到实录单音。电平匹配按首秒双声道 RMS 计算，调整幅度有上限，峰值最多为 0.5。它不等同于感知响度匹配。波形图显示本次渲染每段的峰值。试听遵守主静音，不写工程。长混响会在试听末尾淡出，请用工程回放确认实际尾音。

## 加入工程

- 音色库原有 27 个合成器音色与 36 个效果预设，在 0.6 增加 12 个实录乐器预设和 18 个新效果预设。点击添加模块，将选中的参数带入接线图。必要时把音符接到乐器，再把音频经效果器接到输出。
- 想保留已有接线，可以选中原模块，在侧栏试听并应用预设。操作会换掉该模块的整组参数，保留节点 ID、接线、自动化和乐句。一次撤销即可还原。试听使用独立测试信号，其他模块和调制连线的实际效果要在工程中判断。
- 编曲页的贝斯、主音和铺底各增加 5 个快捷音色。打击乐可选 Studio、Sub、Tight 和 Broken 四套鼓。接线图中的鼓合成器可单独设置八个鼓垫的音高、噪声、滤波、声像和包络，支持分路输出。编曲页仍沿用四行鼓谱。
- 升级前备份工程。旧工程缺少新字段时沿用之前的振荡器、鼓、拨弦和移调路径。效果器可选旧模式。频谱移调按采样率采用 1024、2048 或 4096 帧分析窗，在测试的四种采样率下高音质模式的移调分量约延迟 43–46 毫秒，低延迟模式约 11–12 毫秒，直通声保持原时序。
- [Agent 接入](agents.md)支持查询同一套预设。执行 `npm run cli -- modules oscillator` 或调用 `wirelude_modules` 并传入 `{"kind":"oscillator"}`。找到目标音色，把返回的 `set` 放进已有节点的 `module` 提议。升级后重启本地 Node 服务及已连接的 MCP 客户端。

## 如何验证

用同一组输入对照 [Bespoke Synth v1.3.0](https://github.com/BespokeSynth/BespokeSynth/tree/v1.3.0/Source) 的指定算法。下表记录 Windows、MSVC 和 Edge 的一次实测，误差为所测浮点输出的最大绝对差。其他编译器和浏览器可能略有不同。

| 测试组 | 组数 | 最大绝对差 | 核验范围 |
| --- | ---: | ---: | --- |
| 波形、失真与位深 | 72 | 8.19 × 10⁻⁶ 以下 | 五种周期波形的指定相位、七条传递曲线和十组位深测试 |
| 压缩和延迟 | 48 | 1.57 × 10⁻⁶ 以下 | 四档采样率，双声道分块输入 |
| Freeverb | 20 | 1.22 × 10⁻³⁵ 以下 | 脉冲、宽度、噪声、单声道与冻结，固定扩展参数 |
| EQ、滤波和多抽头延迟 | 42 | 1.39 × 10⁻⁶ 以下 | 三档采样率，八段均衡、二阶响应、四阶低通、共享延迟线 |

浏览器测试独立检查合成输出、预设差异、清除试听、写入和撤销。原生对照覆盖表中 182 组输入，不能推断完整音频链路逐样本一致。调频、拨弦、鼓和频谱移调主要做声学指标与行为测试。尚无听感盲测结果。详见[逐项方法与限制](verification.md#sound-cases)。

```sh
npm ci
npm run build
npm run test:sound
```

可选的 `npm run test:sound-reference` 会下载上游指定源码并核对哈希，需要网络、Chrome 与 C++17 工具链。Windows 使用 Visual Studio C++ Build Tools。使用 Edge 时先在 PowerShell 设置 `$env:BROWSER='msedge'` 和 `$env:WIRELUDE_BROWSER='msedge'`。该对照步骤与运行工作站分离，工作站无需安装 Bespoke 或下载其音色。
