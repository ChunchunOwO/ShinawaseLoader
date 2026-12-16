# ShinawaseLoader

给 [Steam 版 ECHO](https://store.steampowered.com/app/5105090/?l=schinese) 加载外部 Mod 用的，支持 Windows、macOS 和 Linux。

[下载](https://github.com/ChunchunOwO/ShinawaseLoader/releases/latest) / [安装](#安装) / [Mod Market](https://echo.shiinasuki.com/mod-market/) / [SDK](ShinawaseLoader/SDK.md)

我以前一直以为用 [Rust](https://store.steampowered.com/app/252490/Rust/) 重构万物的意思是你们用 Rust 把万物重构一遍，直到 ECHO 把 Electron 换成了 [GPUI](https://www.gpui.rs/) 我才知道你们用 Rust 重构一下，万物得跟着你们重构一遍。

我他妈就是那个万物。

以前给 ECHO 写 ModLoader 的时候我做梦也想不到有朝一日我还得负责实现 [`querySelector`](ShinawaseLoader/zankyo-page.mjs#L40-L44)，这个东西以前归[谷歌](https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/core/dom/container_node.cc)写，现在归我写了，关于 Rust 的[所有权转移](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html)我目前就理解到这里。

## 安装

Windows 去 [Releases](https://github.com/ChunchunOwO/ShinawaseLoader/releases/latest) 下 `ShinawaseSetup-<版本>.exe`，点[一键安装](ShinawaseLoader/manager/Strings.cs#L401)装好 Shinawase Manager，打开管理器再点一次[一键安装](ShinawaseLoader/manager/Strings.cs#L88)给 ECHO 装 Loader。确认 ECHO 的位置，没扫到就手选 `ECHO.exe`，安装方式保留默认的**外置注入**。

装完开 ECHO 目录里的 **`ECHO.modded.exe`**。侧栏设置上面多一行 **Shinawase** 就对了。点右边的箭头，去 **Mod Market** 装 Mod，或者把 `.echomod`、`.echo` 拖进 **Mods** 页，在这里启用、停用和改配置。

> [喵！请设置 Steam 启动项](ShinawaseLoader/i18n.mjs#L234)

这句话是软件说的。

想从 Steam 启动就在安装时勾上**自动设置 Steam 启动项**。管理器会备份配置，写入时需要短暂关闭 Steam。自己填就去 Steam 库里右键 ECHO → 属性 → 通用 → 启动选项，把 `<ECHO_ROOT>` 换成你的 ECHO 安装目录。

```text
"<ECHO_ROOT>\ECHO.modded.exe" %command%
```

下了 `ShinawaseLoader-<版本>.zip` 的解压运行 `ShinawaseManager.exe`，下了源码的双击 `setup-modloader.bat`。命令行安装用 `.\setup-modloader.bat -Action menu`。

<details>
<summary>创意工坊版</summary>

在管理器里选**创意工坊**，或者把 [shinawase-workshop.zip](https://github.com/ChunchunOwO/ShinawaseLoader/releases/latest/download/shinawase-workshop.zip) 直接拖进原版 ECHO 的创意工坊。启用时由你在 ECHO 里确认**完整系统访问**（`system:full`）。手动导入后去 **ShinawaseLoader** 页面点**立即以 Mods 重启 ECHO**。

[工坊版](workshop/shinawase-loader/README.md)用 ECHO 自带的 Node 来跑同一个 Loader，能在原版启动后[自动切换](workshop/shinawase-loader/src/panel.js#L9-L13)，不生成 `ECHO.modded.exe`，不用配 Steam 启动项。需要 Windows 原生扩展就装外置版。

</details>

<details>
<summary>macOS / Linux</summary>

退出 ECHO，用[仓库源码](https://github.com/ChunchunOwO/ShinawaseLoader)根目录的脚本。macOS 装好 Node.js 22.23.2 或更高版本，双击 `start-mac.command`，选 `4` 安装，确认目录后输入 `y`，选 `5` 启动。找不到 ECHO 就选 `6` 把 `ECHO.app` 拖进去。

```bash
# macOS，填 ECHO.app 所在的目录
./setup-modloader.sh --yes --echo "<ECHO_ROOT>" --launch

# Linux，填同时有 ECHO 和 resources/app.asar 的目录
./setup-modloader.sh --echo "<ECHO_ROOT>" --launch
```

Linux 没找到 Node 22+ 会自动下载并校验。只装 Loader 可以加 `--no-packages` 跳过预装包。下次开 `ECHO.modded.command` 或 `ECHO.modded.sh`，Steam 启动项装完会打印在终端里。

</details>

外部 Mod 不受 ECHO 内置插件 VM 的沙箱限制，可以带主进程脚本和原生代码。只装你信得过的包。

## ECHO 换了 GPUI，旧 Mod 还能用吗

Electron 版的 ECHO 里有一整个 Chromium，Loader 默认通过本机 CDP 把启用的 Mod 注入主窗口，你写 `document.createElement`，剩下的事情 Chromium 替你做了。

ECHO 用 Rust 和 GPUI 重写了界面，Chromium 没了，`document` 也跟着没了。你要是只调了几个播放 API 那还有救，Loader 给旧代码留了一份 [`window.echo`](ShinawaseLoader/zankyo-compat.mjs#L311-L314)。至于侧栏，给各位欣赏一下我们自己写的 [`querySelector`](ShinawaseLoader/zankyo-page.mjs#L36-L45) 到底是个什么水平。

```js
root.innerHTML = '<h1 id="title">标题</h1><button id="play">播放</button>';
root.querySelector('#play').onclick = () => console.log('找到了');
root.querySelector('#title'); // null
```

你说标题没了吧，屏幕上还写着标题两个大字，你说他在吧，找不到。我打开源码一看这玩意管你要找哪个 ID 他都去[按钮里面找](ShinawaseLoader/zankyo-page.mjs#L40-L43)。

因为 Loader 给旧侧栏做兼容的时候用[一行正则](ShinawaseLoader/zankyo-page.mjs#L6)把简单的 HTML 拆成了 GPUI 控件，标题交给 GPUI 画完就没他什么事了，按钮还得留着给你绑 `onclick`。把标题改成按钮就找到了。

所以如果你想提个 Issue 让我把剩下的 [CSS 选择器](https://www.w3.org/TR/selectors-4/)也实现一下，我这边有个现成的[开源项目](https://www.electronjs.org/zh/)建议 ECHO 考虑引入。

外部 GPUI 适配还在实验阶段，需要支持 Shinawase 接口的 Zankyo 构建，从 Loader 启动。启动器会[自动识别](ShinawaseLoader/echo-runtime.mjs#L67-L82)。看到 `incompatible` 先看[兼容范围](ShinawaseLoader/SDK.md#electron-api-compatibility-on-zankyo)，依赖完整 DOM、CSS 或 Electron 主进程的代码得移植。`zankyo.entry` 由 Loader 加载，`gpui.entry` 走 ECHO 的标准插件接口，显示 `gpui-plugin` 就去 ECHO 的插件页授权和启用。

## 写 Mod

复制 [Electron 模板](ShinawaseLoader/mod-template) 或 [Zankyo 模板](ShinawaseLoader/zankyo-template) 到 `MyMod/`，改 `echo.mod.json` 的 `id`、`name` 和 `version`。入口拿到 `echoExternalMod`，注册的页面、监听器和定时器记得[在返回的函数里清掉](ShinawaseLoader/mod-template/mod.js#L61-L65)。

在仓库根目录用 Node.js 22.23.2 或更高版本检查、打包。`check` 可以离线跑，GPUI 的实际界面还得开 ECHO 看。

```sh
node ShinawaseLoader/testing/cli.mjs check ./MyMod --json
node scripts/pack-echomod.mjs ./MyMod ./MyMod.echomod --zip
```

[SDK](ShinawaseLoader/SDK.md) / [Electron 类型](ShinawaseLoader/echo-external-mod.d.ts) / [Zankyo 类型](ShinawaseLoader/zankyo-external-mod.d.ts) / [测试与验收](ShinawaseLoader/TESTING.md)

## 启动、更新和卸载

侧栏没有 Shinawase，先从托盘退出 ECHO，再开带 Mod 的那份。Windows 启动器发现已有实例就[直接退出](ShinawaseLoader/modded-host.cs#L176-L182)。有 Shinawase 但 Mod 没反应，去 **Mods** 看开关，重装会保留之前的停用状态。

装完 Mod 就崩，外置版运行 `ShinawaseLoader/start-echo-safe.cmd` 跳过所有包和原生宿主。macOS 换成 `.command`，Linux 换成 `.sh`。

Steam 更新后，独立启动器会[同步](ShinawaseLoader/runtime-sync.mjs) Electron 运行时。补丁只打在 `ShinawaseLoader/modded-runtime/` 的副本上，不改 Steam 原版程序和 `app.asar`。**两份 ECHO 默认共用用户数据。**

外置版默认检查 Loader 更新，在安装目录的 [`ShinawaseLoader/loader.config.json`](ShinawaseLoader/loader.config.json) 里设 `"autoUpdate": false` 可以关掉。工坊版跟着条目更新，管理器重新导入新版时 ECHO 会再问一次权限。

Windows 卸载去 Shinawase Manager → **设置 → 卸载 ShinawaseLoader**，勾上**同时恢复 Steam 启动项**。`Mods/` 和 `Plugins/` 会留下。Windows 设置里的卸载按钮只卸管理器。

[报 Bug](https://github.com/ChunchunOwO/ShinawaseLoader/issues) 写上系统、ECHO 和 Loader 版本、启动方式、复现步骤。日志在 `ShinawaseLoader/Logs/`，看 `errors.log` 和 `loader.log`，Loader 崩了看 `loader-stderr.log`，Windows 启动器看 `modded-host.log`。贴出错附近几行，账号、Cookie、令牌和个人路径删掉。

<details>
<summary>使用约定</summary>

ShinawaseLoader 是独立社区项目，与 ECHO 官方无关。仅供个人学习、研究和技术交流。请遵守当地法律、ECHO 使用规则和第三方服务条款，仅使用已获授权的内容。禁止商业经营或盈利、破解盗版、绕过授权、侵权、未经授权访问或修改他人系统、侵犯隐私及传播恶意内容。第三方包由各自作者提供，使用前请确认来源、权限和使用条件，使用风险自行承担。

</details>
