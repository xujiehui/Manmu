import { useEffect, useState } from 'react'
import { Clock3, History, RotateCcw, Save, Trash2 } from 'lucide-react'
import { api, pad } from './data'
import { Icon, Select } from './common'
import './snapshots.css'

const titles = { auto: '自动快照', backup: '恢复前备份', named: '命名快照' }
const title = row => row.name || titles[row.kind]
const different = (left, right) => JSON.stringify(left) !== JSON.stringify(right)
const byId = (rows, id) => rows?.find(row => row.id === id)

function compare(current, saved, scope, episodeId, shotId) {
  const changes = []
  const append = (name, live, target) => {
    const type = !target ? '移除' : !live ? '恢复' : '修改'
    if (different(live, target)) changes.push([type, name])
  }
  if (scope === 'project') {
    for (const [key, name] of Object.entries({ name: '项目名称', ratio: '画幅', style: '画风',
      assets: '项目资产', canvas: '画布' })) append(name, current[key], saved[key])
    for (const ep of current.episodes) if (!byId(saved.episodes, ep.id)) append(ep.name, ep)
    if (different(current.episodes.map(e => e.id), saved.episodes.map(e => e.id)))
      changes.push(['修改', '剧集列表或顺序'])
  }
  for (const ep of saved.episodes) {
    if (scope !== 'project' && ep.id !== episodeId) continue
    const live = byId(current.episodes, ep.id)
    if (!live && scope !== 'shot') {
      append(ep.name, null, ep)
      continue
    }
    if (scope !== 'shot') {
      const metadata = ({ shots, ...rest }) => rest
      append(ep.name + ' · 剧本与设置', metadata(live), metadata(ep))
      for (const [i, s] of live.shots.entries()) {
        if (!byId(ep.shots, s.id)) append(ep.name + ' · 镜头 ' + pad(i + 1), s)
      }
      if (different(live.shots.map(s => s.id), ep.shots.map(s => s.id)))
        changes.push(['修改', ep.name + ' · 镜头列表或顺序'])
    }
    for (const [i, s] of ep.shots.entries()) {
      if (scope === 'shot' && s.id !== shotId) continue
      const previous = byId(live?.shots, s.id)
      const content = ({ locked, assignee, ...rest }) => rest
      append(ep.name + ' · 镜头 ' + pad(i + 1) + ' ' + (s.description || '').slice(0, 60),
        previous && content(previous), content(s))
    }
  }
  return changes
}

