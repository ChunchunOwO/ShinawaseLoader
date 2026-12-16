# ShinawaseLoader

给 [Steam 版 ECHO](https://store.steampowered.com/app/5105090/?l=schinese) 加载外部 Mod 用的，支持 [窗户](https://zh.wikipedia.org/wiki/%E7%AA%97%E6%88%B7)系统、macOS 和 Linux。默认靠本机 CDP 往主窗口里塞脚本，绕开 ECHO 自带插件 VM 那套[沙箱](https://zh.wikipedia.org/wiki/%E6%B2%99%E7%AE%B1)，也不会往 Steam 原版程序和 `app.asar` 里乱写东西，所有补丁全打在 `modded-runtime` 隔离副本上。

[下载](https://github.com/ChunchunOwO/ShinawaseLoader/releases/latest) / [安装](#怎么装--setup) / [Mod Market](https://echo.shiinasuki.com/mod-market/) / [SDK](ShinawaseLoader/SDK.md) / [测试与验收](ShinawaseLoader/TESTING.md)

本来以为写个 ModLoader 就是开个调试端口注注 JS 混日子，直到 ECHO 上游决定拿 [Rust](https://store.steampowered.com/app/252490/Rust/) 和 [GPUI](https://www.gpui.rs/) 把 Electron 整个拆掉，我才发现这年头上游重造一遍轮子，下游做插件加载器的也得跟着把浏览器重造一遍。

```js
window.window = window;
```

以上是本人在 Node.js 里为了给一款原生 Rust 音乐播放器做兼容写出来的[人类早期驯服 JavaScript 实录](ShinawaseLoader/zankyo-compat.mjs#L311-L312)。

## 怎么装 / setup

### Windows（外置注入，默认）

去 [Releases](https://github.com/ChunchunOwO/ShinawaseLoader/releases/latest) 下个 `ShinawaseSetup-<版本>.exe`，装个管理器到当前用户目录，不要管理员权限。喜欢下绿包的直接去拿 `ShinawaseLoader-<版本>.zip` 解压点开 `ShinawaseManager.exe`，拿源码的直接双击根目录 `setup-modloader.bat` 也能拉起同一个界面。

打开管理器确认扫出来的 ECHO 目录（扫不到就手动给它指一下 `ECHO.exe`），安装方式别瞎改留着默认的**外置注入**，直接点[一键安装](ShinawaseLoader/manager/Strings.cs#L88)。

装完别傻傻去开 Steam 原版，去开 ECHO 目录里多出来的那个 **`ECHO.modded.exe`**。看到侧栏**设置**上面多了一行 **Shinawase** 就说明挂上了，点进去能逛 **Mod Market**，也能在 **Mods** 页把 `.echomod` 或 `.echo` 文件直接拖进去开关和改配置。

> [喵！请设置 Steam 启动项](ShinawaseLoader/i18n.mjs#L234)
>
> 别看我，这句话真是[软件](https://zh-classical.wikipedia.org/wiki/%E8%BB%9F%E9%AB%94)自己弹窗说的。

想直接从 Steam 库里点**开始游戏**拉起带 Mod 的版本，安装时候顺手勾上**自动设置 Steam 启动项**。因为 Steam 那个死老冯 `localconfig.vdf` 在它自己活着的时候根本不让你外部落盘（退出时直接给你覆盖回去），管理器写入前会先备份配置文件再把 Steam 短暂关掉重开。想自己手填就去 Steam 库右键 ECHO → 属性 → 通用 → 启动选项，塞进这一行（`<ECHO_ROOT>` 换成 ECHO 实际目录）：

```text
"<ECHO_ROOT>\ECHO.modded.exe" %command%
```

<details>
<summary>创意工坊版（不生成 EXE，也不用改 Steam 启动项）</summary>

管理器里切到**创意工坊**，或者直接去下载 [shinawase-workshop.zip](https://github.com/ChunchunOwO/ShinawaseLoader/releases/latest/download/shinawase-workshop.zip) 拖进原版 ECHO 的创意工坊页面，启用的时候在 ECHO 弹窗里批一下**完整系统访问**（`system:full`）。

手动导完记得去 **ShinawaseLoader** 页面点一下[立即以 Mods 重启 ECHO](workshop/shinawase-loader/src/panel.js#L9)，嫌每次重开原版麻烦就把那页的自动切换打开。本质上这个[工坊版](workshop/shinawase-loader/README.md)是在借 ECHO 自己的 `RunAsNode` 跑同一套 Loader，因为 ECHO 工坊校验器见到 `.exe`、`.dll`、`.node` 和脚本[直接给你毙掉](workshop/shinawase-loader/README.md#L21-L25)，所以这个版本不带管理器也不带 Windows 原生扩展，真要用原生扩展还是得装回外置注入版。

</details>

<details>
<summary>macOS / Linux</summary>

先彻底退出正在跑的 ECHO，然后去仓库或发布包根目录跑脚本。macOS 提前自己装好 Node.js `22.23.2` 以上版本，Linux 没扫到 Node 22+ 脚本会自动给你从官方源拉下来校验哈希再塞进 `~/.local/opt`。macOS 双击 `start-mac.command` 进菜单按 `4` 安装、确认后按 `5` 启动，实在扫不到目录就按 `6` 把 `ECHO.app` 拖进去。

```bash
# macOS：填包含 ECHO.app 的目录
./setup-modloader.sh --yes --echo "<ECHO_ROOT>" --launch

# Linux：填同时有 ECHO 和 resources/app.asar 的目录
./setup-modloader.sh --echo "<ECHO_ROOT>" --launch
```

只要本体不想要预装包就加 `--no-packages`。装完以后改开 `ECHO.modded.command` 或 `ECHO.modded.sh`，对应的 Steam 启动项脚本装完会直接吐在终端里。

</details>

外部 Mod 没有沙箱，允许跑完整 Node 主进程脚本和原生代码，自己从网上乱拖来源不明的 `.echomod` 把电脑搞炸了别来找我。

## 没有浏览器了你在写什么 / zankyo cope

以前给 Electron 版 ECHO 写外部 Mod 的时候，Loader 只要连上本地 9229 端口把代码注进主窗口，你往页面里塞 `document.createElement` 还是往 `innerHTML` 里糊 CSS，怎么画出来全归[谷歌](https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/core/html/parser/)自己[操](https://zh.wikipedia.org/wiki/%E6%80%A7%E4%BA%A4)心。

结果 ECHO 跑去用 Rust 和 GPUI 重写了客户端（Zankyo），Chromium 没了，`document` 没了，连整个 DOM 树都一起飞升了，Rust 宣传了这么多年[所有权转移](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html)我算是亲身体会到了，本来属于谷歌工程师的活一觉醒来全转移到我手里了。

为了不让只调几个播放 API 或者画个按钮侧栏的旧 Mod 集体当场去世，Loader 只好在 Node 里手搓了一个极其抽象的假浏览器出来糊弄旧代码：上面那句 `window.window = window` 是真的，HTML 标准那整套[解析规范](https://html.spec.whatwg.org/multipage/parsing.html)在本仓库里则被精准压缩成了[一行正则](ShinawaseLoader/zankyo-page.mjs#L6)。

令人[蒙古](https://zh.wikipedia.org/wiki/%E8%92%99%E5%8F%A4%E5%9B%BD)的是这套[兼容实现](ShinawaseLoader/zankyo-page.mjs#L13-L43)的脾气非常大：

- 读到 `style="..."` 当场扔掉，写了跟没写没任何区别。
- 标签只认 `h1-h6`、`p`、`div`、`span`、`button` 和 `br`，其余文字节点丢给 GPUI 画完就地遗忘。
- [`querySelector`](ShinawaseLoader/zankyo-page.mjs#L40-L43) 不管你往里传什么 `#id`，它都只去按钮列表里找一遍，找不到就给你返回 `null` 或者干脆抛个不支持选择器出来。
- 支持 `div` 也支持 `span`，但是 `div` 里面嵌套一个 `span` 这种过于激进的前端黑科技目前直接抛 `electron_mod_requires_port`。

如果你实在不能接受没有完整 DOM 和 CSS 的日子，急需一个能一次性把渲染引擎连带 JavaScript 运行时全请回来的替代方案，这边已经帮你物色好了一个非常成熟的[跨平台 UI 框架](https://www.electronjs.org/zh/)，建议直接去 ECHO 仓库发 PR。

### 到底哪些能跑

[发射台](https://zh.wikipedia.org/wiki/%E5%8F%91%E5%B0%84%E5%8F%B0)会[自己检测](ShinawaseLoader/echo-runtime.mjs#L49-L96)目标究竟是 Electron 还是带 Shinawase 接口的 Zankyo 构建。GPUI 适配目前还是实验状态，每次拉起来都会老实提示一句“Zankyo 版本适配正在进行中，不保证完全可用性。”

只用 `window.echo` 调播放控制、偏好设置，或者侧栏只有几个干瘪按钮和文字的老 Mod 可以直接装上碰碰运气。加载时报了 `incompatible` 就老实去翻[兼容列表](ShinawaseLoader/SDK.md#electron-api-compatibility-on-zankyo)看缺了哪根筋，吃完整 DOM、CSS、Electron 主进程或者旧 `.node` 扩展的包别指望兼容层发功了，老老实实重写原生入口。

正式给 Zankyo 写的包走两条路：`zankyo.entry` 由 Loader 建加密会话跑在全权限 Node 里（[内置那三款移植包](examples/ZANKYO-PORTS.md)用的就是这套），`gpui.entry` 走 ECHO 自己的标准插件接口，在 ECHO 插件页里自己点授权和启用，不归这个外部 Loader 管。

## 写 Mod / skill issue

复制 [Electron 模板](ShinawaseLoader/mod-template) 或者 [Zankyo 模板](ShinawaseLoader/zankyo-template) 改名 `MyMod/`，把 `echo.mod.json` 里的 `id`、`name`、`version` 填明白。入口拿到 `echoExternalMod` 之后，你注册上去的侧栏页、事件监听器和定时器必须全塞进[返回的清理函数](ShinawaseLoader/mod-template/mod.js#L61-L65)里退掉，别禁用一次留一地内存泄漏和僵尸定时器恶心自己。

装个 Node.js `22.23.2` 以上版本在仓库根目录做离线检查和打包，静态编译和模拟 DOM 泄漏审计都能离线跑通，GPUI 的界面长什么样还是得自己拉起 ECHO 眼见为实：

```sh
node ShinawaseLoader/testing/cli.mjs check ./MyMod --json
node scripts/pack-echomod.mjs ./MyMod ./MyMod.echomod --zip
```

别闭着眼睛瞎猜 API，先看文档和类型定义：[SDK](ShinawaseLoader/SDK.md) / [Electron 类型](ShinawaseLoader/echo-external-mod.d.ts) / [Zankyo 类型](ShinawaseLoader/zankyo-external-mod.d.ts) / [测试与验收](ShinawaseLoader/TESTING.md)

## 炸了怎么办 / troubleshooting

- **侧栏没有 Shinawase**：十有八九是你托盘里还缩着一个原版 ECHO 没退出。Windows 启动器检测到互斥锁已经被占了会[直接退出](ShinawaseLoader/modded-host.cs#L174-L182)，先把原版彻底关掉再开 `ECHO.modded.exe`。入口出来了但 Mod 没反应就去 **Mods** 页看开关，重装 Loader 会保留你之前的停用状态。
- **装完某个包启动即闪退**：外置版直接跑 `ShinawaseLoader/start-echo-safe.cmd`（macOS 跑 `start-echo-safe.command`，Linux 跑 `start-echo-safe.sh`），跳过全部包和原生宿主拉起 ECHO 把那个祸害删了。
- **Steam 更新 ECHO 把 Mod 冲没了**：不会，独立启动器会用 [`runtime-sync.mjs`](ShinawaseLoader/runtime-sync.mjs) 重新把新的可执行文件和 `app.asar` 同步进 `ShinawaseLoader/modded-runtime/` 副本再打补丁。记住原版和 Mod 版默认共用同一份用户数据目录，要隔离测试自己配环境变量 `ECHO_USER_DATA_PATH_OVERRIDE`。
- **不想每次启动检查更新**：去安装目录翻 [`ShinawaseLoader/loader.config.json`](ShinawaseLoader/loader.config.json)，把 `"autoUpdate"` 改成 `false`。工坊版跟着创意工坊条目更新，管理器每次重新导入新版时 ECHO 会再让你点一次权限确认。
- **卸载**：进 Shinawase Manager → **设置 → 卸载 ShinawaseLoader**，记得勾上**同时恢复 Steam 启动项**，你装过的 `Mods/` 和 `Plugins/` 目录会留下来（去 Windows 系统设置里点卸载只卸管理器这一个壳子）。
- **提 Issue**：去 [Issues](https://github.com/ChunchunOwO/ShinawaseLoader/issues) 把操作系统、ECHO 版本、Loader 版本、启动方式和复现步骤写清楚。日志全躺在 `ShinawaseLoader/Logs/` 底下（看 `errors.log` 和 `loader.log`，Loader 自己没起来看 `loader-stderr.log`，Windows 启动器看 `modded-host.log`），复制报错前后几行之前先把你自己的账号、Cookie、Token 和电脑用户名路径抹掉，别把凭据直接发到网上让人看笑话。

<details>
<summary>使用约定</summary>

ShinawaseLoader 是独立社区项目，与 ECHO 官方无关。仅供个人学习、研究和技术交流。请遵守当地法律、ECHO 使用规则和第三方服务条款，仅使用已获授权的内容。禁止商业经营或盈利、破解盗版、绕过授权、侵权、未经授权访问或修改他人系统、侵犯隐私及传播恶意内容。第三方包由各自作者提供，使用前请确认来源、权限和使用条件，使用风险自行承担。

</details>
