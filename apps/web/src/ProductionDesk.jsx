import { useState } from 'react'
import { ArrowRight, Clapperboard, Play, ListFilter, ChevronDown, Video, CheckCircle2 } from 'lucide-react'
import { pad, clock, seconds } from './data'
import { Modal, Select, Thumb } from './common'
import { productionCost, productionPlan } from './production'
import './production-desk.css'

function price(i) {
  if (i.locked) return '已锁定'
  if (i.active) return '生成中'
  if (i.problem) return '音色不可用'
  if (i.source === 'local') return '本地'
  if (i.source === 'personal') return '个人密钥'
  return i.points ? i.points + ' 点' : ''
}

export default function ProductionDesk({ t, report }) {
  const [panel, setPanel] = useState('')
  const [scene, setScene] = useState('')
  const [filter, setFilter] = useState('')
  const ep = t.episode
  const plan = productionPlan(t.project, ep, t.capabilities?.defaults, t.jobs, t)
  const { issues, points, personal, local, percent, stages } = plan
  const jump = item => t.go(item.page, item.shot?.id, ep.id, item.type === 'video' ? 'video' : undefined)
  const next = issues.find(i => !i.active && !i.locked && i.page !== 'review') ||
    issues.find(i => i.page === 'review') || issues[0]
  const actions = issues.filter(i => i.page !== 'review' || ['待复核', '待修改'].includes(i.label))
  const budget = t.project.budget
  const available = budget && report ? Math.max(0, budget - report.totals.spent - report.totals.reserved) : Infinity
  const sceneNames = [...new Set(ep.shots.map(s => s.scene || '未分场'))]
  const rows = issues.filter(i => (!scene || i.scene === scene) &&
    (panel === 'video' ? i.type === 'video' : !filter || i.label === filter))
  const cost = productionCost(rows)
  const episodeOptions = t.project.episodes.map(e => [e.id, e.name])
  const labels = [...new Set(issues.map(i => i.label))]
  function show(mode) { setScene(''); setFilter(''); setPanel(mode) }
  const frames = ep.shots.filter(s => s.image || s.video)
  const frame = frames[0]
  const team = report?.episodes.find(r => r.episodeId === ep.id)
  return <section className="pd-desk">
    <div className="pd-main">
      <button className="pd-cover" title="整集预演" disabled={!ep.shots.length} onClick={() => t.open('rehearsal')}>
        {frame ? <Thumb shot={frame} /> : <Clapperboard size={36} />}
        {!!ep.shots.length && <><Play size={26} fill="currentColor" /><small>{clock(seconds(ep.shots))}</small></>}
      </button>
      <div className="pd-summary">
        <div className="pd-name">
          <Select aria-label="当前制作剧集" options={episodeOptions} value={ep.id}
            onChange={id => t.go('overview', null, id)} />
          <b>{percent}%</b>
        </div>
        <div className="pd-meter"><div style={{width:percent + '%'}} /></div>
        <div className="pd-stages">
          {Object.entries(stages).map(([label, flags]) => {
            const done = flags.filter(Boolean).length
            return <span key={label} className={done && done === flags.length ? 'pd-done' : ''}>
              {label}<strong>{flags.length ? done + '/' + flags.length : '无需'}</strong>
            </span>
          })}
        </div>
        <div className="pd-actions">
          <button className="primary" onClick={() => next ? jump(next) : t.go('cut')}>
            继续制作 <ArrowRight size={15} />
          </button>
          <button className="btn" disabled={!ep.shots.length} onClick={() => t.open('rehearsal')}>
            <Play size={14} />整集预演
          </button>
          <button className="btn" disabled={!ep.shots.length} onClick={() => show('video')}>
            <Video size={16} />视频计划
          </button>
        </div>
      </div>
    </div>
    <div className="pd-work">
      <button onClick={() => show('tasks')}><ListFilter size={15} />待处理 {issues.length} 项<ChevronDown size={14} /></button>
      {Object.entries(Object.groupBy(actions, a => a.label)).slice(0, 3).map(([label, list]) =>
        <button key={label} className="pd-link" onClick={() => jump(list[0])}>{label} {list.length}</button>)}
      {!!team?.failed && <button className="danger" onClick={() => t.openTasks({ episodeId: ep.id, status: 'failed' })}>
        失败任务 {team.failed}</button>}
      <button className={'pd-quote' + (available < points ? ' warn' : '')} onClick={() => show('tasks')}>
        {available < points ? '超出预算 · ' : ''}预计 {points} 点{personal > 0 && ' · 个人 ' + personal + ' 次'}
        {local > 0 && ' · 本地 ' + local + ' 次'}
      </button>
    </div>
    {panel && <Modal title={panel === 'video' ? '视频制作计划' : '制作清单与费用预估'} width={740} close={() => setPanel('')}>
      <div className="row wrap">
        <Select aria-label="筛选场景" options={[[ '', '全部场景' ], ...sceneNames]} value={scene} onChange={setScene} />
        {panel === 'tasks' && <Select aria-label="筛选待处理项" options={[[ '', '全部类型' ], ...labels]}
          value={filter} onChange={setFilter} />}
        <strong>合计 {cost.points} 点{cost.personal > 0 && ' · 个人 ' + cost.personal + ' 次'}
          {cost.local > 0 && ' · 本地 ' + cost.local + ' 次'}</strong>
      </div>
      <small>按默认模型各生成一次估算。已锁定和生成中不重复计入，个人密钥费用由供应商收取。</small>
      {panel === 'video' ? ep.shots.map((s, i) =>
        (!scene || (s.scene || '未分场') === scene) && <label className="pd-todo" key={s.id}>
          <input type="checkbox" checked={!!(s.video || s.needsVideo)}
            disabled={t.readOnly || !!s.video || s.locked || !!t.remoteLock(s.id)}
            onChange={e => t.change(s.id, { needsVideo: e.target.checked })} />
          <span>{pad(i + 1)} · {s.description || '未填写画面'}</span>
          <small>{s.video ? '视频已完成' : s.needsVideo ? '计划生成视频' : '静帧'}</small>
        </label>) : <>
        {rows.map((i, index) =>
          <button className="pd-todo" key={index} onClick={() => jump(i)}>
            <b>{i.shot ? pad(i.index + 1) : '本集'}</b>
            <span>{i.label} · {i.shot?.description || ep.name}</span>
            <small title={i.problem}>{i.failed && '上次失败 · '}{price(i)}</small><ArrowRight size={14} />
          </button>)}
        {!rows.length && <div className="row"><CheckCircle2 size={16} />无待处理项</div>}
      </>}
    </Modal>}
  </section>
}
