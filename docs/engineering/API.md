# API 约定

所有路径以 /api 开头。浏览器同源会话，JSON 请求；文件上传使用原始字节。常规失败返回 error 文本：400 参数错误，401 会话失效，403 越权，404 不存在或不可见，409 冲突，422 不满足成片审核规则。连接检测的供应商结果另见下文。

| 方法与相对路径 | 约定 |
|---|---|
| GET /me；POST /register、/login、/logout | 账户摘要与访客会话，注册或登录传 username、password |
| PUT、DELETE /key；GET /ledger | 保存或移除个人供应商密钥，读取本人流水。密钥不得写日志 |
| GET /capabilities | platform、localSpeech（available、voices、reason）、cloudVoices、modelOptions。音色使用返回的 id |
| POST /models/test | provider 为 openai 或 gemini，source 为 platform 或 personal，models 为能力名到模型 ID 的映射。仅查目录；检查 ok、available、missing 或 code、message，不用 HTTP 200 推断授权 |
| GET、POST /projects；GET、PUT /projects/:id | 创建传 data、可选 copyFrom；保存传 revision 和完整 data，响应含新 revision、role、data |
| GET、POST /projects/:id/members；DELETE /projects/:id/members/:userId | 添加或修改成员传 username、role。首次邀请 editor 或 reviewer 会推进项目版本 |
| GET /projects/:id/locks；PUT、DELETE /projects/:id/locks/:shotId | 查询、占用、释放制作锁，锁约 90 秒到期 |
| POST /projects/:id/files；GET /files/:filename | 按 Content-Type 上传，单文件上限 150 MB，授权后获取 |
| GET /projects/:id/production、/projects/:id/tasks | 项目消耗、预留和可筛选团队任务 |
| GET、POST /jobs；GET /jobs/:id | 近期任务、幂等创建和单项详情；提交包含唯一 id、projectId、type、source、input，可附 label、shotId、batchId |
| POST /jobs/:id/cancel、/jobs/:id/retry、/projects/:id/tasks/retry-failed | 取消、按原始输入重试、本人同批失败重试；服务端重新检查权限和费用 |
| GET /projects/:id/episodes/:episodeId/preflight | format 为 mp4、srt、zip 或 stems，fps 为 24、25 或 30；返回 revision、issues |
| GET /admin；POST /admin/credits | 仅平台管理员，查看运营数据与调整点数 |

## 审片与导出

在已保存版本修改 data.reviews[shotId].status 或追加 comments，原样保留或省略 approved 与 history，不得自行写入证据。审核者不得改其他数据。先保存镜头，再通过审片。遇 409 重新读取并复核，不可自动重放批准。

导出示例，实际请求须替换项目、剧集、任务 UUID 和修订号：

```json
{
  "id": "00000000-0000-4000-8000-000000000001",
  "projectId": "project-id",
  "source": "local",
  "type": "export",
  "input": {"episodeId":"episode-id","revision":12,"format":"mp4","fps":24,"height":1080,"subtitles":true}
}
```

仅个人项目存在未审镜头且用户已确认时，才传 input.confirmUnreviewed=true。团队不能用该字段绕过门禁。预检 severity=error 须先修复，警告应逐项核对。预览不提交 MP4 任务。

## 模型诊断

连接检测不接收任意供应商地址，不生成内容。unconfigured、authentication、permission、rate_limit、timeout、network 分别提示缺配置、鉴权失败、访问受限、限流、超时和网络问题。模型可见不等于能生成。真实调用前另行核准授权和费用；任务状态与消耗以服务端为准。
