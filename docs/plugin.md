# WIRELUDE 本机 VST3 乐器与效果桥

在本机 Studio 的模块图里，把音频或音符接入 **VST3 bridge**，交给单独运行的 Python 进程处理，再将立体声返回接到下游模块。浏览器与脚本只通过本机回环地址通信。独立 HTML、正常网页播放和 WAV 导出均不依赖 Python 安装。

## 先验证连接

项目根目录使用 Python 3.10 以上版本。Windows PowerShell 示例中，已有隔离环境时跳过第一行。

```powershell
python -m venv .wirelude/native-venv
$py = ".\.wirelude\native-venv\Scripts\python.exe"
& $py -m pip install --only-binary=:all: "pedalboard==0.9.26" "websockets==15.0.1"
& $py -B scripts/plugin.py --gain-db -6
```

这两个可选依赖分别是 [Pedalboard（GPLv3）](https://github.com/spotify/pedalboard) 和 [websockets（BSD-3-Clause）](https://pypi.org/project/websockets/15.0.1/)。若计划随产品分发本机依赖，请先核对各自的许可证。

最后一条命令只加载 Pedalboard 内置增益，不查找本机插件。每次启动在 `127.0.0.1` 上分配临时端口，终端会显示包含 `code` 的一行 JSON。将双引号中的连接码留在本机。它在本次 Python 进程存续期间有效。

1. 在本机 Studio 新建 VST3 bridge。把信号源接到该模块，再接到输出。暂时移除直通输出的并行线路，避免原声掩盖效果。
2. 点击 Play。选中桥接模块，把刚才的连接码粘到 **Plugin pairing code**，点击 **Connect plugin**。连接完成前返回保持静音。
3. 连接后应显示 **Connected · Gain -6 dB**。默认发送和返回增益各为 1，返回幅度约减半。先用较低的监听音量测试。
4. 点击 **Disconnect plugin**，或停止播放。图结构重建也会关闭连接。下次播放需要重新点击连接。用 Ctrl+C 关闭 Python 脚本。

服务端只接受指定工作站端口上的本机 HTTP 页面，拒绝跨站页面和缺失 Origin 的连接。Studio 使用自定义端口时，为脚本加 `--studio-port 实际端口` 或设置 `WIRELUDE_PORT`。每个进程仅接受一个已配对连接。连接码不会保存到工程或分享文件中。详见 [websockets 的 Origin 检查](https://websockets.readthedocs.io/en/15.0.1/reference/sync/server.html)。

## 使用已安装的效果

只在确认信任该插件后运行以下命令。使用具体插件的绝对路径，工具不会扫描硬盘或从工程中获取插件路径。

```powershell
$fx = "C:\Path\To\YourEffect.vst3"
& $py -B scripts/native.py vst-info $fx
& $py -B scripts/plugin.py --plugin $fx
```

以上两条都会在 Python 进程中加载插件原生代码。若插件包包含多个效果，增加 `--name "效果名"`。按 `vst-info` 返回的参数名设置初值，如 `--set mix=0.35`，可重复指定。归一化范围为 0 到 1。参见 [Pedalboard 插件接口](https://spotify.github.io/pedalboard/reference/pedalboard.html)。

若要在工作站里调节参数，启动时用 `--control mix` 明确指定允许写入的参数名，最多 24 个。配对后滑条旁的数值由插件实际回报，修改只在当前插件进程内有效。默认不向浏览器开放参数。

## 演奏乐器

先验证音符通道。把 MIDI controller 或 Track notes 的输出接到 VST3 bridge 的 events 输入，桥的输出接 Output。运行下行命令，播放、配对后按下再松开键盘。内置测试正弦乐器将持续到松键。

```powershell
& $py -B scripts/plugin.py --test-instrument
```

使用自己已经安装且信任的本机乐器时，改用以下命令。连接在乐器模式下只传输音符，音频输入不送出。音符带通道、整音高和力度，按 512 帧音频块传送，块内保留起止的采样位置。每块最多 128 条 MIDI 消息，过密的事件会顺延。此桥还未传送连续弯音、踏板和 CC。

```powershell
$instrument = "C:\Path\To\YourInstrument.vst3"
& $py -B scripts/native.py vst-info $instrument
& $py -B scripts/plugin.py --instrument $instrument
```

## 录制与导出

- 支持立体声效果。音频按每声道 512 帧传输，返回端先缓存三块，48 kHz 下这部分约 32 毫秒。Buffer 显示回传启动时估算的缓冲帧数。将实测总往返帧数填入 Latency compensation，可让工作站自动延后并联原声。更改此项会重建图，需要重新配对。浏览器主线程、插件内部缓冲和本机调度仍会影响实际延迟。
- 为防止无声漏轨，工程里有未旁通的实时桥时，离线导出会报错。若要保留效果，可在返回后接录音模块，把录下的素材交给采样播放器，并移除或明确旁通原桥。仅旁通会保留干声。另可按[离线处理说明](native.md)单独处理已有 WAV。
- 实时桥不能打开原生插件界面、携带许可证或在他人的电脑上自动恢复已加载插件。实时连接依赖本机插件、其授权及系统兼容性。

## 验证范围

```powershell
& $py -B tests/plugin_test.py
node tests/plugin-browser.mjs
```

协议测试覆盖错误来源、无来源、错误连接码、立体声分块、MIDI 事件与错误帧长。浏览器测试使用临时本机网页、真实 AudioWorklet 和 Python 进程，验证显式连接、增益往返、定时音符、按键与松键、断开静音和离线导出拦截。将 `WIRELUDE_BROWSER` 环境变量设为 `msedge` 可切换到 Edge。两个浏览器均已用内置 Gain 和测试正弦乐器验证。

可选的 [Windows 原生测试](mix-tools.md#可重复验证) 另行编译和加载自建 VST3 效果插件，验证浏览器实时调参、插件回读和音频往返。验证范围不含第三方插件、外部硬件或音频接口的实际延迟。
