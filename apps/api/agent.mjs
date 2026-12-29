import { randomUUID } from 'node:crypto'
import { costs, modelOptions, supportsVision } from '@manmu/core'
import { agentPrompt, planAgent } from '@manmu/core/agent'
import { canvasInput, currentResult } from '@manmu/core/canvas'
import { resolveProfile } from './models.mjs'
import { checkCanvas, editRoles, readProject } from './projects.mjs'
import { validId } from './production.mjs'
import { check } from './store.mjs'
import { captureSnapshot } from './snapshots.mjs'

function ownedSession(store, userId, id) {
  const session = store.get('SELECT * FROM agentSessions WHERE id=? AND userId=?', id, userId)
  check(session, 404, '未找到个人会话')
  const project = readProject(store, userId, session.projectId, editRoles)
  return { session, project }
}

function history(store, sessionId) {
  const rows = store.all(`SELECT t.id,t.request,t.revision,t.state,t.answer,
      j.status,j.createdAt,j.error,j.source,j.model,j.cost
    FROM agentTurns t JOIN jobs j ON j.id=t.id WHERE t.sessionId=? ORDER BY t.rowid`, sessionId)
  return rows.map(({ request, state, status, answer, ...row }) => {
    const { message, nodeIds, imageIds, episodeId, adviceOnly } = JSON.parse(request)
    const { signatures, ...details } = JSON.parse(answer || '{}')
    return { ...row, status: state || status, message, references: nodeIds, images: imageIds, episodeId, adviceOnly,
      reply: '', nodeIds: [], changes: [], generate: [], ...details }
  })
}

function staleDrafts(store, sessionId, revision) {
  store.run(`UPDATE agentTurns SET state='stale',draft=NULL WHERE sessionId=? AND revision!=?
    AND state IN ('pending','ready')`, sessionId, revision)
}

// The queue never writes a model-generated project. It stores a private, validated proposal.
export function finishAgent(store, job, text, art) {
  const { project } = ownedSession(store, job.userId, job.agentSession)
  const turn = store.get('SELECT revision,request FROM agentTurns WHERE id=?', job.id)
  let state = 'stale', answer = null, draft = null
  if (turn.revision === project.revision) {
    let plan
    try {
      plan = planAgent({ project: project.data, text })
      if (JSON.parse(turn.request).adviceOnly && (plan.changes.length || plan.generate.length))
        throw Error('只读任务不允许修改画布或发起生成')
      checkCanvas(store, project.id, art, plan.canvas)
    } catch {
      throw Error('模型未返回可执行的画布操作，请调整指令后重试')
    }
    const { canvas, ...result } = plan
    const signatures = Object.fromEntries(result.generate.map(id => [id, canvasInput(canvas, id).signature]))
    answer = JSON.stringify({ ...result, signatures })
    state = result.changes.length ? result.dangerous ? 'pending' : 'ready' : 'applied'
    if (result.changes.length) draft = JSON.stringify(canvas)
  }
  store.run('UPDATE agentTurns SET state=?,answer=?,draft=? WHERE id=?', state, answer, draft, job.id)
  store.run("UPDATE jobs SET status='success',progress=100,input='{}' WHERE id=?", job.id)
}

// Consume a generation suggestion inside the job's reservation transaction, never on preview.
export function claimGeneration(store, userId, projectId, actionId, nodeId, signature) {
  check(validId(actionId) && validId(nodeId), 400, '无效的生成建议')
  const row = store.get(`SELECT answer FROM agentTurns t JOIN agentSessions s ON s.id=t.sessionId
    WHERE t.id=? AND s.userId=? AND s.projectId=? AND t.state='applied'`, actionId, userId, projectId)
  const answer = row && JSON.parse(row.answer)
  check(answer?.generate.includes(nodeId) && answer.signatures[nodeId] === signature,
    409, '生成建议已使用或输入已变化，请在节点中重新生成')
  answer.generate = answer.generate.filter(id => id !== nodeId)
  store.run('UPDATE agentTurns SET answer=? WHERE id=?', JSON.stringify(answer), actionId)
}

