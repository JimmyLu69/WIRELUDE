# 在线体验与更新

[打开 WIRELUDE](https://wirelude.vercel.app/) 后点播放。在右侧试一次快速编辑，切换原版和草稿。公开体验站使用浏览器本地存储。换设备、切换域名或清理站点数据前，请导出 HTML 或 JSON。HTML 包含可离线使用的编辑器、音色和工程，首次导出会下载约 40 MB 的压缩模板。

要用 Codex、Claude Code、Python 或本机桥接，请在自己的电脑上启动本地工作站。公开站没有访问本机服务的权限。

## 检查更新

点击顶部工程名，选择「检查更新」，或在命令面板中搜索「更新」。网页和本地工作站启动后会在空闲时检查一次，保持前台打开时每六小时复查。自动检查会避开播放和录音。

| 入口 | 更新来源 | 生效方式 |
|---|---|---|
| 公开网站 | 当前域名的 version.json 和 Service Worker | 后台准备新版。下次打开或点「重新加载并应用」生效。存储不可用时请先导出工程 |
| 本地工作站 | GitHub 正式版 | 点「安装更新」，也可勾选「自动安装稳定版更新」。安装成功后，关闭旧服务，用 npm start 或桌面启动器启动，再重连 MCP |
| 独立 HTML | 手动查询 GitHub 正式版 | 下载新版编辑器，保留原文件。用 JSON 转移工程，带个人录音的作品请另外保留离线 HTML |

本地版只向 GitHub 请求版本与发布文件，安装依赖还会连接 npm。检查不发送工程内容。安装程序核对正式版地址和 SHA-256，构建到用户目录下的 `.wirelude-releases`。成功后才更新版本指针，源码目录、已有依赖和工程数据保持原样。自动安装开关默认关闭，设置保存在当前浏览器配置中。安装需要 Node.js、npm、网络和足够的磁盘空间。

`npm run dev` 始终运行源码。若要临时回到当前检出的工作站和 MCP 版本，为两个进程设置环境变量 `WIRELUDE_SOURCE=1`，然后重启服务并重连 MCP。运行 `npm run doctor` 检查版本。

## 部署浏览器版

在仓库根目录执行 `npm ci` 和 `npm run build:web`。最后一行输出临时发布目录，内含静态页面、可按需加载的公开录音、版本清单和对应源码补充包。仅部署这个目录。以下命令中的路径、团队和项目名需换成自己的值。

```sh
node tests/web-update.mjs "<published-directory>"
vercel deploy "<published-directory>" --prod --scope <team> --project <project>
node tests/web-update.mjs https://<public-domain> --export
```

持续使用同一生产域名，浏览器才能读到已有工程。发布同版本号的新构建时，构建标识也会触发更新。GitHub Release 和静态站点是两个独立发布渠道。
