# V0.9 验收记录

2026-12-27 · 本地内测 · macOS arm64、Node 26.14、Electron 41、Chrome、SQLite、FFmpeg。版本结论：**暂不放行**。六项 P0 的功能已实施，四项本地验收通过，两项需外部条件。V1.0 的 MM-008 另有桌面端专项记录，不代表整版放行。

## Intel Mac · macOS 12.0 Monterey 兼容构建

- `npm run package:mac:intel`：独立工作区安装锁定的 macOS x64 依赖。生成 `work/release/intel/Manmu Studio-0.1.0-intel-x64.dmg`，内测未签名、未公证。
- DMG 校验通过。只读挂载后检查 Info.plist 的最低版本为 12.0；18 个 Mach-O 均含 x86_64 且部署目标不高于 12.0，其中 Electron 41.10.7 主程序、辅助程序和框架为 12.0，Canvas 为 10.13，FFmpeg 与 FFprobe 为 10.9。可执行文件权限正常。1,669 个 JS、CSS、HTML 文件与已验证的 arm64 版一致。
- 构建机为 macOS 26.4 Apple Silicon，没有可用的 Intel 转译环境，启动 x64 进程返回架构错误 -86。以上为安装包兼容性检查，不是 Monterey 实机结果。待 Intel Mac 上验证安装、启动、镜头保存及重启、中文配音、导出与播放。
- 在 arm64 构建机解压独立自测工具，使用已打包应用内置的运行时、仅保留系统 PATH，验证分镜编辑、上传图片、Tingting 配音、MP4 播放和画面像素、非静音音轨、重启后图片与录音读取。缺少应用时报错；arm64 通过不标为 Intel 实测。目标机步骤见[桌面说明](../../apps/desktop/README.zh.md)。

## 2026-12-28 · 桌面端专项复测

- MM-008：使用独立临时目录和两个回环地址在线服务，验证同名项目的项目 ID、账号、会话分区和各自镜头内容。三次重启均恢复上次选择。断网未保存时阻止切换，取消保留输入，重试后读回原修改；启动时远端停服显示重连和改选，不切到本机。
- 在 macOS arm64 下运行 `npm test`（54 项，含未完成 HTTP 请求的退出回归）、`npm run test:browser`（4 组）和 `npm run test:desktop`。Electron 沙箱、Tingting 本地配音零点生成、播放、MP4 非静音解码、重启后原录音读取均通过。未调用云端模型或访问个人项目。
- 使用 Electron 41.10.7 打包，产物为 `work/release/desktop/Manmu Studio-0.1.0-arm64.dmg`。通过 `hdiutil verify`，只读挂载后用 `MANMU_TEST_EXECUTABLE` 指向镜像内可执行文件，运行 `npm run verify -w @manmu/desktop` 通过。切换实测录像：`work/desktop-dmg/mac-workspace.mp4`；同目录有离线、保存失败和恢复截图。
- 第四次启动验证：远端探测成功后，实际加载窗口时中断连接，可从故障页改选本机并恢复原账号、项目和镜头。严格语音模式下从更新的 macOS DMG 复测通过。处理了退出时 Chromium 未完成连接阻塞本地服务关闭的情况。
- Windows x64：按锁文件在隔离目录安装目标平台依赖，用 Electron 41.10.7 和 NSIS 工具集 1.2.1 交叉构建 `work/release/windows/Manmu Studio Setup 0.1.0.exe`。解开 NSIS 及其内置 app-64.7z 后检查主程序、FFmpeg、FFprobe、Canvas 均为 PE x64，7 个桌面源文件与 21 个 Web 构建文件逐字节匹配。只证明打包结果，不等价于 Windows 实机自测。
- 本轮未验证 Windows 实机、未使用发布签名和公证。按[桌面端说明](../../apps/desktop/README.zh.md)在已安装中文系统音色的 Windows 设备上复测并留存录像后，再判定跨平台验收。

