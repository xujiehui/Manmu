# 漫幕桌面端

## Intel Mac · macOS 12 Monterey

Intel Mac 使用文件名以 `-intel-x64.dmg` 结尾的安装包，最低系统版本为 12.0。打开镜像，将 `Manmu Studio.app` 拖到「应用程序」，从那里启动。不需要另装 Node.js、FFmpeg 或 Rosetta。Apple Silicon 使用 `-arm64.dmg`。两版使用相同的工作区目录，替换应用前请退出旧版并备份工作区。内测包未签名及公证。

目标机自测：安装后打开一次漫幕并退出。确认系统安装了中文语音，解压 `Manmu-Mac-Check.zip`，在可写目录中双击 `Check-Mac.command`。测试只使用临时工作区，自动打开和关闭应用两次，检查分镜编辑、图片上传、中文配音、MP4 播放和重启恢复。报告 `Manmu-Check-*.txt` 在自测工具目录内，不需要单独的开发环境。只有在 Intel 处理器和 macOS 12 上才会显示目标机验收通过。

开发者可在已安装 Xcode Command Line Tools 的 macOS 构建机执行 `npm ci` 和 `npm run package:mac:intel`。该命令使用临时工作区安装锁定的 Intel 原生依赖，输出到 `work/release/intel/`，不覆盖 arm64 包。可以在 `work/electron-cache/intel/` 放入匹配锁定版本的 Electron 官方 darwin-x64 ZIP，构建时会检查其 SHA-256。未提供时由 electron-builder 下载。使用 `npm run package:mac:check` 在同一目录生成独立自测工具。

构建结束会校验 DMG，挂载后核对应用的最低系统版本、所有 Mach-O 的 Intel 架构与部署目标及媒体程序执行权限。也可对已安装的应用运行 `node apps/desktop/verify-intel.mjs "/Applications/Manmu Studio.app"`。这些是静态检查；在目标机上还应检查启动、编辑、保存和重启、素材上传、中文配音及 MP4 导出。

## 源码启动

在项目根目录使用 Node.js 24.2+（推荐 26）安装并启动：

```sh
npm ci
npm run build
npm run desktop
```

如果安装依赖时禁用了安装脚本，请先允许依赖脚本，再从根目录重新运行 `npm ci`。首次下载需要访问 GitHub 的 Electron Releases。

## 选择工作区

- 首次打开默认进入本机工作区，不再探测其他端口。点击顶栏的工作区名称或菜单「切换工作区」，可连接已构建的漫幕服务，例如 `http://127.0.0.1:46381`。用相同注册账号登录即可共享项目，访客身份不在两端共享。
- 本机工作区在回环地址启动独立服务。此模式使用本机的数据库、上传目录、模型配置和 FFmpeg 渲染器，打包后不依赖单独安装的 Node.js 或 FFmpeg。本地语音读取 API 所在主机的系统音色：macOS 使用 say，Windows 使用 PowerShell 和 System.Speech（待 Windows 实机验证）。缺少音色时可上传或显式选择云端。可设置 `MANMU_STANDALONE=1` 使用本机模式。
- 连接已有 Web 服务器：macOS 使用 `MANMU_SERVER_URL=https://studio.example.com npm run desktop`。Windows PowerShell 先设置 `$env:MANMU_SERVER_URL='https://studio.example.com'` 再执行 `npm run desktop`。此模式要求 HTTPS 站点根地址；本机开发可用 `http://127.0.0.1:46380`。连接失败不会自动切换工作区。下载始终保存至桌面设备，渲染由所连接的服务器执行。

菜单栏标明当前工作区和服务地址。切换前先保存原项目；若未能保存，取消切换，恢复网络后点「重试」，处理冲突后再切换。原有本机任务在切换后可继续执行。重启时优先采用显式环境变量（服务器地址优先于独立模式），否则恢复上次成功选择；服务器失联时可重连或改选，不会自动切换到另一个库。

各工作区单独保存登录信息及网页缓存。**单机数据不会自动上传到线上**。请尽早将访客身份注册为账号，避免会话过期后无法访问访客项目。

## 数据和任务

本机数据库、文件和密钥默认在应用用户目录的 `studio/` 子目录，可用 `MANMU_DATA` 自定义绝对路径。macOS 的应用用户目录通常为 `~/Library/Application Support/Manmu Studio`，Windows 通常为 `%APPDATA%\Manmu Studio`。退出后备份整个目录，包括密钥文件 `secret`。不要让多个服务共用同一个数据库目录。

本机工作区默认在 4319 端口监听，仅允许本机访问；端口占用时改用随机端口。退出整个桌面程序会中断本机正在执行的任务，排队任务下次启动时继续。在线工作区的任务可继续在服务端运行。菜单「文件」可以打开最近下载目录、清理网页缓存；清理不会删除项目。

## 验证与构建

在根目录执行 `npm run test:desktop`。测试使用临时目录，检查沙箱、MP4 渲染、项目恢复、本机与两个在线工作区同名项目隔离、连续三次重启、断线重试和未保存时阻止切换。有中文系统音色时还会检查配音、播放、成片非静音和重启后录音读取。未安装音色时明确报告语音未验收。

复测成品时设置 `MANMU_TEST_EXECUTABLE` 为已打包的可执行文件绝对路径，再执行 `npm run verify -w @manmu/desktop`。指定 `MANMU_TEST_ARTIFACTS` 为截图目录，另设 `MANMU_TEST_VIDEO=1` 可录制测试窗口。正式验收使用 `MANMU_REQUIRE_SPEECH=1`，缺少中文音色时会报错而非跳过。测试还会在第四次重启模拟探测正常、窗口加载时断网，验证可改选本机。

Windows x64 实测：安装中文系统语音和 Node.js x64，在源码根目录运行 `npm ci`。先安装 NSIS 包，按实际安装路径设置下方第一项；也可先用 `work\release\win-unpacked\Manmu Studio.exe` 验证目录包。PowerShell 示例：

```powershell
$env:MANMU_TEST_EXECUTABLE = (Resolve-Path "$env:LOCALAPPDATA\Programs\Manmu Studio\Manmu Studio.exe").Path
$env:MANMU_TEST_ARTIFACTS = "$PWD\work\desktop-windows"
$env:MANMU_TEST_VIDEO = "1"
$env:MANMU_REQUIRE_SPEECH = "1"
npm run verify -w @manmu/desktop
```

在对应平台使用 `npm ci` 后执行 `npm run package`。macOS 生成 DMG，Windows 生成 NSIS 安装程序，输出在 `work/release/`。使用匹配系统与处理器架构的构建机器以包含正确的 FFmpeg 和 Canvas 二进制文件。内测包未提供签名凭据；正式分发前需设置签名、macOS 公证以及核对第三方依赖和素材的分发许可。
