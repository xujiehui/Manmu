import { useState } from 'react'
import { ArrowLeftRight, LocateFixed, Unlink } from 'lucide-react'
import { currentResult, validateCanvas } from '@manmu/core/canvas'
import { attach, Icon, Modal, Select } from './common'
import { pad, uid } from './data'

const fields = { description: '描述', image: '画面', video: '视频' }
const kindFor = field => field === 'description' ? 'text' : field

function importShots(project, graph, episode, rows) {
  const nodes = { ...graph.nodes }, edges = { ...graph.edges }
  const shotLinks = { ...project.shotLinks }
  const x = Math.max(-370, ...Object.values(nodes).map(n => n.x)) + 370
  const ids = []
  rows.forEach(({ shot, label }, row) => {
    let source
    const keys = shot.needsVideo || shot.video ? ['description', 'image', 'video'] : ['description', 'image']
    keys.forEach((field, column) => {
      const id = uid(), kind = kindFor(field)
      const node = {
        id, kind, x: x + column * 370, y: row * 300, results: [],
        title: (episode.name + ' · ' + label + ' ' + fields[field]).slice(0, 120),
        prompt: (field === 'image' ? project.style : field === 'video' ? shot.action || shot.description : shot.description) || '',
      }
      if (kind !== 'text') {
        node.ratio = project.ratio
        if (shot[field]) {
          node.current = uid()
          node.results.push({ id: node.current, at: Date.now(), url: shot[field] })
        }
      }
      if (kind === 'video') node.duration = Math.max(0.5, shot.duration)
      if (source) {
        const edge = uid()
        edges[edge] = { id: edge, source, target: id, order: column }
      }
      nodes[id] = node
      ids.push(id)
      shotLinks[id] = { episodeId: episode.id, shotId: shot.id, field, base: shot[field] || '' }
      source = id
    })
  })
  const canvas = { ...graph, nodes, edges }
  validateCanvas(canvas)
  return { ids, canvas, shotLinks }
}

function Preview({ field, value }) {
  if (!value) return <small>暂无</small>
  if (field === 'description') return <p>{value}</p>
  if (field === 'video') return <video controls preload="metadata" src={value} />
  return <img alt="镜头画面" loading="lazy" src={value} />
}

