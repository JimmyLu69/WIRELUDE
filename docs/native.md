# WIRELUDE 本机脚本与离线效果

浏览器工作站可以单独使用。需要脚本编曲或 OSC 控制时，用 Python 3.10 及以上版本运行 `scripts/native.py`。在这个脚本里，只有 VST3 相关命令需要安装额外的 Python 包。[实时效果桥](plugin.md)和[外部时钟同步](sync.md)各有独立的启动命令。

## 在脚本里提议修改

在项目根目录运行 `npm run dev` 打开本机工作站，或使用已运行的工作站。脚本只连接本机回环地址，默认 HTTP 端口为 4317。自定义端口时设置 `WIRELUDE_PORT`，或在子命令之前加 `--port 端口号`。独立 HTML 副本没有这个接口。

```powershell
python -B scripts/native.py read
python -B scripts/native.py modules
python -B scripts/native.py playback original --step 64
```

第一次播放需要先在浏览器点一次 Play。返回的 `listeners` 表示已连接页面数，无法确认音箱是否有声音。

从项目根目录启动 Python。下面把鼓轨最后一小节里的闭镲力度减半，保留同一小节里其他鼓点。先确认工程里没有在审提案。

```python
from scripts.native import Studio

studio = Studio()
s = studio.read()
if s["draft"]:
    raise RuntimeError("请先处理现有提案")
drums = next(t for t in s["project"]["tracks"] if t["id"] == "drums")
bar = [dict(n) for n in drums["notes"] if 112 <= n["step"] < 128]
for hit in bar:
    if hit["pitch"] == 42:
        hit["velocity"] = max(0.01, hit["velocity"] / 2)
draft = studio.propose_pattern(s["revision"], "drums", 112, 128, bar)
studio.playback("preview", 112)
```

轨道使用绝对十六分音符步数，起点包含、终点不包含。可在工作站里审听、挑选和保留修改。也可以调用 `studio.action(draft["revision"], "reject")` 丢弃整份提案。脚本与界面共用版本和锁轨规则。发生 `Conflict` 时先读取最新工程，重新判断改动范围。脚本直接提交新提案会替换旧提案。

下面给现有模块图追加一个未接线的延迟模块。它保留原有接线，先在工作站确认新模块的位置再连接。需要修改单一旋钮时，可调用 `studio.propose(revision, [{"op":"module","id":"echo","set":{"mix":0.25}}])`。

```python
s = studio.read()
if s["draft"] or not s["project"].get("patch"):
    raise RuntimeError("请处理当前提案并打开一个已有模块图的工程")
patch = s["project"]["patch"]
if any(n["id"] == "echo" for n in patch["nodes"]):
    raise RuntimeError("模块名 echo 已占用")
patch["nodes"].append({"id":"echo", "kind":"delay", "x":320, "y":450,
                       "params":{"time":0.375, "mix":0.3}, "cc":{"mix":74}})
studio.propose_patch(s["revision"], patch)
```

## 通过 OSC 收发控制量

采用 [OSC 1.0 单消息格式](https://opensoundcontrol.stanford.edu/spec-1_0.html)，每个 UDP 包携带一个具体地址和一个 int32 或 float32 数值。收发仅限本机 `127.0.0.1`。不支持 bundle、时间戳调度或通配地址。先在一个终端启动接收，再从另一终端发送。

```powershell
python -B scripts/native.py osc-listen 9120
```

```powershell
python -B scripts/native.py osc-send 9120 /wirelude/track/bass/cutoff 680
```

默认产生一份待审提案，已有提案时会拒绝下一次编辑。只有在希望本机控制器直接写入工程时，才使用 `osc-listen 9120 --apply`。此时本机其他进程也可以发控制消息。每次实际改动进入历史，适合低频控制，高频转动会快速消耗历史记录。按 Ctrl+C 停止监听。

| 地址示例 | 数值含义 |
| --- | --- |
| `/wirelude/track/bass/cutoff` | 轨道旋钮的实际值，如 680 Hz。支持音量、声像、截止频率、共振、起音、释音、LFO 频率和深度、延迟量。 |
| `/wirelude/module/echo/mix` | 已存在模块的参数原值，如 0.3。可用 `modules` 查询范围。 |
| `/wirelude/cc/74` | 0 至 127，沿用工作站已学习的 CC 74 映射，可一次调整多个模块。 |
| `/wirelude/play`、`/wirelude/original`、`/wirelude/preview` | 从指定步开始播放，步数从 0 计算。 |
| `/wirelude/stop` | 发送 0 停播。 |

向本机其他支持 OSC 的软件输出已提交的控制量，运行 `python -B scripts/native.py osc-watch 9130`。首次传输全部轨道和模块参数，随后每 250 毫秒检查并发送变化。加 `--once` 仅发送一次。接收方需监听这个目标端口。避免把输出接回控制输入。OSC 控制量不含音频，未直接连接硬件 MIDI 接口。

## 在本机离线处理 VST3 效果

仅当需要这一功能时，使用项目内隔离环境。下面命令适用于 Windows PowerShell。已存在该环境时可以直接使用其 Python 解释器。

```powershell
python -m venv .wirelude/native-venv
$py = ".\.wirelude\native-venv\Scripts\python.exe"
& $py -m pip install --only-binary=:all: "pedalboard==0.9.26"
```

在工作站导出 WAV。把下例路径替换成本机已安装且信任的单个效果插件的绝对路径。`vst-info` 和 `vst-render` 都会在当前 Python 进程中加载该插件的原生代码。工具不会扫描插件目录，也不会根据工程数据自动加载插件。虚拟环境隔离的是 Python 依赖。

```powershell
$fx = "C:\Path\To\YourEffect.vst3"
& $py -B scripts/native.py vst-info $fx
& $py -B scripts/native.py vst-render $fx input.wav processed.wav --tail 2
```

- 插件包提供多个效果时加 `--name "效果名"`。按 [Pedalboard 参数接口](https://spotify.github.io/pedalboard/reference/pedalboard.html)输出的名称指定 `--set mix=0.35`，可重复指定多项。归一化数值均为 0 到 1。
- 支持单声道或双声道 PCM16 WAV。输出保留采样率和声道数，可追加 0 至 30 秒尾音，已有文件不会被覆盖。`clippedSamples` 大于零时可降低插件输出后重试。
- `vst-render` 只处理离线音频效果。要在网页实时演奏乐器或接入效果，请按[连接说明](plugin.md)另行启动本机桥。两种方式均不支持打开插件界面或随 HTML 分发插件。具体效果取决于本机架构、插件名称、授权与兼容性。

## 复现测试

`python -B tests/native_test.py` 会创建临时工程和独立端口，验证版本冲突、提案、实际本机 UDP 收发与 MIDI CC 映射。使用上面的隔离解释器运行 `& $py -B tests/native_test.py` 还会通过 Pedalboard 内置增益处理一段生成的测试信号，检查声道、分块、尾音和防覆盖。测试不加载第三方 VST3，也不验证真实声卡或外接控制器。
