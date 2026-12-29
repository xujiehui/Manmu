# 媒体任务

向 `POST /api/jobs` 提交任务，载荷示例：

```json
{
  "id": "本次请求的唯一编号",
  "type": "export",
  "source": "local",
  "projectId": "项目编号",
  "label": "第 1 集",
  "input": {"episodeId":"剧集编号","format":"mp4","revision":1,"height":1080,"fps":25,"subtitles":true}
}
```

将示例中的中文占位编号替换为真实 ID，任务 ID 使用 UUID。生成类任务可附带 `shotId` 供工作台定位。轮询 `GET /api/jobs/:id` 的 `status`、`progress`、`error` 和 `result`。分镜文本返回 `result.text`，媒体及导出任务返回当前项目授权的 `result.url`。只有任务成功后才会提交新素材。客户端仍需选择是否将结果用于镜头。

## 生成

云端任务的 `source` 传 `platform` 或 `personal`；本机配音和导出传 `local`。平台和个人密钥不自动切换。Google 与 OpenAI 密钥不能混用。所有生成任务的 `input.prompt` 必填。兼容旧客户端：不提供 `profileId` 表示使用内置服务，内置服务未指定 `input.model` 时使用下表首选项。

| type | 平台密钥 | 适配器及可选参数 |
|---|---|---|
| text | OPENAI_API_KEY | OpenAI Responses，gpt-6.1-terra。 |
| image | OPENAI_API_KEY | gpt-image-2、gpt-image-2.6-flare、gpt-image-2.6-sunburst。ratio 为 9:16、16:9 或 1:1，reference 为项目内参考图 URL，提供后改用图片编辑接口。 |
| video | GEMINI_API_KEY | Gemini Interactions，gemini-omni-1.2-flash。reference 可选；duration 为 3 至 15 秒的整数，默认 4。支持 16:9、9:16；方形项目按横向生成，剪辑时居中裁切。 |
| speech | OPENAI_API_KEY | gpt-4o-mini-tts。voice 默认 alloy，也支持 coral、nova、onyx、marin、cedar 等。speed 为 0.5 至 2。 |
| local-speech | 无 | 调用服务主机上的 macOS say 或 Windows System.Speech（后者待实机验收），voice 取自 GET /api/capabilities 返回的 localSpeech.voices[].id，speed 范围同上。 |