function LinkDialog({ t, graph, locate, close }) {
  const { project } = t
  const [episodeId, setEpisode] = useState(t.episode.id)
  const [back, setBack] = useState(false)
  const [picked, select] = useState([])
  const [error, fail] = useState('')
  const episode = project.episodes.find(e => e.id === episodeId) || t.episode
  const byShot = new Map()
  for (const [id, link] of Object.entries(project.shotLinks || {})) {
    if (link?.episodeId !== episode.id || !Object.hasOwn(fields, link.field) ||
      graph.nodes[id]?.kind !== kindFor(link.field)) continue
    if (!byShot.has(link.shotId)) byShot.set(link.shotId, [])
    byShot.get(link.shotId).push(id)
  }
  const rows = episode.shots.flatMap((shot, index) => {
    const ids = byShot.get(shot.id) || []
    const label = '镜头 ' + pad(index + 1)
    if (!back) return [{ id: shot.id, ids, shot, label, disabled: ids.length > 0 }]
    return ids.flatMap(id => {
      const { field, base } = project.shotLinks[id]
      const node = graph.nodes[id]
      const value = field === 'description' ? node.prompt : currentResult(node)?.url
      if (!value?.trim() || value === shot[field] || value === base) return []
      return [{ id, shot, label: label + ' · ' + fields[field], field, value,
        conflict: (shot[field] || '') !== base, disabled: shot.locked || !!t.remoteLock(shot.id) }]
    })
  })
  const available = rows.filter(r => !r.disabled)
  const selected = available.filter(r => picked.includes(r.id))
  const safe = available.filter(r => !r.conflict)
  const all = safe.length > 0 && safe.every(r => picked.includes(r.id))
  function apply() {
    if (t.readOnly || !selected.length) return
    try {
      if (back) {
        const shotLinks = { ...project.shotLinks }
        const changes = new Map()
        for (const { id, shot, field, value } of selected) {
          const current = changes.get(shot.id) || shot
          const patch = field === 'description' ? { description: value } : attach(current, field, value)
          changes.set(shot.id, { ...current, ...patch })
          shotLinks[id] = { ...shotLinks[id], base: value }
        }
        t.patchStep({ shotLinks, episodes: project.episodes.map(e => e.id !== episode.id ? e :
          { ...e, shots: e.shots.map(s => changes.get(s.id) || s) }) })
        t.notify('已回填 ' + changes.size + ' 个镜头')
      } else {
        const { ids, ...updates } = importShots(project, graph, episode, selected)
        t.patchStep(updates)
        locate(ids)
      }
      close()
    } catch (e) { fail(e.message) }
  }
  function unlink(ids) {
    const shotLinks = { ...project.shotLinks }
    for (const id of ids) delete shotLinks[id]
    t.patchStep({ shotLinks })
  }
  return <Modal title="分镜联动" close={close} width={670}>
    <div className="cw-shell cn-links">
      <div className="cw-tabs">{['从分镜导入', '对比并回填'].map((label, i) =>
        <button key={label} aria-pressed={back === !!i} onClick={() => {
          setBack(!!i); select([]); fail('')
        }}>{label}</button>)}</div>
      <div className="cn-link-bar">
        <Select aria-label="联动剧集" options={project.episodes.map(e => [e.id, e.name])} value={episode.id}
          onChange={id => { setEpisode(id); select([]); fail('') }} />
        <label><input type="checkbox" checked={all} disabled={!safe.length}
          onChange={() => select(all ? [] : safe.map(r => r.id))} />{back ? '全选无冲突项' : '全选可导入项'}</label>
      </div>
      <div className="cn-link-list">
        {!rows.length && <small>{back ? '画布暂无可回填的变更' : '本集暂无分镜'}</small>}
        {rows.map(({ id, ids, label, shot, disabled, conflict, field, value }) =>
          <div className="cn-link-row" key={id}>
            <div className="cn-link-bar">
              <label><input type="checkbox" disabled={disabled} checked={!disabled && picked.includes(id)}
                onChange={e => select(e.target.checked ? [...picked, id] : picked.filter(v => v !== id))} />{label}</label>
              {back ? disabled ? <small>已锁定</small> : conflict && <small className="warn">分镜也已修改，请单独核对</small> :
                disabled ? <div>已联动
                  <Icon name="定位联动节点" icon={LocateFixed} onClick={() => { close(); locate(ids) }} />
                  <Icon name="解除联动，保留节点" icon={Unlink} onClick={() => unlink(ids)} />
                </div> : <small>{shot.needsVideo || shot.video ? '描述 / 画面 / 视频' : '描述 / 画面'}</small>}
            </div>
            {back ? <div className="cn-link-diff">
              <div><small>当前分镜</small><Preview field={field} value={shot[field]} /></div>
              <div><small>画布结果</small><Preview field={field} value={value} /></div>
            </div> : <p>{shot.description || '暂无描述'}</p>}
          </div>)}
      </div>
      {error && <small className="warn" role="alert">{error}</small>}
      <button className="primary" disabled={!selected.length} onClick={apply}>
        {back ? '确认回填 ' + selected.length + ' 项' : '导入 ' + selected.length + ' 个镜头'}
      </button>
    </div>
  </Modal>
}

export default function ShotLinks(props) {
  const [open, toggle] = useState(false)
  return <>
    <Icon icon={ArrowLeftRight} name="分镜联动" onClick={() => toggle(true)} />
    {open && <LinkDialog {...props} close={() => toggle(false)} />}
  </>
}
