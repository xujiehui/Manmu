import { useEffect, useRef, useState } from 'react'
import { CircleCheck, LoaderCircle, Play, Square } from 'lucide-react'
import { Modal, Icon } from './common'
import { api } from './data'
import { defaultRoute, routeInfo } from './Routes'
import { withResult } from './canvasJobs'
import { quoteWorkflow, executeWorkflow } from './workflowRun.js'

export default function CanvasRun({ t, graph, selection, routes, jobs }) {
  const [plan, setPlan] = useState(null)
  const [running, wait] = useState(false)
  const [error, fail] = useState('')
  const [step, progress] = useState(0)
  const control = useRef()
  useEffect(() => () => control.current?.abort(), [])
  if (t.readOnly) return null
  const open = () => {
    try {
      const next = quoteWorkflow(graph, selection, (id, type) => {
        const route = routes[id] || defaultRoute(t, type)
        return { route, ...routeInfo(t, type, route) }
      }, jobs)
      setPlan(next)
      fail('')
      progress(0)
    } catch (err) { t.notify(err) }
  }
  function close() {
    if (control.current) control.current.abort()
    else setPlan(null)
  }
  async function start() {
    if (control.current) return
    const controller = new AbortController()
    const { signal } = controller
    control.current = controller
    wait(true)
    try {
      await t.flush()
      if (plan.points) {
        const [usage, me] = await Promise.all([api('/projects/' + t.record.id + '/production'), api('/me')])
        if (plan.points > me.credits || (usage.budget && usage.totals.reserved + usage.totals.spent + plan.points > usage.budget))
          throw Error('工作流超过当前余额或项目预算')
      }
      await executeWorkflow(plan, {
        signal, onStep: progress,
        read: () => t.currentRevision() != null && t.currentProject().canvas,
        async submit(request, route) {
          let job = await t.submit(request, route)
          while (['queued', 'running'].includes(job.status)) {
            await new Promise(resolve => setTimeout(resolve, 1200))
            signal.throwIfAborted()
            job = await api('/jobs/' + job.id)
          }
          if (job.status !== 'success') throw Error(job.error || '生成任务已取消')
          return { ...job.result, id: job.id, at: job.createdAt, model: job.model, provider: job.provider,
            signature: request.canvasSignature }
        },
        async publish(id, result) {
          const canvas = t.currentProject().canvas
          const next = withResult(canvas.nodes[id], result)
          t.editCanvas({ ...canvas, nodes: { ...canvas.nodes, [id]: next } })
          await t.flush()
          return next
        },
      })
    } catch (err) {
      fail(signal.aborted ? '工作流已停止，已提交的任务仍可在任务中心查看。' : err.message)
    } finally {
      control.current = null
      wait(false)
      api('/me').then(t.setUser).catch(() => {})
    }
  }
  const done = plan && step === plan.items.length
  return <>
    <Icon icon={Play} name="运行工作流" onClick={open} />
    {plan && <Modal title="运行工作流" close={close}>
      <div className="cw-shell">
        <strong>{step} / {plan.items.length} 项 · 预计 {plan.points} 点
          {plan.personal > 0 && ' · 个人密钥 ' + plan.personal + ' 次'}</strong>
        {plan.items.map((item, i) => <div className="cw-row" key={item.id}>
          {i < step ? <CircleCheck className="success" size={16} /> :
            i === step && running ? <LoaderCircle size={16} className="spin" /> : <small>{i + 1}</small>}
          <div className="flex">
            <strong>{item.title}</strong>
            <p>{item.provider} · {item.route.model}</p>
            {item.problem && <small className="warn">{item.problem}</small>}
          </div>
          <small>{item.points ? item.points + ' 点' : '个人密钥'}</small>
        </div>)}
        {error && <small className="warn" role="alert">{error}</small>}
        {!done && !error && <small>将按顺序向所列服务提交提示词、引用素材与上游结果。个人密钥由供应商计费，停止不撤回已提交的任务。</small>}
        {running ? <button className="btn" onClick={close}><Square size={15} />停止后续任务</button>
          : done || error ? <button className="btn" onClick={close}>{done ? '完成' : '关闭工作流'}</button>
          : <button className="primary" onClick={start} disabled={plan.items.some(item => item.problem)}>
            <Play size={15} />确认运行 {plan.items.length} 项
          </button>}
      </div>
    </Modal>}
  </>
}
