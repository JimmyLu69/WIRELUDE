# WIRELUDE 外部时钟

本机工作站可跟随脚本主时钟、MIDI Clock 或 Ableton Link。先启动 Studio，在浏览器中点一次 Play 解锁音频，再开启 **External sync**。只运行一个时钟来源。退出前按 Ctrl+C 停止发送，并在网页关掉外部同步。独立 HTML 不连接本机服务。

## 先试主时钟

Python 3.10 及以上版本可直接在项目根目录运行以下命令。示例按 120 BPM 播放 16 拍后停止，不打开 MIDI 端口。

```powershell
python -B scripts/sync.py master --bpm 120 --beats 16
```

省略 `--bpm` 会读取工作站当前速度，省略 `--beats` 会连续运行。若服务端口不同，用 `python -B scripts/sync.py --port 4318 master` 或设置 `WIRELUDE_PORT`。若浏览器总是偏晚，可试 `--offset-ms 25`，正值把浏览器的目标拍位提前，范围为正负 1000 毫秒。端口和偏移选项均放在子命令前。

脚本向本机发送时间戳、拍位、速度和启停状态。网页按收到的时间推算当前拍位，明显偏离时校正。同步消息不写入工程历史。当前浏览器以整数 BPM 播放，支持 60 至 180 BPM。系统调度、网页音频启动、设备缓冲与网络都会影响实际精度。日志中的 listeners 仅表示已连接页面数。

## 安装可选的本机接口

下面命令适用于 Windows PowerShell。已有项目虚拟环境时跳过第一行。只需装自己会使用的接口。

```powershell
python -m venv .wirelude/native-venv
$py = ".\.wirelude\native-venv\Scripts\python.exe"
& $py -m pip install --only-binary=:all: "python-rtmidi==1.5.8" "aalink==0.2.3"
```

这两个版本均已在 Windows x64 的 Python 3.10 隔离环境中安装并导入。其他平台需核对对应的预编译包。[python-rtmidi](https://github.com/SpotlightKid/python-rtmidi/blob/master/LICENSE.md) 使用 MIT 许可，[aalink 0.2.3](https://pypi.org/project/aalink/0.2.3/) 使用 GPLv3。底层 [Ableton Link](https://github.com/ableton/link#license) 提供 GPLv2 或更高版本及专有许可选项。准备随产品分发时，应分别核对 Python 封装与底层库的授权条件。

## MIDI Clock 输入和输出

先列出当前设备，再用对应列表中从零开始的索引或完整且唯一的端口名选择端口。下面的端口名为占位符。演奏前避免把输出接回输入。

```powershell
& $py -B scripts/sync.py ports
& $py -B scripts/sync.py midi --midi-in "输入端口完整名称"
& $py -B scripts/sync.py master --midi-out "输出端口完整名称" --bpm 118
```

- 输入模式等待 Start 或 Continue 后的首个 Timing Clock，支持 Stop 和 Song Position Pointer。若设备只发时钟，追加 `--clock-only`。速度估计使用最近一拍的时钟间隔，超过约 550 毫秒无时钟会停播。
- 输出模式让同一个脚本时钟同时驱动工作站和选定的 MIDI 接收设备，起止时发送 Start 和 Stop，运行时[每四分音符发送 24 个时钟脉冲](https://midi.org/about-midi-part-3midi-messages)。浏览器传输栏不会反向控制外部设备。
- 脚本只处理时钟与定位消息。演奏音符和旋钮映射使用工作站自身的 MIDI 功能。设备驱动能否同时向两个客户端开放端口取决于系统与驱动。

## Ableton Link

```powershell
& $py -B scripts/sync.py link --local --bpm 120 --seconds 8
& $py -B scripts/sync.py link --quantum 4
& $py -B scripts/sync.py link --quantum 4 --transport
```

第一条只运行本机 Link 引擎，关闭网络发现。第二条开启 Link 发现，跟随同机或局域网会话的速度和拍位。连接后查看 `linkPeers`。第三条还跟随启停，需要对端支持并启用 Start Stop Sync。脚本不向对端强制写入速度或播放状态，不传输音频和工程。若不希望加入本地网络会话，请使用 `--local`。

## 复现测试

运行 `& $py -B tests/sync_test.py`。测试覆盖真实临时 Studio 的 HTTP 和事件流、无网络的 Link 本机拍位推进、模拟 MIDI 输出脉冲数以及输入速度、定位、继续与断钟停播。未连接外部 MIDI 硬件、其他 Link 客户端或真实 Live 会话。测试结果不能代表设备间实测延迟。
