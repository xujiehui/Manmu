import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { builtinProvider, cloudVoices, costs as prices, models, modelOptions, supportsMask, voiceKey } from '@manmu/core'
import { canvasInput, canvasJobTypes, supportsLastFrame } from '@manmu/core/canvas'
import { resolveProfile } from './models.mjs'
import { preflight } from '@manmu/media/preflight'
import { compositeEdit, generate as providerGenerate, ModelError, systemVoices } from '@manmu/media/providers'
import { check, jobMetadata } from './store.mjs'
import { readProject, assetResolver, editRoles } from './projects.mjs'
import { production, publicFields, view, validId } from './production.mjs'
import { checkMovie } from './reviews.mjs'
import { agentRoutes, claimGeneration, finishAgent } from './agent.mjs'

function checkCanvasNode(project, { canvasNodeId, type }) {
  if (!canvasNodeId) return
  const nodes = project.data.canvas?.nodes
  check(nodes && Object.hasOwn(nodes, canvasNodeId), 409, '画布节点已删除或未保存')
  check(canvasJobTypes[nodes[canvasNodeId].kind] === type, 400, '任务类型与画布节点不符')
}

function canvasSignature(project, request) {
  if (request.canvasNodeId == null) return null
  checkCanvasNode(project, request)
  const { input, signature, error } = canvasInput(project.data.canvas, request.canvasNodeId)
  check(!error, 400, error)
  const { episodeId, model, ...submitted } = request.input
  check((request.canvasSignature == null || request.canvasSignature === signature) &&
    isDeepStrictEqual(input, submitted), 409, '画布输入已更新，请重新确认后生成')
  return signature
}

function credentials(store, job) {
  const column = builtinProvider(job.type)
  if (job.profileId !== column) return resolveProfile(store, job.userId, job)
  if (job.source === 'local') return {}
  const google = column === 'gemini'
  const name = google ? 'Gemini' : 'OpenAI'
  if (job.source === 'platform') {
    const value = google ? store.env.GEMINI_API_KEY : store.env.OPENAI_API_KEY
    check(value, 400, '平台尚未配置 ' + name + ' 服务')
    return { apiKey: value }
  }
  const value = store.get('SELECT openai,gemini FROM users WHERE id=?', job.userId)?.[column]
  check(value, 400, '请先配置 ' + name + ' 密钥')
  return { apiKey: store.decrypt(value, job.userId + column) }
}

