import { costs } from '@manmu/core'
import { check } from './store.mjs'
import { readProject, editRoles } from './projects.mjs'

export const publicFields = 'id,userId,projectId,type,source,label,episodeId,shotId,canvasNodeId,canvasSignature,provider,model,profileVersion,batchId,progress,cost,status,error,result,createdAt'
export function view(row, userId) {
  const result = row.result ? JSON.parse(row.result) : null
  if (result?.audioMeta && row.userId !== userId) delete result.audioMeta
  return { ...row, result }
}
export const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id)

const statuses = ['queued', 'running', 'success', 'failed', 'canceled']
const stats = [
  'count(*) total',
  ...statuses.map(s => `count(*) FILTER(WHERE status='${s}') ${s}`),
  "coalesce(sum(cost) FILTER(WHERE status='success'),0) spent",
  "coalesce(sum(cost) FILTER(WHERE status IN ('queued','running')),0) reserved",
  ...['platform', 'personal', 'local'].map(s => `count(*) FILTER(WHERE status='success' AND source='${s}') ${s}`),
].join(',')

function taskPage({ get, all }, projectId, userId, query) {
  const { status, type, episodeId, batchId, mine } = query
  const page = Number(query.page || 1)
  const limit = Number(query.limit || 20)
  check(Number.isInteger(page) && page >= 1 && page <= 10000000 &&
    Number.isInteger(limit) && limit >= 1 && limit <= 100, 400, '无效的分页参数')
  check(!type || typeof type === 'string' && Object.hasOwn(costs, type), 400, '无效任务类型')
  check(!status || status === 'active' || statuses.includes(status), 400, '无效的任务状态')
  check(!mine || ['1', '0', 'true', 'false'].includes(mine), 400, '无效成员筛选')
  const clauses = ['projectId=?', 'agentSession IS NULL']
  const values = [projectId]
  if (status === 'active') clauses.push("status IN ('queued','running')")
  const filters = { episodeId, batchId, type, status: status !== 'active' && status,
    userId: ['1', 'true'].includes(mine) && userId }
  for (const [column, value] of Object.entries(filters)) {
    if (!value) continue
    check(typeof value === 'string' && value.length <= 100, 400, '无效筛选值')
    clauses.push(column + '=?')
    values.push(value)
  }
  const where = clauses.join(' AND ')
  const counts = get(`SELECT count(*) total,count(*) FILTER(WHERE status='failed') failed
    FROM jobs WHERE ${where}`, ...values)
  // The batch retry quote is for the caller's failures across all pages, never teammates' tasks.
  const rows = all(`SELECT ${publicFields}, (SELECT username FROM users WHERE id=jobs.userId) username,
      coalesce(retries.n,0) batchFailed, coalesce(retries.points,0) batchCost
    FROM jobs LEFT JOIN (
      SELECT batchId batch, count(*) n,sum(cost) points FROM jobs
      WHERE projectId=? AND userId=? AND status='failed' AND batchId IS NOT NULL GROUP BY batchId
    ) retries ON jobs.batchId=retries.batch
    WHERE ${where} ORDER BY createdAt DESC,jobs.rowid DESC LIMIT ? OFFSET ?`,
    projectId, userId, ...values, limit, (page-1)*limit)
  return { ...counts, page, limit, items: rows.map(row => view(row, userId)) }
}

export function production(api, store, { requeue, tick }) {
  const { get, all, run, atomic } = store
  api.get('/projects/:id/production', (req, res) => {
    const { id, data } = readProject(store, req.user.id, req.params.id)
    res.json({
      budget: data.budget ?? 0,
      totals: get(`SELECT ${stats} FROM jobs WHERE projectId=?`, id),
      episodes: all(`SELECT episodeId,${stats} FROM jobs WHERE projectId=? GROUP BY episodeId`, id),
      members: all(`SELECT userId,username,${stats} FROM jobs JOIN users ON users.id=jobs.userId
        WHERE projectId=? GROUP BY userId ORDER BY spent DESC,username`, id),
      types: all(`SELECT type,${stats} FROM jobs WHERE projectId=? GROUP BY type`, id),
    })
  })
  api.get('/projects/:id/tasks', (req, res) => {
    const { id } = readProject(store, req.user.id, req.params.id)
    res.json(taskPage(store, id, req.user.id, req.query))
  })
  api.get('/projects/:id/canvas-jobs', (req, res) => {
    const { id } = readProject(store, req.user.id, req.params.id)
    const { nodeId } = req.query
    check(nodeId === undefined || validId(nodeId), 400, '画布节点编号无效')
    const filter = nodeId ? 'canvasNodeId=?' : 'canvasNodeId IS NOT NULL'
    const rows = all(`SELECT ${publicFields} FROM jobs WHERE projectId=? AND ${filter}
      ORDER BY status IN ('running','queued') DESC,createdAt DESC,rowid DESC LIMIT 50`,
      ...(nodeId ? [id, nodeId] : [id]))
    res.json(rows.map(row => view(row, req.user.id)))
  })
  api.post('/projects/:id/tasks/retry-failed', (req, res) => {
    const userId = req.user.id
    const project = readProject(store, userId, req.params.id, editRoles)
    const { batchId, requestId } = req.body || {}
    check(validId(batchId) && validId(requestId), 400, '请提供有效的批次和请求编号')
    const result = atomic(() => {
      const receipt = get('SELECT * FROM retryReceipts WHERE userId=? AND requestId=?', userId, requestId)
      if (receipt) {
        check(receipt.projectId === project.id && receipt.batchId === batchId, 409, '请求编号已用于其他批次')
        return JSON.parse(receipt.response)
      }
      const rows = all(`SELECT id,projectId,userId,type,source,cost,model,provider,profileId,profileVersion,canvasNodeId FROM jobs
        WHERE projectId=? AND userId=? AND batchId=? AND status='failed' ORDER BY rowid LIMIT 151`,
        project.id, userId, batchId)
      check(rows.length <= 150, 429, '单次最多重试 150 个任务')
      if (rows.length) requeue(rows, project)
      const response = {
        count: rows.length, cost: rows.reduce((sum, j) => sum + j.cost, 0), jobIds: rows.map(j => j.id),
      }
      run('INSERT INTO retryReceipts VALUES (?,?,?,?,?)',
        userId, requestId, project.id, batchId, JSON.stringify(response))
      return response
    })
    res.json(result)
    tick()
  })
}