云端接口测试使用模拟请求，不代表任何特定账号有模型访问权。官方 [OpenAI 模型变更](https://developers.openai.com/api/docs/deprecations) 公告列出的 gpt-4o-mini-tts、gpt-image-2 截止日期分别为 2027-01-06、2027-02-10。升级时同时检查模型白名单、接口格式及默认选项；图片可手动切换到 Flare 或 Sunburst。视频使用 [Gemini Omni REST](https://aistudio.google.com/docs/omni)。

### 个人服务与模型

注册账号可在模型设置中维护多套服务。`GET /api/capabilities` 返回本人的服务和默认选择。提交个人服务任务时须指定 `source: "personal"`、服务的 `profileId` 和 `profileVersion`，以及该能力下已配置的 `input.model`。任务不消耗平台额度，外部费用由供应商收取。

| provider | 接口与能力 |
|---|---|
| `ark` | 火山方舟北京区域 API Key。豆包文本用 Chat Completions；[Seedream](https://docs.volcengine.com/docs/ark/image-generation-api) 最多发送 5 张项目参考图；[Seedance](https://docs.volcengine.com/docs/82379/1520757) 支持一张首帧，关闭自动配音。模型填已开通的 Model ID 或 Endpoint ID。 |
| `doubao` | [豆包语音 V3 SSE](https://www.volcengine.com/docs/6561/1598757?lang=zh)，单独配置语音控制台 API Key、资源 `seed-tts-2.0` 和对应的 2.0 音色。 |
| `compatible` | 公网 HTTPS OpenAI 兼容服务，Base URL 包含版本路径（如 `https://example.org/v1`），但不含终端操作名。支持 `chat/completions`、`images/generations`、`images/edits` 和 `audio/speech`。不支持参考图编辑时将 `edits` 设为 `false`。不支持视频。 |

- 个人服务音色列表使用原始音色 ID；任务 `input.voice` 使用 `cloud:供应商:音色ID`，例如 `cloud:doubao:zh_female_shuangkuaisisi_uranus_bigtts`。旧 OpenAI 音色和本地音色仍用原 ID。
- `POST /api/models/test` 仅读取模型目录，不发生成请求。目录可见不表示账号有生成权限。豆包语音不提供该目录检查，因此返回未验证。
- Seedance 时长向上取整，限制为 4 至 15 秒；可识别的 2.5、2.6 型号上限 30 秒。取得上游任务编号后，轮询或下载中断可手动重试原任务，不重复创建。供应商明确返回失败、取消或过期后，再次重试会新建任务，可能产生费用。未能取得编号时，应先核对供应商侧提交状态。
- 仅使用可信供应商。参考图经处理后发送，生成结果中的远程素材须通过公网 HTTPS 直接下载，不允许重定向，不会附带模型密钥。停用、修改或删除配置后，原版本的任务不可重试。

## 导出前检查

调用 `GET /api/projects/:id/episodes/:episodeId/preflight?format=mp4&fps=24`，以返回的 `revision` 填入导出任务的 `input.revision`。修改项目、更换格式或变更帧率后需再次检查。返回的 `issues` 是包含 `code`、`severity`、`message` 和可选 `shotId` 的数组。渲染器会对提交时的快照再检查一次。

- 个人项目未全审时必须由用户确认后传入 `input.confirmUnreviewed=true`。团队正式 MP4 必须逐镜通过当前版本的审片，确认字段不能覆盖此规则。其他格式不要求通过审片。
- `error` 阻止导出：剧集为空、镜头或总时长超限、必需媒体缺失、损坏、无访问权限，或 MP4 入点越界、MP4 和分轨包的有效配音长于镜头。
- `warning` 允许确认后继续：配音与台词未同步、静音、个人项目未审片、视频短于镜头等。ZIP 可用于未完成的剧集，但所有已引用的文件都必须有效。SRT 不读取任何媒体文件，空台词会提示产物为空。
- 单次检查只解析一次相同的文件引用，最多四个并行 FFprobe 进程。检查涵盖流类型、画面尺寸和时长，不能代替逐帧解码或人工审片。

## 导出

- `mp4`：H.264、AAC 双声道、48 kHz。height 表示短边，支持 720/1080；fps 可选 24/25/30；subtitles 默认开启。横竖屏均居中裁切。优先使用镜头视频，视频不足时停留末帧；视频原声静音，独立对白与整集循环背景音混合。对白超过镜头长度会中止并报告镜号。
- `srt`：按镜头的原始目标时长计算毫秒级时间码，跳过空白对白。
- `zip`：包含素材、episode.json 时间表、episode.srt 及可用的授权说明。重复使用的文件只存一次，通过时间表引用。
- `stems`：整集分轨交付 ZIP。无需准备画面，按毫秒时间线与 SRT 对齐，不按视频帧率取整。
- 每集最多 500 镜、60 分钟，单镜 0.1 至 300 秒。烧录中文字幕需要系统提供中文字体（macOS 可使用冬青黑体简体中文，Windows 可使用微软雅黑，Linux 建议安装 Noto Sans CJK SC）。
- 本地验证：`npm test -w @manmu/media`。正式部署需要隔离用户上传文件的转码进程，检查 FFmpeg 二进制的许可证与安全更新。

### 整集分轨

预检和任务提交都使用 `format: "stems"`。输出 `episode-stems.zip`，其中四轨均为 48 kHz、16 位、双声道 PCM WAV，从时间零开始并补静音至整集结束。以下文件可直接导入剪辑软件：

| 文件 | 内容 |
|---|---|
| `dialogue.wav` | 角色对白，保留各镜头配音音量。 |
| `narration.wav` | 说话人是「旁白」或为空的配音。 |
| `music.wav` | 仅使用已导入的剧集配乐，应用音量并循环至片尾；未设置配乐时静音。 |
| `mix.wav` | 上述三轨叠加的试听混音。 |
| `episode.srt` | 与单独导出 SRT 相同的字幕。 |
| `tracks.json` | 采样规格、镜头编号和起止毫秒、说话人、所属声轨、音量及源片段区间。 |
| `CREDITS.txt` | 项目署名和授权说明；未填写时明确标注。 |

配音遵循绑定到当前音频的 `audioRange` 剪辑区间，视频入点 `trim` 不改变配音位置。预检会报告未配音、静音和台词变化；没有任何可听轨道时提示 `SILENT`，仍可导出定长空轨。渲染时额外检查解码后的样本数，超时会报告镜头编号并停止，不截断或挤占下一镜头。