export default function Snapshots({ t }) {
  const root = '/projects/' + t.record.id + '/snapshots'
  const owner = t.record.role === 'owner'
  const [rows, setRows] = useState([])
  const [selected, setSelected] = useState(null)
  const [name, setName] = useState('')
  const [busy, wait] = useState(true)
  const [error, fail] = useState('')
  const [scope, setScope] = useState('project')
  const [episodeId, chooseEpisode] = useState('')
  const [shotId, chooseShot] = useState('')

  async function action(callback) {
    wait(true)
    fail('')
    try { await callback() } catch (e) { fail(e.message) } finally { wait(false) }
  }
  async function view(id) {
    const row = id ? await api(root + '/' + id) : null
    const ep = byId(row?.data.episodes, t.episode.id) || row?.data.episodes[0]
    setSelected(row)
    setScope('project')
    chooseEpisode(ep?.id || '')
    chooseShot((byId(ep?.shots, t.shot?.id) || ep?.shots[0])?.id || '')
  }
  async function load() {
    await t.flush()
    const rows = await api(root)
    setRows(rows)
    await view(rows[0]?.id)
  }
  useEffect(() => { action(load) }, [root])
  function create(e) {
    e.preventDefault()
    action(async () => {
      await t.flush()
      await api(root, 'POST', { name, revision: t.currentRevision() })
      setName('')
      await load()
      t.notify('快照已保存')
    })
  }
  function remove() {
    if (!confirm('永久删除命名快照「' + title(selected) + '」？')) return
    action(async () => {
      await api(root + '/' + selected.id, 'DELETE')
      await load()
    })
  }
  const episode = byId(selected?.data.episodes, episodeId)
  const blocked = scope === 'episode' ? !episode : scope === 'shot' &&
    (!byId(t.project.episodes, episodeId) || !byId(episode?.shots, shotId))
  const changes = selected ? compare(t.project, selected.data, scope, episodeId, shotId) : []
  const label = { project: '整个项目', episode: '指定剧集', shot: '单个镜头' }[scope]
  function restore() {
    if (!confirm('从「' + title(selected) + '」恢复' + label + '？恢复前将自动备份当前版本。')) return
    action(async () => {
      await t.flush()
      const record = await api(root + '/' + selected.id + '/restore', 'POST', {
        revision: t.record.revision, scope, episodeId, shotId,
      })
      t.restoreSnapshot(record)
    })
  }
  return (
    <div className="snap-panel" aria-busy={busy}>
      <form className="snap-line" onSubmit={create}>
        <input maxLength={60} value={name} placeholder="快照名称" aria-label="快照名称"
          onChange={e => setName(e.target.value)} disabled={busy} />
        <button className="primary" disabled={busy || !name.trim()}><Save size={15} />保存快照</button>
      </form>
      {error && <div className="snap-line"><small className="danger">{error}</small>
        <button className="textBtn" disabled={busy} onClick={() => action(load)}>刷新</button></div>}
      {!rows.length && <small>{busy ? '正在读取快照' : '暂无项目快照'}</small>}
      {rows.length > 0 && <div className="snap-body">
        <div className="snap-list">
          {rows.map(row => <button key={row.id} aria-pressed={selected?.id === row.id} disabled={busy}
            onClick={() => action(() => view(row.id))}>
            <strong>{row.kind === 'auto' ? <Clock3 /> : <History />}{title(row)}</strong>
            <small>v{row.revision} · {new Date(row.createdAt).toLocaleString()}</small>
          </button>)}
        </div>
        {selected && <div className="snap-detail">
          <div className="snap-line">
            <strong>当前 v{t.record.revision} → 快照 v{selected.revision}</strong>
            {owner && selected.kind === 'named' && <Icon name="删除快照" icon={Trash2} disabled={busy} onClick={remove} />}
          </div>
          <Select aria-label="恢复范围" disabled={busy} value={scope} onChange={setScope}
            options={[['project', '整个项目'], ['episode', '指定剧集'], ['shot', '单个镜头']]} />
          {scope !== 'project' && <Select aria-label="快照剧集" disabled={busy} value={episodeId} onChange={id => {
            chooseEpisode(id)
            chooseShot(byId(selected.data.episodes, id)?.shots[0]?.id || '')
          }} options={selected.data.episodes.map((ep, i) => [ep.id, ep.name || '剧集 ' + (i + 1)])} />}
          {scope === 'shot' && <Select aria-label="快照镜头" disabled={busy} value={shotId} onChange={chooseShot}
            options={episode?.shots.map((s, i) => [s.id, '镜头 ' + pad(i + 1) + ' · ' + (s.description || s.dialogue || '')]) || []} />}
          <div className="snap-changes">
            {!changes.length && <small>未发现内容差异</small>}
            {changes.map(([type, name], i) => <div key={i}>
              <small className={type === '移除' ? 'danger' : ''}>{type}</small>{name}
            </div>)}
          </div>
          {blocked && <small className="warn">没有可恢复的镜头或原剧集已删除</small>}
          {owner ? <button className="btn" disabled={busy || !!blocked || !changes.length} onClick={restore}>
            <RotateCcw size={15} />恢复{label}
          </button> : <small>仅项目所有者可恢复快照</small>}
        </div>}
      </div>}
    </div>
  )
}