## 按需求复核

| 需求与用例 | 状态 | 实测结果及可复现证据 |
|---|---|---|
| MM-001 · T01/T02 | 验收通过 | 个人未审确认前禁止提交；团队仅预览，修改已审镜头后待复核，再审后 MP4 成功。旧记录、成员变更、直接提交、单项及批量重试覆盖。见 e2e/production.mjs、e2e/review.mjs、apps/api/api.test.mjs、packages/core/review.test.mjs。 |
| MM-002 · T03 | 验收通过 | 4 秒镜头加 6 秒录音时阻断切分、MP4 和分轨。延长后两次切分，导出 6 秒对白 PCM 与源逐字节相符；明确裁短后输出与前 4 秒逐字节一致。组件交互实测阻断、延长及裁剪。见 packages/core/audio.test.mjs、packages/media/stems.test.mjs。 |
| MM-003 · T04 | 验收通过 | 实机生成两版、改词回切、恢复原词、上传、核对刷新及任务期间改词全部符合预期。原始对白、说话人、音色、语速及剪辑区间由测试核对。见 e2e/production.mjs、packages/core/audio.test.mjs。 |
| MM-004 · T05 | 验收通过 | 非所有者修改预算、回收及归档被拒；编辑不能通过或退回。浏览器双会话冲突后双方批注各一份，原决定不带入新版。见 apps/api/api.test.mjs、e2e/review.mjs。 |
| MM-005 · T06 | 外部阻塞 | macOS 系统音色发现、实际生成、导出通过；不支持时禁用及服务端拒绝通过。Windows 已测模拟枚举和中文输入，缺实机合成、解码、播放与重启证据。见 packages/media/system-speech.test.mjs、apps/api/capabilities.test.mjs。 |
| MM-006 · T07/T08 | 外部阻塞 | 模拟目录、密钥隔离、无扣费、鉴权与网络错误分类通过；未向真实模型提交生成。需授权素材、可用的 OpenAI 和 Gemini 账号及费用上限，再按 T08 记录四类真实产物、点数和供应商账单。 |
| T09 · 恢复 | 待验收 | apps/api/review-rollback.test.mjs 在独立合成旧库完成备份、升级、重审、还原、二次升级，备份与还原逐字节相同，SQLite 完整性与外键通过。桌面重启恢复通过。真实长篇网络中断、异常退出及恢复仍待演练。 |
| T10 · 完整作品 | 外部阻塞 | 尚未使用授权万字原文完成三集、每集 90 秒、合计至少 60 镜的三端联合制作。样例、模拟任务不抵扣此项。 |

## 回归证据

| 命令或环境 | 结果 |
|---|---|
| npm test | 51/51 通过，0 跳过：API 17、Web 8、core 11、media 15。开工基线 34 项。 |
| npm run build | 构建成功。 |
| npm run test:browser | production、series、review 全通过；验证 1920×1080 样例 MP4、AAC、约 48 秒，另测 SRT、分轨、跨集任务、窄屏及团队审片。该样例不是竖屏三集验收。 |
| npm run test:desktop | Electron 本地独立模式、沙箱、MP4 导出及重启恢复通过。 |
| macOS arm64 目录包 | 使用本机 Electron 发行目录打包，MANMU_TEST_EXECUTABLE 指向打包应用后再次运行 apps/desktop/verify.mjs 通过。未签名、未公证，非正式分发包。 |

测试数据按用例隔离并清理。工作区只读对照：7 个项目，修订合计 11，项目 JSON 总字符 26457，文件记录 5，活动任务 0。该统计只能用于检测意外改写，不代替备份。

## 下一轮

先在安装中文语音组件的 Windows 实机复跑 T06 和桌面测试，再以批准的预算执行 T08。标记模型、请求编号、产物尺寸及费用时必须脱敏。T09/T10 另排多端工作室验收；任何外部阻塞未解除前不宣称具备正式发布条件。