export function jobs(api, store, { art, render, generate }) {
  const { get, all, run, post, atomic } = store
  const active = new Map()
  const waiting = new Set()
  let stopped = false
  const current = id => {
    const row = get('SELECT ' + publicFields + ' FROM jobs WHERE id=?', id)
    return view(row, row.userId)
  }
  const ownJob = req => {
    const job = get('SELECT * FROM jobs WHERE id=? AND userId=? AND agentSession IS NULL', req.params.id, req.user.id)
    check(job, 404, '未找到任务')
    return job
  }

  // Reservations count toward both the member balance and the project-wide cap.
  function reserve(rows, project) {
    const n = get("SELECT count(*) n FROM jobs WHERE userId=? AND status='queued'", rows[0].userId).n
    check(n <= 150, 429, '排队任务过多，请稍后重试')
    if (project.data.budget && rows.some(job => job.cost)) {
      const { total } = get(`SELECT sum(cost) total FROM jobs WHERE projectId=?
        AND status IN ('queued','running','success')`, project.id)
      check(total <= project.data.budget, 402, '本次任务将超出项目预算，请调整预算')
    }
    for (const job of rows) {
      credentials(store, job)
      post(job.userId, -job.cost, '提交任务', job)
    }
  }

  function requeue(rows, project) {
    const now = Date.now()
    for (const job of rows) {
      // A retry keeps its original input and signature, even after edits to the upstream nodes.
      checkCanvasNode(project, job)
      if (job.type === 'export') {
        const saved = get('SELECT input,snapshot FROM jobs WHERE id=?', job.id)
        checkMovie(JSON.parse(saved.snapshot), JSON.parse(saved.input), project.data)
      }
      run("UPDATE jobs SET status='queued', error=NULL,createdAt=? WHERE id=?", now, job.id)
    }
    reserve(rows, project)
  }

  function fail(job, message, canceled = false) {
    atomic(() => {
      const updated = run(`UPDATE jobs SET status=?, error=?, progress=0
        WHERE id=? AND status IN ('queued','running')`, canceled ? 'canceled' : 'failed', message, job.id)
      if (updated.changes && job.cost) post(job.userId, job.cost, '任务退回', job)
    })
  }

  async function execute(job, signal) {
    let outputDir
    try {
      checkCanvasNode(readProject(store, job.userId, job.projectId, editRoles), job)
      const { apiKey, profile } = credentials(store, job)
      const payload = JSON.parse(job.input)
      outputDir = await mkdtemp(join(store.work, 'job-'))
      const options = {
        payload, signal, outputDir, resolveFile: assetResolver(store, job.projectId, art),
        onProgress: value => {
          if (!Number.isFinite(value) || signal.aborted) return
          run("UPDATE jobs SET progress=? WHERE id=? AND status='running'",
            Math.max(0, Math.min(99, Math.round(value))), job.id)
        },
      }
      let result
      if (job.type === 'export') {
        const project = JSON.parse(job.snapshot)
        const episode = project.episodes.find(ep => ep.id === payload.episodeId)
        check(episode, 400, '导出所需的剧集不存在，请先保存')
        const validate = () => checkMovie(project, payload,
          readProject(store, job.userId, job.projectId, editRoles).data)
        validate()
        result = await render({ ...options, project, episode })
        validate()
      } else {
        const voice = profile && job.type === 'speech'
          ? profile.voices.find(id => voiceKey(profile.provider, id) === payload.voice)
          : payload.voice
        result = await generate({
          ...options, payload: { ...payload, voice, model: job.model || payload.model },
          apiKey, profile, kind: job.type, upstreamId: job.upstreamId,
          agentImages: job.agentSession ? payload.agentImages : undefined,
          onUpstreamId: id => run('UPDATE jobs SET upstreamId=? WHERE id=?', id, job.id),
        })
      }
      signal.throwIfAborted()
      if (job.agentSession) {
        check(typeof result.text === 'string' && !result.text.includes(apiKey), 400, '对话结果无效')
        atomic(() => finishAgent(store, job, result.text, art))
        return
      }
      let file
      if (result.path) {
        check(dirname(result.path) === outputDir && /^\.(mp4|mp3|png|srt|zip|wav|jpg)$/.test(extname(result.path)),
          500, '不支持导出该文件')
        const output = job.type === 'image' && payload.mask ? await compositeEdit(result.path, options) : result.path
        signal.throwIfAborted()
        file = randomUUID() + extname(output)
        await rename(output, join(store.files, file))
      } else {
        check(typeof result.text === 'string', 500, '未返回结果')
      }
      atomic(() => {
        if (file) run('INSERT INTO files VALUES(?,?)', file, job.projectId)
        const data = file ? { url: '/api/files/' + file } : { text: result.text }
        if (file && ['speech', 'local-speech'].includes(job.type)) {
          const prompt = typeof payload.prompt === 'string' ? payload.prompt : ''
          data.audioMeta = {
            source: 'generated', dialogue: prompt, prompt,
            speaker: typeof payload.speaker === 'string' ? payload.speaker : '',
            voice: typeof payload.voice === 'string' ? payload.voice : '',
            speed: Number(payload.speed) || 1, model: job.model, provider: job.provider, at: Date.now(),
          }
        }
        run("UPDATE jobs SET status='success',progress=100,result=? WHERE id=?", JSON.stringify(data), job.id)
      })
    } catch (error) {
      const message = error instanceof ModelError || (/[\u4e00-\u9fff]/.test(error.message) && !error.code)
        ? error.message.slice(0, 300) : '处理失败，请检查网络、素材及模型设置'
      fail(job, signal.aborted ? '任务被中断' : message)
    } finally {
      if (outputDir) await rm(outputDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  function tick() {
    while (!stopped && active.size < 2) {
      const job = get("SELECT * FROM jobs WHERE status='queued' ORDER BY createdAt,rowid LIMIT 1")
      if (!job) return
      run("UPDATE jobs SET status='running' WHERE id=?", job.id)
      const controller = new AbortController()
      active.set(job.id, controller)
      const task = execute(job, controller.signal).finally(() => {
        active.delete(job.id)
        waiting.delete(task)
        tick()
      })
      waiting.add(task)
    }
  }

  // Never resubmit an external call after a crash: its upstream charge is unknown.
  for (const job of all("SELECT * FROM jobs WHERE status='running'")) fail(job, '服务中断，请检查结果后手动重试')
  tick()
  production(api, store, { requeue, tick })
  agentRoutes(api, store, { reserve, tick, art })

  api.get('/projects/:id/episodes/:episodeId/preflight', async (req, res) => {
    const project = readProject(store, req.user.id, req.params.id)
    const episode = project.data.episodes?.find(ep => ep.id === req.params.episodeId)
    check(episode, 404, '剧集不存在')
    const format = req.query.format ?? 'mp4'
    check(['mp4', 'srt', 'zip', 'stems'].includes(format), 400, '不支持的导出格式')
    const fps = Number(req.query.fps ?? 25)
    check([24, 25, 30].includes(fps), 400, '不支持的导出帧率')
    const controller = new AbortController()
    const abort = () => controller.abort()
    res.once('close', abort)
    try {
      const issues = await preflight({
        project: project.data, episode, format, fps,
        resolveFile: assetResolver(store, project.id, art), signal: controller.signal,
      })
      res.json({ revision: project.revision, issues })
    } catch (error) {
      if (!controller.signal.aborted) throw error
    } finally {
      res.off('close', abort)
    }
  })

  api.get('/jobs', (req, res) => {
    let rows
    if (req.query.projectId) {
      const project = readProject(store, req.user.id, req.query.projectId)
      rows = all('SELECT ' + publicFields + ' FROM jobs WHERE projectId=? AND agentSession IS NULL ORDER BY createdAt DESC LIMIT 250', project.id)
    } else {
      rows = all('SELECT ' + publicFields + ` FROM jobs WHERE userId=? AND agentSession IS NULL AND projectId IN
        (SELECT projectId FROM members WHERE userId=?) ORDER BY createdAt DESC LIMIT 250`, req.user.id, req.user.id)
    }
    res.json(rows.map(row => view(row, req.user.id)))
  })
  api.get('/jobs/:id', (req, res) => {
    const job = ownJob(req)
    readProject(store, req.user.id, job.projectId)
    res.json(current(job.id))
  })
  api.post('/jobs', async (req, res) => {
    const { id, projectId, type, source, input, label, shotId, batchId = null, canvasNodeId = null } = req.body || {}
    check(validId(id), 400, '无效任务编号')
    check(batchId === null || validId(batchId), 400, '无效批次编号')
    check(canvasNodeId === null ? req.body.canvasSignature == null : validId(canvasNodeId) && shotId == null,
      400, '画布任务需指定有效节点，不能同时指定镜头')
    const userId = req.user.id
    const speech = type === 'local-speech' && generate === providerGenerate ? await systemVoices() : null
    const project = readProject(store, userId, projectId, editRoles)
    check(typeof type === 'string' && Object.hasOwn(prices, type), 400, '无效任务类型')
    check(prices[type] ? ['personal', 'platform'].includes(source) : source === 'local', 400, '请选择有效的计费方式')
    check(input && typeof input === 'object' && !Array.isArray(input), 400, '缺少任务内容')
    const builtin = builtinProvider(type)
    const { profileId = builtin, profileVersion = null } = req.body
    check(validId(profileId) && (profileId === builtin ? profileVersion === null :
      source === 'personal' && Number.isSafeInteger(profileVersion)), 400, '服务配置与计费方式不匹配')
    const payload = JSON.stringify(input)
    check(Buffer.byteLength(payload) <= 262144, 413, '任务内容过长，请分段提交')
    const existing = get('SELECT * FROM jobs WHERE id=?', id)
    if (existing) {
      check(!existing.agentSession, 409, '任务编号重复')
      check(existing.userId === userId && existing.projectId === projectId && existing.source === source &&
        existing.canvasNodeId === canvasNodeId &&
        (req.body.canvasSignature == null || existing.canvasSignature === req.body.canvasSignature) &&
        existing.profileId === profileId && existing.profileVersion === profileVersion &&
        existing.type === type && existing.input === payload && existing.batchId === batchId, 409, '任务编号重复')
      return res.json(current(id))
    }
    if (speech) {
      check(speech.available, 400, speech.reason)
      check(!input.voice || speech.voices.some(v => v.id === input.voice), 400, '服务端没有所选系统音色')
    }
    if (type === 'export' && input.revision !== undefined) {
      check(input.revision === project.revision, 409, '项目已更新，请重新检查后再导出')
    }
    if (type === 'export') checkMovie(project.data, input)
    const signature = canvasSignature(project, req.body)
    const { episodeId, model: requested } = jobMetadata(input, shotId, project.data)
    const model = requested ?? (profileId === builtin ? models[type] : null) ?? null
    const job = { id, userId, projectId, source, type, model, profileId, profileVersion,
      cost: source === 'platform' ? prices[type] : 0 }
    let provider = builtin, profile
    if (profileId !== builtin) {
      profile = credentials(store, job).profile
      provider = profile.provider
      if (type === 'speech') check(profile.voices.some(id => voiceKey(provider, id) === input.voice),
        400, '所选服务不支持该音色')
      if (type === 'image' && profile.edits === false && provider === 'compatible')
        check(!input.reference && !input.references?.length, 400, '所选服务不支持参考图')
    } else if (source !== 'local' && generate === providerGenerate) {
      check((input.model == null || requested) && modelOptions[type].includes(model), 400, '不支持该模型')
      if (type === 'speech') check(!input.voice || cloudVoices.includes(input.voice), 400, '不支持的配音音色')
    }
    if (input.lastFrame != null) check(type === 'video' && input.reference && input.lastFrame &&
      supportsLastFrame(provider, model), 400, '首尾帧模式需要两张图片和 Seedance 2.0 模型')
    if (input.mask !== undefined) {
      check(type === 'image' && supportsMask(profileId, model, profile), 400, '所选模型不支持蒙版重绘')
      check(typeof input.mask === 'string' && /^\/api\/files\/[a-f\d-]+\.png$/.test(input.mask) &&
        typeof input.reference === 'string' && /\.(png|jpg|jpeg|webp)$/i.test(input.reference) &&
        input.mask !== input.reference && input.references == null &&
        typeof input.prompt === 'string' && input.prompt.trim() && input.prompt.length <= 4000,
        400, '重绘需要原图、一张 PNG 蒙版和 1 至 4000 字的描述')
      const target = project.data.episodes.find(ep => ep.id === episodeId)?.shots.find(s => s.id === shotId)
      check(target && !target.locked && target.image === input.reference, 409, '重绘原图已变化或镜头已锁定')
      const resolve = assetResolver(store, projectId, art)
      resolve(input.reference)
      check(statSync(resolve(input.mask)).size < 4 * 1024 * 1024, 400, 'PNG 蒙版需小于 4 MB')
    }
    atomic(() => {
      run(`INSERT INTO jobs (id,userId,projectId,type,source,input,snapshot,shotId,label,cost,status,createdAt,
        episodeId,model,batchId,provider,profileId,profileVersion,canvasNodeId,canvasSignature)
        VALUES(?,?,?,?,?,?,?,?,?,?,'queued',?,?,?,?,?,?,?,?,?)`, id, userId, projectId, type, source, payload,
        type === 'export' ? JSON.stringify(project.data) : null,
        typeof shotId === 'string' ? shotId.slice(0, 100) : null,
        typeof label === 'string' ? label.slice(0, 200) : type, job.cost, Date.now(), canvasNodeId ? null : episodeId,
        model, batchId, provider, profileId, profileVersion, canvasNodeId, signature)
      if (req.body.agentActionId != null)
        claimGeneration(store, userId, projectId, req.body.agentActionId, canvasNodeId, signature)
      reserve([job], project)
    })
    res.json(current(id))
    tick()
  })
  api.post('/jobs/:id/cancel', (req, res) => {
    const job = ownJob(req)
    check(job.status === 'queued', 409, '只能取消尚未执行的任务')
    fail(job, null, true)
    res.json(current(job.id))
  })
  api.post('/jobs/:id/retry', (req, res) => {
    const job = ownJob(req)
    const project = readProject(store, req.user.id, job.projectId, editRoles)
    check(['failed','canceled'].includes(job.status), 409, '仅可重试已失败或取消的任务')
    atomic(() => requeue([job], project))
    res.json(current(job.id))
    tick()
  })
  return async () => {
    stopped = true
    for (const controller of active.values()) controller.abort()
    await Promise.allSettled(waiting)
  }
}
