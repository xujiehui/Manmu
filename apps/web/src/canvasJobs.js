import { useEffect, useState } from 'react'
import { canvasInput, canvasJobTypes } from '@manmu/core/canvas'
import { api } from './data'

const active = job => ['queued', 'running'].includes(job?.status)

function resultOf(job) {
  return {
    id: job.id, at: job.createdAt, model: job.model, provider: job.provider,
    signature: job.canvasSignature, ...job.result,
  }
}

export function withResult(node, result) {
  return { ...node, current: result.id,
    results: [result, ...node.results.filter(r => r.id !== result.id)].slice(0, 100) }
}

// Persist only the submitting browser's intent. A teammate's completion is available
// in history but cannot take over the selection in another editor.
export function useCanvasJobs(t, node, key, edit) {
  const root = '/projects/' + t.record.id + '/canvas-jobs'
  const [recent, setRecent] = useState([])
  const [older, setOlder] = useState([])
  const [starting, setStarting] = useState(null)
  const readPending = () => {
    try { return JSON.parse(localStorage.getItem(key)) || {} } catch { return {} }
  }
  const [pending, setPending] = useState(readPending)
  useEffect(() => {
    let stale = false
    let timer
    async function poll() {
      let delay = 6500
      try {
        const rows = await api(root)
        if (stale) return
        for (const id of Object.keys(pending)) {
          if (!rows.some(row => row.id === id)) {
            const job = await api('/jobs/' + id).catch(() => null)
            if (job?.projectId === t.record.id) rows.push(job)
          }
        }
        if (!stale) setRecent(rows)
        if (rows.some(active)) delay = 1500
      } catch {
        // Keep the last known status while offline. Polls never resubmit a job.
      } finally {
        if (!stale) timer = setTimeout(poll, delay)
      }
    }
    poll()
    return () => { stale = true; clearTimeout(timer) }
  }, [root, pending])
  useEffect(() => {
    let canceled = false
    setOlder([])
    if (node && node.kind !== 'text') {
      api(root + '?nodeId=' + node.id).then(rows => {
        if (!canceled) setOlder(rows)
      }).catch(t.notify)
    }
    return () => { canceled = true }
  }, [root, node?.id])
  useEffect(() => {
    const remaining = readPending()
    let finished = false
    for (const job of recent) {
      if (!Object.hasOwn(remaining, job.id) || active(job)) continue
      const previous = remaining[job.id]
      delete remaining[job.id]
      finished = true
      if (job.status !== 'success' || job.userId !== t.user.id || t.readOnly) continue
      const graph = t.currentProject()?.canvas
      const target = graph?.nodes[job.canvasNodeId]
      if (target && (target.current ?? null) === previous &&
          canvasInput(graph, target.id).signature === job.canvasSignature) {
        edit(target.id, withResult(target, resultOf(job)))
      } else t.notify('输入或选用结果已变化，新结果已保留在任务中心')
    }
    if (finished) {
      localStorage.setItem(key, JSON.stringify(remaining))
      setPending(remaining)
    }
  }, [recent, pending])

  const jobs = {}
  const history = new Map()
  for (const job of [...recent, ...older]) {
    jobs[job.canvasNodeId] ??= job
    if (job.canvasNodeId === node?.id && job.status === 'success') history.set(job.id, resultOf(job))
  }
  for (const result of node?.results || []) history.set(result.id, result)
  if (starting) jobs[starting] = { status: 'queued' }
  async function run(route, target = node, agentActionId) {
    if (t.readOnly || !target || starting || active(jobs[target.id])) return
    const { input, signature, error } = canvasInput(t.currentProject().canvas, target.id)
    if (error) return t.notify(error)
    try {
      setStarting(target.id)
      const job = await t.submit({
        type: canvasJobTypes[target.kind], input, route, canvasNodeId: target.id,
        canvasSignature: signature, label: '画布 · ' + target.title, agentActionId,
      })
      const next = { ...readPending(), [job.id]: target.current ?? null }
      localStorage.setItem(key, JSON.stringify(next))
      setPending(next)
      setRecent(rows => [job, ...rows])
    } catch (err) { t.notify(err) } finally { setStarting(null) }
  }
  return { jobs, history: [...history.values()].sort((a, b) => b.at - a.at), run }
}
