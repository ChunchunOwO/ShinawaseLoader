<div align="center">

# ShinawaseLoader

**ECHO Steam 的社区外部 ModLoader**

*Community external ModLoader for ECHO Steam — local CDP injection, no built-in plugin VM.*

![version](https://img.shields.io/badge/version-1.7.0-3b82f6?style=flat-square)
![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6?style=flat-square)
![node](https://img.shields.io/badge/node-22.23.2-339933?style=flat-square)
![mode](https://img.shields.io/badge/mode-external--CDP-8b5cf6?style=flat-square)

[GitHub](https://github.com/ChunchunOwO/ShinawaseLoader) · 分支 `main` · Windows、macOS 与 Linux

</div>

ShinawaseLoader 是 ECHO Steam（当前对齐 echo-steam **26.10.26**，Electron 43.8.1）的社区外部 ModLoader，**不使用 ECHO 内置插件 VM**。默认以本地 CDP 端口启动 ECHO，把启用的 Mod 注入主窗口渲染进程；HTML、CSS、JavaScript、WASM、侧栏页面与 `window.echo` 均可使用，且不修改 Steam 的 `ECHO.exe` / `ECHO.app` / `app.asar`。Steam 更新后会自动把隔离运行时（`modded-runtime`）同步到新的 asar 与可执行文件。userData 在 Windows 为 `%APPDATA%\ECHO Steam`，在 macOS 为 `~/Library/Application Support/ECHO Steam`，在 Linux 为 `~/.config/ECHO Steam`（可用 `ECHO_USER_DATA_PATH_OVERRIDE`）。

> 当前版本对齐 echo-steam 26.10.18（新版侧边栏与歌单墙；ECHO 自 26.10.8 起移除了自带的流媒体、账号、下载与 MV 服务，Loader 安装中的这些接口由 Loader 的 preload 桥与流媒体桥提供）。Loader 生成独立的 `ECHO.modded.exe`，**不取代** Steam 原版；安装结束后会指导把 Steam 启动项设为 `"…\ECHO.modded.exe" %command%`。Shinawase 侧栏里提供 **Mod Market**，从 `echo.shiinasuki.com` 浏览并一键安装 / 更新社区插件。双击该 exe 或 `start-echo-with-mods.cmd` 时会自动检查 GitHub 上的 Loader 与预装包并更新，Steam 更新后也会自动刷新隔离运行时。发现逻辑优先 `...\common\ECHO\ECHO.exe`，可用 `ECHO_ROOT` / `selection.json` / `--echo` 覆盖；Playtest 只能显式选择。自 **v1.6.0** 起提供注入 UI（Mods 管理页、配置弹窗、Loader 状态页）与 Mod 自定义配置页：清单声明 `"configUi": "config-ui.js"` 后，配置弹窗以 `echoConfigUi` 上下文执行该脚本；未提供或加载失败时自动回退到 `config.schema.json` 表单。详见 [`ShinawaseLoader/SDK.md`](ShinawaseLoader/SDK.md)。

## 目录

- [✨ 特性](#-特性)
- [🚀 快速开始](#-快速开始)
- [📦 安装 Mod](#-安装-mod)
- [🛠️ Mod 开发](#️-mod-开发)
- [🏗️ 架构](#️-架构)
- [📁 目录结构](#-目录结构)
- [🧩 示例 Mod](#-示例-mod)
- [❓ 故障排查](#-故障排查)
- [⚠️ 免责声明](#️-免责声明)
- [🤝 贡献](#-贡献)

## ✨ 特性

**Zankyo / Rust + GPUI（实验适配）**：新版启动器会自动区分 Electron 与支持 Shinawase 接口的 Zankyo。Zankyo 每次启动都会显示“Zankyo 版本适配正在进行中，不保证完全可用性。”。Shinawase 固定在侧栏「设置」上方，原生抽屉提供 Loader、Mod Market、Mods 和模组页面；支持包管理、设置、配置抽屉与市场操作。界面仍待完整实机对照验收。Mod 在清单中声明 `zankyo.entry` 后可实时修改原生视图、调用宿主命令，或加载匹配当前构建的受信任原生扩展。旧版 DOM/CSS 和自定义 `configUi` 脚本需要原生适配；配置可回退到 schema 或 JSON 编辑器。接口使用每次启动生成的加密会话，普通启动不会开放控制端口；详见 [Zankyo SDK](ShinawaseLoader/SDK.md#zankyo--native-gpui-experimental) 与 [示例](ShinawaseLoader/zankyo-template)。

| 能力 | 说明 |
| --- | --- |
| **全新注入 UI** · v1.6.0 | Mods 管理页、配置弹窗与 Loader 状态页（语言、调试、更新）。 |
| **Shinawase 侧栏** · v1.8.0 | 侧栏「设置」上方常驻 **Shinawase** 一行。点右侧箭头（或按住向上拖）把整个侧栏切换成模组侧栏：Loader、Mod Market、Mods 和所有模组页面，页面多时可筛选；点标题栏、按住向下拖或按 Esc 即可收起（滚轮只滚动列表，不会收起侧栏）。直接点 Shinawase 会同时打开上次用过的页面。 |
| **启动窗口** | 已移除 Electron 和 Zankyo 的 Shinawase 启动卡片，不再等待动画后显示 ECHO。旧 `startupSplash: true` 配置也不生效；Zankyo 的实验性适配提示保留。 |
| **Mod Market** · v1.7.0 | Shinawase 侧栏中的「Mod Market」。从官方目录浏览、搜索、安装和更新 `.echomod`，样式与 Mods 页同一套主题。 |
| **自定义配置页** · v1.6.0 | 清单字段 `configUi` 指向自定义脚本；失败时回退到 `config.schema.json` 自动渲染。 |
| 渲染进程注入 | 默认 `external-cdp`：经 Chrome DevTools Protocol 注入，不改 `ECHO.exe`。 |
| 主进程 bootstrap | Loader 启动 ECHO 时经 Node inspector（`--inspect`）加载 `streaming-bridge`、`native-host` 与额外 preload，不改写已安装的 `app.asar`。 |
| 原生能力 | in-process native host（`.node` addon / host-dll，导出 `EchoNative_Init`）；可选当前进程内存 API。 |
| 隔离运行时 | 安装时生成独立 `ECHO.modded.exe` + `modded-runtime`（不取代 Steam 原版）。推荐把 Steam 启动项设为 `"…\ECHO.modded.exe" %command%`。Steam 更新后启动前自动对照 asar/exe 指纹并重拷/重打补丁。 |
| 可逆自启 | 可选 `app-asar-bridge`（仅作用于隔离运行时副本）；CDP / inspector 模式不依赖它。 |
| 运行模式 | 安全模式、调试模式、`attach-only`；单实例监听端口 `17862`。 |
| 语言 | 首次运行选择中文 / English，写入 `%LOCALAPPDATA%\ShinawaseLoader\selection.json`，之后可在 Loader 页更改。 |

## 🚀 快速开始

Windows 安装程序会扫描 Steam 库定位 `ECHO.exe` / `ECHO Steam.exe`（优先 `D:\SteamLibrary\steamapps\common\ECHO\ECHO.exe`，不会因路径排序默默选中 Playtest），把 Loader 复制到游戏目录旁，并创建空的 `Mods`、`Plugins` 投放文件夹。若本机缺少 Node，会自动下载 **22.23.2** 到当前用户缓存。全程无需管理员权限。可用 `ECHO_ROOT`、`--echo` 或 `%LOCALAPPDATA%\ShinawaseLoader\selection.json` 覆盖目标。macOS 与 Linux 用下方的 shell 安装器，不走这套 PowerShell 菜单。

### ECHO GPUI 原生版

这里的 `gpui.entry` 使用 ECHO 的标准插件接口，与上面的外部 Shinawase `zankyo.entry` 接口分别加载。包可以同时包含 Electron 和 GPUI 入口。加载优先级为 `zankyo.entry`、`gpui.entry`、旧 JavaScript 入口的 API 兼容运行；旧版 DOM/CSS/React 界面仍需要原生适配。外部面板将只有标准 GPUI 入口的已启用包标为 `gpui-plugin`，需要在 ECHO 插件页安装、授权和启用；该状态不代表外部 Loader 已加载它。Zankyo 原生 Mods 和市场页提供 Electron、标准 GPUI、外部 Zankyo 筛选；双端包会出现在各自支持的筛选中。筛选依赖目录声明，不代表对应功能已经实播验收。

旧 JavaScript Mod 可通过兼容层读取音频状态、订阅变化、列出输出设备、控制主窗口播放，也可使用 `player`、SDK 方法发现、独立设置、包内资源、网络代理和提示。侧栏可直接转换简单的 `html` 或同步 `render`，支持标题、文本及绑定了 `onclick` 的按钮。复杂页面可在原有描述旁增加 `native`，由 GPUI 优先使用。依赖完整 DOM、Electron 主进程或旧原生 ABI 的模组仍需移植。具体限制见 [SDK](ShinawaseLoader/SDK.md#electron-api-compatibility-on-zankyo)。

原生页面、视图覆盖、输出设备、DSP 和音频分析的业务逻辑均由独立 Mod / Loader 实现，GPUI 仅提供通用渲染和命令接口。修改解码器、设备后端或实时 PCM 链路仍需对应 Audio Host 的原生实现；UI 进程扩展不能直接替代音频宿主。标准 GPUI 的流媒体 / MV 包与外部 Mod 兼容层分别维护，不能以包存在代替真实播放验收。

在 GPUI 的「插件 → 已安装 → 导入」中分别选择 [ECHO MV 安装包](examples/packages/ECHO-MV-GPUI.zip) 和 [ECHO Streaming 安装包](examples/packages/ECHO-Streaming-GPUI.zip)，然后打开对应插件的开关并授权。重启后如果侧栏没有 ECHO Streaming，可回到「已安装」重新启用。

在 Loader 仓库目录执行以下命令。Windows 将 `./setup-modloader.sh` 换成 `.\setup-modloader.bat`。将 `<GPUI>` 换成可执行文件、macOS 应用包或已有构建的 GPUI 源码目录。也可设置 `ECHO_GPUI_PATH`。

```sh
./setup-modloader.sh --gpui install ShinawaseLoader/mod-template --echo "<GPUI>"
./setup-modloader.sh --gpui list --echo "<GPUI>"
./setup-modloader.sh --gpui launch --echo "<GPUI>"
```

在 GPUI 的「插件 → 已安装」启用对应的 Mod。每个 Mod 独立安装、授权和停用。安装命令接受 Mod 源目录、JSON 或 ZIP 格式的 `.echomod`。新版 GPUI 宿主提供 `--workshop install/list`；已有协议 1 的旧构建可用下面的命令生成 ZIP，再到「插件 → 已安装 → 安装 / 导入文件」选择它。

```sh
./setup-modloader.sh --gpui pack ShinawaseLoader/mod-template example-gpui.zip
```

仓库附带两份可直接安装的双端 Mod：

```sh
./setup-modloader.sh --gpui install examples/packages/ECHO-MV.echomod --echo "<GPUI>"
./setup-modloader.sh --gpui install examples/packages/ECHO-Streaming.echomod --echo "<GPUI>"
```

- **ECHO MV**：启用后，在「设置 → 歌词设置 → 显示与字体 → MV 来源」选择「ECHO MV · 哔哩哔哩」。歌词页支持自动匹配和手动选片。在插件页设置最高画质，可选填自己的 SESSDATA。
- **ECHO Streaming**：启用后，可从原生插件页或 F4 全局搜索中选择网易云音乐，搜索歌曲、浏览歌单、播放或加入队列。插件按歌曲 ID 提供歌词。连接个人账号后可查看自己的歌单和每日推荐，音质与可播放范围由服务端和账号权益决定。个人 MUSIC_U 通过插件设置保存到宿主凭据存储。

其他标准插件可以沿用模板的 `gpui.entry` 声明。歌词白盒保留 Electron 入口，在 Zankyo 上通过 Shinawase 的 `zankyo.entry` 运行。三款外部 Mod 的安装和能力范围见[移植说明](examples/ZANKYO-PORTS.md)。

### 一键安装器（推荐）

下载 `ShinawaseSetup-<版本>.exe`（约 4 MB，内含管理器、Loader 与预装包）双击 →「一键安装」即可。安装器使用简洁表单，可更改安装目录、选择安装后打开；默认装到 `%LOCALAPPDATA%\Programs\Shinawase Manager`（仅当前用户，无需管理员权限），并加入开始菜单和「设置 → 应用 → 已安装的应用」。安装完成后打开管理器，进入 ECHO 的安装流程。再次运行安装器会显示「更新到 vX」或「重新安装」，并提供卸载入口；卸载只移除管理器本身，ECHO 内的 Loader、Mods 与 Steam 启动项可在管理器设置中单独卸载。安装器拒绝覆盖没有安装标记的非空目录。

```powershell
.\scripts\build-setup.ps1            # 产出 release\ShinawaseSetup-<version>.exe
```

### Shinawase Manager（图形界面）

安装器装好的管理器、发布包根目录的 `ShinawaseManager.exe`、以及源码目录里不带参数运行的 `setup-modloader.bat` 打开的是同一个程序——安装、更新与日常管理的一体化工具：

- **一键安装 / 更新 / 修复**：自动扫描 Steam 库（读取 `appmanifest` 定位 ECHO 与 AppID，不自动选中 Playtest），分步显示进度与详细日志；失败时标出出错步骤，可重试或以管理员身份重试。
- **自动检查更新**：打开时比对本地、已安装与最新版本；更新包经签名镜像清单（Ed25519）或 GitHub 获取，Node 仍按 `loader-version.json` 的 SHA-256 校验。
- **自动选择下载源**：启动时对 Shinawase 镜像、华为云、阿里云、npmmirror、Node.js 官方并行测速，按速度依次尝试，失败自动换源；也可在设置里固定某个源。
- **Steam 启动项**：检测每个 Steam 账户的启动项并一键写入 `"<游戏目录>\ECHO.modded.exe" %command%`。Steam 运行时会先征得同意并关闭 Steam（它退出时会覆盖配置），写入前备份 `localconfig.vdf`，原有参数保留在 `%command%` 之后；「恢复原设置」可原样还原。
- **模组管理**：启用 / 停用 / 移除已安装的 Mods 与 Plugins，拖入 `.echomod` 即可导入，推荐包一键安装。
- **启动与状态**：启动带 Mods 的 ECHO 并确认注入通道（CDP）就绪；侧栏实时显示运行状态。浅色 / 深色 / 跟随系统主题，中文 / English。

未使用安装器时，管理器会复制到 `ShinawaseLoader\ShinawaseManager.exe` 并（可选）加入开始菜单。管理器从下载源装入更新版本后，会同步更新自己附带的 Loader 文件；Loader 自更新带来新的管理器源码时，它会在下次打开时自行重新编译。管理器用系统自带的 .NET Framework 编译器从 `ShinawaseLoader/manager/` 构建，无需额外运行库：

```powershell
.\scripts\build-manager.ps1 -Launch
```

### 两个版本：外置注入版与创意工坊版

每次发布同时维护两个版本，版本号相同：

| 版本 | 发布产物 | 启动方式 | 更新 |
| --- | --- | --- | --- |
| ① 外置注入版 | `ShinawaseLoader-<版本>.zip`、`ShinawaseSetup-<版本>.exe` | `ECHO.modded.exe`（可写入 Steam 启动项） | Loader 自更新 |
| ② 创意工坊版 | `shinawase-workshop.zip`（安装器里也自带一份） | ECHO 创意工坊插件「ShinawaseLoader」切换到 Mods 版 | 创意工坊条目 / 安装器 |

**用安装器装创意工坊版：** 在 Shinawase Manager 的安装选项里把「安装方式」选为「创意工坊」（控制台安装器加 `-Edition workshop`）。安装器会启动一次原版 ECHO，把 `shinawase-workshop.zip` 交给 ECHO 自己的创意工坊导入（与拖进创意工坊页面相同），由 ECHO 校验插件包，并在 ECHO 窗口里请你确认「完整系统访问」——安装器不会替你点确定。确认后插件安装 Loader，安装器再关闭原版并以 Mods 版重新打开 ECHO。更新也走同一流程：安装器从下载源取得新的 `shinawase-workshop.zip`（签名镜像优先，其次 GitHub Release），ECHO 会对新版本再请你确认一次。

**直接在 ECHO 里用：** 把 `shinawase-workshop.zip` 拖进 ECHO 的创意工坊页面，或订阅 Steam 创意工坊条目；启用并确认后，侧栏插件页「ShinawaseLoader」可以「立即以 Mods 重启 ECHO」或「下次退出 ECHO 后以 Mods 打开」，也可开启「每次启动原版 ECHO 时自动切换」（切换失败一次会自动暂停）。

创意工坊不允许 `.exe`、`.dll`、`.node`、`.ps1`、`.cmd` 等文件，所以创意工坊版不带 `node.exe`、`ECHO.modded.exe`、原生扩展和管理器：Loader 直接用 ECHO 自带的 Node 运行（`loader.config.json` 记为 `"nodeRuntime": "echo"`）。两个版本共用 `<ECHO>\ShinawaseLoader`，随时可以在安装器里切换；已有更新版本的 Loader、你的配置、状态、日志与已装 Mod 都不会被覆盖或降级。在管理器里卸载会留下 `.shinawase-uninstalled` 标记，防止仍启用的创意工坊条目在下次启动时自动重装；重新安装即清除。

构建（需要先 `npm --prefix .\ShinawaseLoader ci`）：

```powershell
node .\scripts\build-workshop-item.mjs --sdk "<ECHO_ROOT>\resources\workshop-sdk"
```

产物是 `workshop\shinawase-loader\content`（作者工具项目内容）和 `dist\shinawase-workshop.zip`。`build-release.bat` 会一并生成并放进安装器，`build-update-mirror.mjs` 会把同一提交的 `shinawase-workshop.zip` 签名发布到镜像。发布到 Steam 创意工坊在 ECHO 的作者工具中完成，脚本本身不会上传任何内容。

### 控制台安装器

带参数运行 `setup-modloader.bat` 时仍是原来的 PowerShell 安装器：

```powershell
git clone https://github.com/ChunchunOwO/ShinawaseLoader.git
cd ShinawaseLoader
.\setup-modloader.bat -Action menu
```

首次安装前可在主菜单选择「下载源」。默认使用镜像：Node 可选华为云、阿里云或 npmmirror，npm 包和原生构建头文件使用 npmmirror，Loader 自更新使用 ghproxy。安装器与自更新会先尝试自建下载镜像（默认 `http://43.248.10.82/shinawase`，提供 Node、npm 代理和经 Ed25519 签名的 Loader 更新包；搭建方法见 [`scripts/update-mirror/README.md`](scripts/update-mirror/README.md)），失败或内容校验不通过时自动改用上面的公共来源；可用 `loader.config.json` 的 `updateMirrors`、环境变量 `SHINAWASE_UPDATE_MIRRORS`（更新）/`SHINAWASE_MIRRORS`（安装器）覆盖，写 `none` 关闭。也可选择「官方源（直连）」让这些下载全部走官方地址。选择保存在当前用户的 `selection.json`，安装器和已安装 Loader 的后续更新共用；已有缓存不会重复下载。Mod Market 的包仍由目录中各作者提供的地址下载。

安装结束后会进入 **可选包**：默认勾选 **ECHO Streaming**、**ECHO MV** 和 **ECHO Lyrics Match Whitebox**。管理器安装选项提供「一键全部安装」；命令行可用空格开关，Enter 导入到游戏 `Mods`。其他示例已归档为 [`examples/reference/`](examples/reference/) 参考 Mod，不出现在安装列表里。

Loader **不会取代** Steam 原版 `ECHO.exe` / `app.asar`。安装会在游戏目录旁生成独立的 `ECHO.modded.exe`（启动隔离运行时）。打完可选包后，安装程序会提示并把下面这一行复制到剪贴板——请写入 Steam 启动项：

```text
"<游戏目录>\ECHO.modded.exe" %command%
```

路径：Steam → 库 → ECHO → 属性 → 启动选项。之后在 Steam 点「开始游戏」即走独立启动器。Loader 设置页常驻「喵」启动项提示，**点击路径即可复制**（无右下角弹窗）。也可双击 `ECHO.modded.exe`，或使用 `ShinawaseLoader` 下的启动器：

| 启动器 | 用途 |
| --- | --- |
| `ECHO.modded.exe` | 独立主机（推荐配合 Steam 启动项） |
| `start-echo-with-mods.cmd` | 同步运行时后启动独立主机 |
| `start-echo-debug.cmd` | 调试模式 |
| `start-echo-safe.cmd` | 安全模式（不注入包、不加载 native host） |
| `attach-to-echo.cmd` | 附加到已在运行的 ECHO |

发布构建（产出 `release/ShinawaseLoader-<version>` 及 zip，对外分发请只用该目录）：

```powershell
.\build-release.bat
```

### macOS

macOS 安装器只认包含 `ECHO.app` 的目录（Steam 一般是 `~/Library/Application Support/Steam/steamapps/common/ECHO`，本地构建是 `dist/mac-arm64`）。它不编译 `ECHO.modded.exe`，也不改 Windows 安装脚本。本机需要已有的 Node **22.23.2**。

不传目录时，安装器只查找 Steam `libraryfolders.vdf` 中的资料库和默认 Steam 库里的正式版 ECHO，不列出本地开发构建、Spotlight 搜索结果或 Playtest。只找到一个正式版时直接选中，多个安装位置时才需要按编号选择。

```bash
./start-mac.command
```

在 Finder 里双击 `start-mac.command` 效果相同：先打开终端菜单，不会自动安装或启动。菜单会显示当前 ECHO 目录、Loader 版本和启动入口状态，选 1 可以重新扫描 Steam 正式版；需要其他构建时，选 6 手动输入 / 拖入 `ECHO.app` 路径。

可分别开关预装 Mod 和 streaming 依赖安装，再选择「安装 / 更新 Loader」；确认目标后输入 `y` 才会写入文件。默认会安装 streaming 依赖，并把附带的 ECHO Streaming、ECHO MV 和 ECHO Lyrics Match Whitebox 导入并启用，侧栏里可以再开关。已经关掉的 Mod 不会被下次安装重新打开。安装完成后返回菜单，选择「启动」才会启动 ECHO。安装前请先退出 ECHO。已经知道目录时也可以预选：

```bash
./setup-modloader.sh --echo "<ECHO_ROOT>"
```

自动化安装必须同时指定 `--yes --echo`；默认不启动，只有额外加 `--launch` 才会启动。`--no-packages` 跳过预装 Mod，`--no-deps` 跳过依赖下载，`--help` 查看帮助：

```bash
./setup-modloader.sh --yes --echo "<ECHO_ROOT>" --no-packages
```

`<ECHO_ROOT>` 可以是内容目录、`ECHO.app`，或 `ECHO.app/Contents/MacOS/ECHO`。安装会在该目录旁写入 `ECHO.modded.command`、`ShinawaseLoader/`、`Mods/` 和 `Plugins/`。隔离运行时放在 `ShinawaseLoader/modded-runtime/`，是一份独立的 `ECHO.app` 副本。补丁只写在这份额外副本上，副本会单独重新签名，Steam 里的原始 `ECHO.app` 不会被修改。从 Steam 里直接点「开始游戏」开的是原版；要用 Mod，请双击 `ECHO.modded.command`，或把启动项设成：

```text
"<游戏目录>/ECHO.modded.command" %command%
```

也可以直接双击 `ECHO.modded.command`。调试、安全模式和附加启动器在 `ShinawaseLoader/` 下，扩展名是 `.command`。原生 host（`echo-native-host.node` / host-dll）仍只在 Windows 上构建；没有对应的 Darwin 插件时，macOS 会跳过它，CDP 注入照常进行。Loader 自己的选择记录在 `~/Library/Application Support/ShinawaseLoader/selection.json`。

### Linux

Linux 安装器认包含 `ECHO` 可执行文件和 `resources/app.asar` 的目录（Electron 平铺布局，和 Windows 一样，只是没有 `.exe`）。Steam 一般是 `~/.local/share/Steam/steamapps/common/ECHO`。它不编译 `ECHO.modded.exe`，也不改 Windows 与 macOS 的安装脚本。需要 Node 22 或更高；本机没有时，`setup-modloader.sh` 会自动下载官方 Node **22.23.2** 到 `~/.local/opt`（校验固定的 SHA-256，依次尝试 nodejs.org、npmmirror、华为云镜像）。真正的 Electron 程序在 Linux 上是 `ECHO.bin`，`ECHO` 只是它的包装脚本，两者都会进入隔离运行时。

不传目录时，安装器会自己找：`ECHO_ROOT`、`~/.local/share/Steam`、`~/.steam`、Flatpak 与 Snap 版 Steam 的库（含 `libraryfolders.vdf` 里的其他库）、上次的 `selection.json`。Playtest 不会被自动选中。

```bash
./setup-modloader.sh --launch
```

已经知道目录时可以指定（`<ECHO_ROOT>` 是含有 `ECHO` 的目录，也可以直接是 `ECHO` 可执行文件）：

```bash
./setup-modloader.sh --echo "<ECHO_ROOT>"
```

安装会在该目录里写入 `ECHO.modded.sh`、`ShinawaseLoader/`、`Mods/` 和 `Plugins/`。隔离运行时放在 `ShinawaseLoader/modded-runtime/`，是一份平铺副本（目录用符号链接，其余文件优先硬链接），补丁只写在这份副本的 `app.asar` 上，Steam 里的原始文件不会被修改。从 Steam 里直接点「开始游戏」开的是原版；要用 Mod，请运行 `ECHO.modded.sh`，或把启动项设成：

```text
"<游戏目录>/ECHO.modded.sh" %command%
```

调试、安全模式和附加启动器在 `ShinawaseLoader/` 下，扩展名是 `.sh`。Flatpak 或 Snap 版 Steam 看不到宿主机的 Node，所以安装器会把 Node 复制到 `ShinawaseLoader/node`（发行版自带、依赖共享库的 Node 复制后不能用，安装器会提示改用官方二进制）。userData 在 `~/.config/ECHO Steam`（遵循 `XDG_CONFIG_HOME`），Loader 自己的选择记录在 `~/.config/ShinawaseLoader/selection.json`。原生 host（`echo-native-host.node` / host-dll）仍只在 Windows 上构建，Linux 会跳过它，CDP 注入照常进行。

与 Windows 安装器一样，Linux 安装器会在 `ShinawaseLoader/` 里跑一次 `npm install`，装上 streaming 桥要热加载的 `@neteasecloudmusicapienhanced/api`（缺它时网易云音源会退回已经 404 的裸接口）。来源依次是下载镜像的 `<base>/npm/` 和 `https://registry.npmmirror.com`，可用 `SHINAWASE_MIRRORS`（写 `none` 关闭镜像）与 `SHINAWASE_NPM_REGISTRY` 覆盖，或用 `--no-deps` 整个跳过；包内容仍由 `package-lock.json` 的 integrity 校验，镜像无法替换。装好且 lock 未变时不会重复下载，失败只提示不中断安装。macOS 安装器也已接入这一步，可在交互菜单里关闭，或传入 `--no-deps` 跳过。

如果 ECHO 因 `chrome-sandbox` 不是 root 的 setuid 文件而启动失败（常见于 Ubuntu 24.04 一类限制了非特权用户命名空间的发行版），原版同样会遇到；可以在启动项里追加 `--no-sandbox`，Loader 会原样传给 ECHO。

### 命令行旗标

```text
--echo --safe-mode --debug --load-mode --inject-interval --startup-delay
--native-port --inspect-port --no-native-host --locale
```

`node ShinawaseLoader.mjs sync-runtime [--force]` 对照 Steam 的 `app.asar` / `ECHO.exe` 指纹，刷新隔离运行时。Steam 更新后启动 `start-echo-with-mods.cmd` 或 `ECHO.modded.exe` 也会自动做这一步。

`node ShinawaseLoader.mjs self-update [--force]` 从主菜单选定的下载源更新 Loader 与预装包。双击 `ECHO.modded.exe` 时默认自动执行；可在 `loader.config.json` 设 `"autoUpdate": false` 关闭。双击 `ECHO.modded.exe` 时的自动更新最多占用启动 45 秒，之后放弃并在下次继续（未完成的下载会断点续传）。

`node ShinawaseLoader.mjs dev --source "<ECHOSTEAM_SOURCE>" [--full]` 在 ECHO 源码仓库里执行 `npm run dev`（electron-vite），自动附加 `--remoteDebuggingPort` / `--inspect`，并把 Mod 注入到开发版 ECHO。渲染进程来自本机 Vite 服务器；electron-vite 因主进程改动重启 Electron 后会重新执行主进程引导。dev 模式不同步隔离运行时、不修补 `app.asar`，因此不加载 asar 桥接；ECHO 退出后 Loader 一并退出。也可设置 `ECHOSTEAM_ROOT`，或用 `dev-echo-source.bat "<ECHOSTEAM_SOURCE>"`。需要独立测试数据时设置 `ECHO_USER_DATA_PATH_OVERRIDE`。

`--load-mode` 取值：`external-cdp`（默认）、`attach-only`、`disabled`。

## 📦 安装 Mod

任选其一：

1. 安装 Loader 时在 **可选包** 勾选 ECHO Streaming / ECHO MV / ECHO Lyrics Match Whitebox（默认全选），或在管理器安装选项点击「一键全部安装」。脚本会把对应 `.echomod` 导入游戏 `Mods` 并启用（`node ShinawaseLoader.mjs import <包> --enable`）。只对**新装**的包生效：先前已被你手动关掉的包，重复导入仍保持关闭。
2. 用 Loader 启动 ECHO 后，点侧栏「设置」上方的 **Shinawase** 展开模组侧栏，打开 **Mod Market**，从官方目录一键安装或更新。
3. 打开应用内 **Mods** 页，导入 `.echomod` / `.echo`（也支持拖放）。
4. 把包文件丢进游戏目录的 `Mods` 或 `Plugins` 文件夹，渲染进程就绪后会注入已启用的包。

成品预装包在 [`examples/packages/`](examples/packages/)。参考 Mod 在 [`examples/reference/`](examples/reference/)。`examples/` 源码目录不会被复制进安装位置，只有勾选的可选包会被导入。

Mod Market 目录默认是 [`https://echo.shiinasuki.com/mod-market/`](https://echo.shiinasuki.com/mod-market/)。网页和 Loader 都提供搜索、推荐和上传。可用 `loader.config.json` 的 `marketUrl` 或环境变量 `ECHO_MOD_MARKET_URL` 覆盖目录地址。重新生成静态目录：

```powershell
node .\scripts\build-mod-market.mjs
```

## 🛠️ Mod 开发

复制 [`ShinawaseLoader/mod-template`](ShinawaseLoader/mod-template) 或 [`ShinawaseLoader/plugin-template`](ShinawaseLoader/plugin-template)，按需修改清单与入口。

模板目录（`mod-template`）：

```text
echo.mod.json          # 清单（id / name / version / entry / config …）
config.json            # 可编辑默认配置
config.schema.json     # 可选；Mods 页自动渲染表单
mod.js                 # 渲染进程入口，收到 echoExternalMod
icon.svg
README.md
```

Plugin 使用 `echo.plugin.json` + `plugin.js`，SDK 与 Mod 相同。需要主进程或 host-dll 时，复制 [`ShinawaseLoader/native-plugin-template`](ShinawaseLoader/native-plugin-template)。

`mod.js` / `plugin.js` 收到的 `echoExternalMod` 包括：`echo`、`player`、`extend`、`sidebar`、`main`、`native`、`sdk`、`settings`、`assetUrl` / `loadAsset`、`fetchJson`、`toast`、`log` 等。编辑器类型见 [`ShinawaseLoader/echo-external-mod.d.ts`](ShinawaseLoader/echo-external-mod.d.ts)，完整说明见 [`ShinawaseLoader/SDK.md`](ShinawaseLoader/SDK.md)。入口若创建了 DOM、定时器、监听或侧栏页，应返回清理函数。

打包：

```powershell
.\pack-mod.bat .\MyMod .\MyMod.echomod --zip
```

### 自动化测试 SDK（Testing SDK）

`ShinawaseLoader/testing/` 提供面向自动化工具与 AI Agent 的测试 SDK：离线仿真 harness（在与 Loader 完全一致的 `echoExternalMod` 包装内执行入口、记录全部 SDK 调用、审计清理泄漏，带虚拟时钟）、静态校验（manifest / 入口语法 / `.echomod` 归档，规则镜像 Loader），以及 attach-only 真机验收客户端（导入→启用→探测→可信输入→截图→清理验证；绝不杀进程，启动/关闭 ECHO 需显式旗标且带所有权跟踪）。零 npm 依赖，仅 loopback，无任何外发数据。

```powershell
node .\ShinawaseLoader\testing\cli.mjs check .\MyMod          # 离线：清单 + 包装语法 + 冒烟 + 泄漏审计
node .\ShinawaseLoader\testing\cli.mjs accept .\MyMod --json  # 真机：附加到运行中的 Loader 做验收
node --test "tests/*.test.mjs"                                # 仓库自测（纯离线）
```

也可用根目录 `test-mod.bat`。退出码：0 通过 / 1 失败 / 2 用法错误 / 3 真机环境不可用（如实标注跳过而非假绿）。`--json` 输出 `reportVersion: 1` 结构化报告（含截图工件与环境元数据，供视觉模型阅读）。完整契约见 [`ShinawaseLoader/TESTING.md`](ShinawaseLoader/TESTING.md)，编辑器类型见 [`ShinawaseLoader/testing/shinawase-testing.d.ts`](ShinawaseLoader/testing/shinawase-testing.d.ts)。测试文件请放在包目录之外（沿用 `echomod/` 与 `dev/` 并列的布局）。

测试 SDK 随项目提供，普通 Loader 启动不会加载它。离线检查使用模拟环境；真机验收会实际操作选定的 ECHO 和包目录。`accept`、`shot` 或 `openSession()` 连接到主窗口后，会在顶部显示「本实例正在用于自动化测试」（英文环境显示英文提示），包括附加到已有实例的情况。提示不截获点击、不改变页面布局，并会出现在窗口截图中；会话关闭时移除，页面刷新后自动恢复。测试进程异常退出或断连时，提示会在最后一次心跳约 10 秒后自动清理（窗口挂起或计时器受限时可能延后）。普通启动、离线检查和 `doctor` 不显示此提示。

提示本身不代表数据隔离。`--isolated-user-data` 和 `--isolated-store` 只对测试会话新启动的 Loader 生效；附加到已有 Loader 时仍使用它原来的用户数据和包目录。

### 自定义配置页（v1.6.0）

在清单中声明 `configUi`。该脚本在配置弹窗中以 `echoConfigUi` 上下文执行（`root` / `config` / `schema` / `save` / `close` / `onSave` / `assetUrl` 等）。未提供该字段或脚本加载失败时，Loader 回退到 `config.schema.json` 的自动渲染表单。

```json
{
  "id": "com.example.echo-mod",
  "name": "Example ECHO Mod",
  "entry": "mod.js",
  "config": "config.json",
  "configSchema": "config.schema.json",
  "configUi": "config-ui.js"
}
```

```js
const { root, config, onSave } = echoConfigUi;

root.innerHTML = `
  <label>
    消息
    <input id="message" type="text" />
  </label>
`;
root.querySelector('#message').value = config.message == null ? '' : String(config.message);

onSave(() => ({
  ...config,
  message: root.querySelector('#message').value,
}));
```

上下文与回退规则的完整说明见 [`ShinawaseLoader/SDK.md`](ShinawaseLoader/SDK.md)。

### 原生扩展

- native host：包内 `.node` addon 或 host-dll（须导出 `EchoNative_Init`），由 inspector bootstrap / 可选 asar-bridge 在 ECHO 主进程内加载。
- 当前进程内存 API：清单 `native.memory: true`，且 `loader.config.json` 中 `nativeMemoryApi` 为开；仅操作 ECHO 自身进程。
- 构建 host addon：`.\scripts\build-native-host.ps1`
- 完整模板：[`ShinawaseLoader/native-plugin-template`](ShinawaseLoader/native-plugin-template)

安全模式与 `--no-native-host` 会关闭原生加载。

## 🏗️ 架构

默认路径不修改 `ECHO.exe`，也不改写已安装的 `app.asar`。可选的隔离运行时与 `app-asar-bridge` 是旁路，不是 CDP / inspector 的前置条件。

```mermaid
flowchart TB
  subgraph Loader["ShinawaseLoader"]
    CLI["Loader CLI"]
  end

  subgraph Echo["ECHO 进程"]
    Renderer["渲染进程"]
    Main["Electron 主进程"]
    Native["native host"]
  end

  subgraph Flow["Mods / Plugins 包流向"]
    Pkg[".echomod / .echo"]
    Drop["游戏目录 Mods / Plugins"]
    Ui["应用内 Mods 页导入"]
  end

  CLI -->|"external-cdp 注入"| Renderer
  CLI -->|"Node inspector bootstrap"| Main
  Main --> Native
  Pkg --> Drop
  Pkg --> Ui
  Drop --> CLI
  Ui --> CLI
  CLI -->|"启用后注入"| Renderer
```

- **CDP 注入**：HTML / CSS / JS / WASM、侧栏页面、`window.echo` 均在渲染进程可用。
- **inspector bootstrap**：启动时带 `--inspect`，在主进程求值 `main-bootstrap.cjs`，注册 streaming / account IPC、`streaming-preload.cjs` 与 native host。
- **启动兼容**：补丁版本 11 不再注入启动卡片，并移除旧注入块。旧运行时引用的 `startup-splash.cjs` 保留为空操作入口，下一次隔离同步会重建运行时。
- **单实例**：Loader 监听 `17862`；日志写入 `ShinawaseLoader/Logs/loader.log` 与 `errors.log`。asar-bridge 发现 Loader 意外退出时会记录退出码并最多重启 3 次，Loader 自身的 stderr 落在 `Logs/loader-stderr.log`。

## 📁 目录结构

```text
.
├── ShinawaseLoader/           # Loader、SDK、模板、native host、inspector bootstrap
│   ├── ShinawaseLoader.mjs
│   ├── SDK.md
│   ├── TESTING.md
│   ├── echo-external-mod.d.ts
│   ├── loader-ui.js
│   ├── loader.config.json
│   ├── loader-version.json
│   ├── main-bootstrap.cjs
│   ├── native-host.cjs
│   ├── native-shell-host.cjs
│   ├── startup-splash.cjs     # 旧运行时兼容入口：不创建窗口

│   ├── streaming-bridge.ts
│   ├── streaming-preload.cjs
│   ├── workshop-bootstrap.mjs # 创意工坊版的安装与切换逻辑
│   ├── workshop-setup.mjs     # 安装器的创意工坊版安装、更新与切换
│   ├── testing/               # 自动化测试 SDK（harness / validate / client / session / cli）
│   ├── manager/               # Shinawase Manager（WPF 图形安装 / 管理器源码与 Node 辅助脚本）
│   ├── mod-template/
│   ├── plugin-template/
│   ├── native-plugin-template/
│   └── native/
├── scripts/                   # 安装 / 打包 / 发布
│   ├── setup-modloader.ps1
│   ├── build-manager.ps1      # 用系统 csc 编译 ShinawaseManager.exe
│   ├── build-setup.ps1        # 打包一键安装器 ShinawaseSetup.exe
│   ├── pack-echomod.mjs
│   ├── build-release.ps1
│   ├── build-native-host.ps1
│   ├── build-streaming-bridge.mjs
│   ├── build-workshop-item.mjs # 生成创意工坊条目 content/
│   ├── cdp-eval.mjs
│   └── verify-echo-runtime.mjs
├── examples/                  # 官方示例（不随安装复制）
│   ├── ECHO-MV/
│   ├── ECHO-Streaming/
│   ├── packages/              # 预装包：Streaming / MV / Lyrics Match Whitebox
│   └── reference/             # 归档参考 Mod（不进安装器可选包）
├── workshop/shinawase-loader/ # ECHO 创意工坊条目（src/ 受信引导模块与插件页；content/ 为构建产物）
├── tests/                     # 仓库自测（node --test "tests/*.test.mjs"，纯离线）
├── setup-modloader.bat
├── pack-mod.bat
├── test-mod.bat
└── build-release.bat
```

## 🧩 示例 Mod

源码在 [`examples/`](examples/)，打包说明见 [`examples/README.md`](examples/README.md)。安装脚本「可选包」提供上述三个，默认全选。

从仓库根目录打包预装示例：

```powershell
.\pack-mod.bat .\examples\ECHO-Streaming\echomod .\examples\packages\ECHO-Streaming.echomod --zip
.\pack-mod.bat .\examples\ECHO-MV\echomod .\examples\packages\ECHO-MV.echomod --zip
.\pack-mod.bat .\examples\ECHO-LyricsMatchWhitebox\echomod .\examples\packages\ECHO-LyricsMatchWhitebox.echomod --zip
```

Pet、osu!downloader、AudioBand、Wallpaper Bridge、Together、Steam Listen Board、Auxiliary Fix 已归档为参考 Mod，见 [`examples/reference/`](examples/reference/)。不出现在安装器可选包中。

## ❓ 故障排查

**安全模式仍想启动 ECHO，但不加载任何包？**  
使用 `start-echo-safe.cmd`，或加上 `--safe-mode`。安全模式同时关闭 native host。

**ECHO 已经打开，只想挂上 Loader？**  
使用 `attach-to-echo.cmd`，或 `--load-mode attach-only`。附加模式不会再拉起一份 ECHO。

**Mod 没有生效？**  
确认 Steam 启动项已设为 `"<游戏目录>\ECHO.modded.exe" %command%`，或双击了 `ECHO.modded.exe` / `start-echo-with-mods.cmd`。未改启动项时，Steam 原版入口不会走隔离运行时与 inspector bootstrap。

再确认注入通道真的通：`http://127.0.0.1:9229/json` 有响应，包在 Loader 的 Mods 页是**已启用**状态，`node ShinawaseLoader\testing\cli.mjs doctor --json` 里不是 `cdp_unreachable`。`ECHO.modded.exe` 是单实例：已有 modded ECHO 在跑时它记日志并以退出码 4 直接结束（见 `ShinawaseLoader/Logs/modded-host.log`），这一次什么都没有注入。安装器的「启动 ECHO」一步现在会先退出同目录的旧实例、启动后校验调试端口，校验不过会明确报错而不是只显示「完成」。

**ECHO 43.3+ 双击 `ECHO.modded.exe` 立刻退出？**  
新版 Electron 会校验 `app.asar` 的 header hash 和每个文件的 SHA256 blocks。隔离运行时必须使用独立的 `ECHO.exe` 副本；打补丁时会重算文件 integrity 并同步 exe 内的 header hash，不要 hardlink Steam 原版 exe。Steam 更新后 Loader / `ECHO.modded.exe` 会自动对照指纹并调用 `runtime-sync.mjs`；也可手动 `node ShinawaseLoader.mjs sync-runtime --force`。

**日志在哪里？**  
游戏目录旁：`ShinawaseLoader/Logs/loader.log`（运行与包日志）、`ShinawaseLoader/Logs/errors.log`（仅错误，Loader 退出时还会写下 `loader exited code=`）、`ShinawaseLoader/Logs/loader-stderr.log`（Loader 进程的 stderr，崩溃栈只出现在这里）、`ShinawaseLoader/Logs/modded-host.log`（`ECHO.modded.exe` 启动器自身的记录，例如因已有实例占用而退出）。`loader.log` 与 `errors.log` 超过 8 MB 时轮换为同名的 `.1` 文件，只保留上一份。

**语言选错了？**  
删除或编辑 `%LOCALAPPDATA%\ShinawaseLoader\selection.json`，或在应用内 Loader 页切换。也可用 `--locale`。

**需要卸载 Loader？**  
通过 `.\setup-modloader.bat -Action menu` 选择卸载。Mods / Plugins 文件夹会保留。

## ⚠️ 免责声明

ShinawaseLoader 是独立的社区工具，与 ECHO 本体及其内置插件系统分属不同项目；它不是 ECHO 的官方组件，其开发、分发和维护不代表 ECHO 官方。

请仅在遵守适用法律、ECHO 使用规则及相关权利人授权的前提下使用。严禁将 ShinawaseLoader 或通过它加载的内容用于违法行为、商业经营或盈利、侵犯著作权等知识产权、未经授权访问或修改他人系统、侵犯隐私，以及传播恶意内容。第三方 Mod / Plugin 由各自作者提供；用户应自行确认其来源、权限与使用条件，并对自己的使用行为负责。

每次打开安装器时会要求确认免责声明。只有选择「同意并继续」才能使用安装器；选择「不同意并退出」、按 Esc 或关闭窗口，本次操作立即结束。通过 `ECHO.modded.exe`、Steam 启动项或 Loader 命令启动时不会重复询问。

本工具仅向用户本机的 ECHO 实例注入已启用的社区包。默认路径不修改 `ECHO.exe`，也不改写已安装的 `app.asar`。可选的 `app-asar-bridge` 与隔离运行时 `ECHO.modded.exe` 均可逆；运行日志位于 `ShinawaseLoader/Logs/`，卸载 Loader 时会保留 Mods / Plugins 文件夹。

## 🤝 贡献

欢迎在 [GitHub Issues](https://github.com/ChunchunOwO/ShinawaseLoader/issues) 报告问题，或基于 `main` 提交 Pull Request。请说明变更目的与验证方式；文档与示例请与现有风格保持一致。