export function agentRoutes(api, store, { reserve, tick, art }) {
  const { get, all, run, atomic } = store
  const path = '/projects/:id/agent/sessions'
  api.get(path, (req, res) => {
    const { id } = readProject(store, req.user.id, req.params.id, editRoles)
    res.json(all('SELECT id,title,updatedAt FROM agentSessions WHERE userId=? AND projectId=? ORDER BY updatedAt DESC',
      req.user.id, id))
  })
  api.post(path, (req, res) => {
    const project = readProject(store, req.user.id, req.params.id, editRoles)
    const row = { id: randomUUID(), title: '新对话', updatedAt: Date.now() }
    run('INSERT INTO agentSessions VALUES (?,?,?,?,?)', row.id, req.user.id, project.id, row.title, row.updatedAt)
    res.json(row)
  })
  api.get('/agent/sessions/:id', (req, res) => {
    const { session, project } = ownedSession(store, req.user.id, req.params.id)
    const turns = history(store, session.id)
    for (const turn of turns) {
      if (['pending','ready'].includes(turn.status) && turn.revision !== project.revision)
        turn.status = 'stale'
    }
    res.json({ id: session.id, title: session.title, turns })
  })
  api.delete('/agent/sessions/:id', (req, res) => {
    const { session } = ownedSession(store, req.user.id, req.params.id)
    check(!get("SELECT id FROM jobs WHERE agentSession=? AND status IN ('queued','running')", session.id),
      409, '请等待本轮对话结束')
    atomic(() => {
      run("UPDATE jobs SET input='{}',result=NULL,error=NULL WHERE agentSession=?", session.id)
      run('DELETE FROM agentSessions WHERE id=?', session.id)
    })
    res.json({ ok: true })
  })
  api.post('/agent/sessions/:id/messages', (req, res) => {
    const userId = req.user.id
    const { project, session } = ownedSession(store, userId, req.params.id)
    const { id, message, revision, nodeIds = [], imageIds = [], episodeId, adviceOnly, source, model,
      profileId = 'openai', profileVersion = null } = req.body || {}
    check(validId(id) && typeof message === 'string' && message.trim() && message.length <= 4000, 400, '请输入 1 至 4000 字的指令')
    check(['personal','platform'].includes(source) && validId(profileId), 400, '请选择对话服务')
    check(adviceOnly === undefined || typeof adviceOnly === 'boolean', 400, '无效的任务类型')
    const request = JSON.stringify({ message, nodeIds, imageIds, episodeId, adviceOnly, source, model, profileId, profileVersion })
    const existing = get('SELECT * FROM agentTurns WHERE id=?', id)
    if (existing) {
      check(existing.sessionId === session.id && existing.request === request && existing.revision === revision,
        409, '对话编号重复')
      return res.json({ id })
    }
    check(!get('SELECT id FROM jobs WHERE id=?', id), 409, '任务编号重复')
    check(revision === project.revision, 409, '画布已更新，请刷新后重试')
    check(episodeId === undefined || project.data.episodes.some(ep => ep.id === episodeId), 400, '引用的分集不存在')
    staleDrafts(store, session.id, revision)
    const turns = history(store, session.id)
    check(!turns.some(t => ['queued','running','ready','pending'].includes(t.status)), 409, '请先完成上一轮对话')
    check(turns.length < 200, 400, '当前对话已满，请新建对话')
    const nodes = project.data.canvas?.nodes || {}
    for (const [ids, max] of [[nodeIds, 20], [imageIds, 5]]) {
      check(Array.isArray(ids) && ids.length <= max && new Set(ids).size === ids.length &&
        ids.every(k => validId(k) && Object.hasOwn(nodes, k)), 400, '引用节点无效或过多')
    }
    check(new Set([...nodeIds, ...imageIds]).size <= 20, 400, '最多引用 20 个节点')
    const job = { id, userId, projectId: project.id, type: 'text', model, profileId, profileVersion,
      source, cost: source === 'platform' ? costs.text : 0 }
    let profile
    if (profileId === 'openai') {
      check(modelOptions.text.includes(model) && profileVersion === null, 400, '请选择内置文本模型')
    } else {
      profile = resolveProfile(store, userId, job).profile
    }
    if (imageIds.length) check(supportsVision(profileId, model, profile), 400, '此模型未启用图片理解')
    const agentImages = imageIds.map(k => {
      const url = currentResult(nodes[k])?.url
      check(nodes[k].kind === 'image' && url, 400, '请附加已有图片的节点')
      return url
    })
    const platform = episodeId && {
      openai: !!store.env.OPENAI_API_KEY, gemini: !!store.env.GEMINI_API_KEY,
      committed: job.cost + get(`SELECT coalesce(sum(cost),0) total FROM jobs WHERE projectId=?
        AND status IN ('queued','running','success')`, project.id).total,
    }
    const prompt = agentPrompt({ project: project.data, message, nodeIds, imageIds, episodeId, platform, adviceOnly,
      history: turns.filter(t => t.status === 'applied').slice(-8) })
    const now = Date.now()
    atomic(() => {
      run(`INSERT INTO jobs (id,userId,projectId,type,source,input,label,cost,status,createdAt,model,provider,profileId,profileVersion,agentSession)
        VALUES(?,?,?,'text',?,?,'画布对话',?,'queued',?,?,?,?,?,?)`, id, userId, project.id, source,
        JSON.stringify({ model, prompt, agentImages }), job.cost, now, model, profile?.provider || 'openai',
        profileId, profileVersion, session.id)
      run('INSERT INTO agentTurns(id,sessionId,revision,request) VALUES(?,?,?,?)', id, session.id, revision, request)
      run('UPDATE agentSessions SET title=?,updatedAt=? WHERE id=?',
        turns.length ? session.title : message.trim().slice(0, 32), now, session.id)
      reserve([job], project)
    })
    res.json({ id })
    tick()
  })

  for (const cmd of ['confirm', 'cancel']) {
    api.post('/agent/actions/:id/' + cmd, (req, res) => {
      res.json(atomic(() => {
        const turn = get(`SELECT t.* FROM agentTurns t JOIN agentSessions s ON t.sessionId=s.id
          WHERE t.id=? AND s.userId=?`, req.params.id, req.user.id)
        check(turn, 404, '未找到操作')
        const { project } = ownedSession(store, req.user.id, turn.sessionId)
        if (!['ready','pending'].includes(turn.state)) {
          check(turn.state, 409, '此操作尚不可用')
          return { status: turn.state }
        }
        let status = 'canceled'
        if (cmd === 'confirm') {
          status = 'stale'
          if (turn.revision === project.revision) {
            const canvas = JSON.parse(turn.draft)
            checkCanvas(store, project.id, art, canvas)
            const data = JSON.stringify({ ...project.data, canvas })
            check(Buffer.byteLength(data) < 8 * 1024 * 1024 - 1024, 413, '项目数据过大')
            captureSnapshot(store, project)
            const result = run('UPDATE projects SET data=?,revision=revision+1,updatedAt=? WHERE id=? AND revision=?',
              data, Date.now(), project.id, turn.revision)
            check(result.changes, 409, '画布已更新')
            status = 'applied'
          }
        }
        run('UPDATE agentTurns SET state=?,draft=NULL WHERE id=?', status, turn.id)
        return { status, project: status === 'applied' ? readProject(store, req.user.id, project.id) : undefined }
      }))
    })
  }
}
