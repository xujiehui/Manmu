import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { pad } from './data'
import { applySync, previewSync, sourceFields } from './scriptSync.js'
import './script-sync.css'

export default function ScriptSync({ t, draft, close, Popup }) {
  const { episode, rows, mode } = draft
  const [choices, choose] = useState({})
  const [changesOnly, filter] = useState(false)
  const [warning, warn] = useState('')
  const plan = useMemo(() => previewSync(episode, rows, mode, t.remoteLock), [draft, t.locks])
  const creating = !episode.shots.length
  const active = plan.entries.map((e, i) => choices[i] || e.action)
  const count = active.filter(a => a !== 'keep').length
  const removed = active.filter(a => a === 'delete').length
  const stale = JSON.stringify(episode) !== JSON.stringify(t.episode)
  const tooMany = rows.length > 300
  const shown = plan.entries.map((entry, index) => ({ ...entry, index }))
    .filter(e => !changesOnly || e.status !== '未变化')
  const positions = new Map(episode.shots.map((s, i) => [s.id, i + 1]))
  const save = () => {
    if (removed && !confirm('将删除 ' + removed + ' 个镜头及其镜头内历史记录，确认同步？')) return
    try {
      const project = t.currentProject()
      const current = project.episodes.find(ep => ep.id === episode.id)
      if (JSON.stringify(current) !== JSON.stringify(episode)) throw Error('本集内容已变化，请重新预览')
      const updates = applySync(project, current, plan, choices)
      t.patchStep(updates)
      close()
      t.go('board')
      t.notify((creating ? '已新增 ' : '已同步 ') + count + ' 个镜头')
    } catch (err) { warn(err.message) }
  }
  return <Popup wide close={close}
    title={(creating ? '分镜预览' : '同步分镜') + ' · ' + (mode === 'ai' ? 'AI 拆镜' : '剧本')}
    buttons={<button className="lib-primary" onClick={save}
      disabled={stale || t.readOnly || !count || tooMany || active.includes('map')}>
      <Check />{creating ? '创建分镜' : '确认同步'}
    </button>}>
    <div className="lib-line sync-summary">
      <strong>{count ? '待应用 ' + count + ' 项' : '无待应用的变更'}</strong>
      {!!removed && <small className="danger">删除 {removed} 镜</small>}
      {!creating && <button onClick={() => filter(!changesOnly)} aria-pressed={changesOnly}>
        {changesOnly ? '查看全部' : '仅看变化'}
      </button>}
    </div>
    {tooMany && <p className="warn">超过 300 镜，请先拆分剧集。</p>}
    {stale && <p className="warn">本集内容已变化，请重新预览。</p>}
    {warning && <p className="warn" role="alert">{warning}</p>}
    {!shown.length && <p>剧本和分镜已同步。</p>}
    {!tooMany && shown.map(({ shot, row, changed, status, locked, index }) => {
      const action = active[index]
      const mapping = action === 'map' || action.startsWith('map:')
      const set = e => { choose({ ...choices, [index]: e.target.value }); warn('') }
      return <div className="sync-item" key={index}>
        <div className="sync-content">
          <div className="lib-line">
            <strong>{shot ? '镜头 ' + pad(positions.get(shot.id)) : '来源 ' + pad(index + 1)}</strong>
            <small>{(row || shot).scene} · {(row || shot).framing} · {(row || shot).duration} 秒</small>
            <b className={status === '手改冲突' || status === '原文移除' ? 'warn' : ''}>{status}</b>
          </div>
          {!changed.length && <p>{(row || shot).description}</p>}
          {!changed.length && (row || shot).dialogue && !(row || shot).description.includes((row || shot).dialogue) &&
            <p>{(row || shot).speaker}：{(row || shot).dialogue}</p>}
          {changed.map(k => <p key={k}><small>{sourceFields[k]} </small>
            <del>{shot[k] || '无'}</del> → <span>{row[k] || '无'}</span>
          </p>)}
        </div>
        {!locked && status !== '未变化' && <div className="sync-choice">
          <select value={mapping ? 'map' : action} onChange={set} aria-label={'同步操作 ' + (index + 1)}>
            <option value="keep">{shot ? '保留镜头' : '跳过'}</option>
            {!shot && <option value="add">新增镜头</option>}
            {!shot && !!plan.available.length && <option value="map">关联已有镜头</option>}
            {status === '首次关联' && <option value="link">仅建立关联</option>}
            {!!changed.length && <option value="update">应用变化</option>}
            {!row && <option value="delete">删除镜头</option>}
          </select>
          {mapping && <select value={action} onChange={set} aria-label={'关联镜头 ' + (index + 1)}>
            <option value="map" disabled>请选择镜头</option>
            {plan.available.map(s => <option key={s.id} value={'map:' + s.id}>
              {pad(positions.get(s.id))} · {s.description || s.dialogue || '未命名'}
            </option>)}
          </select>}
        </div>}
      </div>
    })}
  </Popup>
}
