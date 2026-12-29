import { useState } from 'react'
import { Check, ChevronDown, ChevronRight, CopyPlus, Crosshair, Group, Layers, Pencil, Trash2 } from 'lucide-react'
import { Icon, Modal, Select } from './common'
import { colors, insertTemplate, liveGroups, workflowTemplate } from './workflow'
import './canvas-workflow.css'

export { workflowView } from './workflow'

function Comparison({ graph, ids }) {
  const media = Object.values(graph.nodes).filter(n => ['image', 'video'].includes(n.kind))
    .sort((a, b) => Number(ids.includes(b.id)) - Number(ids.includes(a.id)))
    .flatMap(n => n.results.filter(r => r.url).map((r, i) => ({
      kind: n.kind, url: r.url, key: n.id + ':' + r.id,
      label: n.title + ' · 版本 ' + (n.results.length - i) + (n.current === r.id ? ' · 当前' : ''),
    })))
  const [selected, set] = useState([media[0]?.key, media[1]?.key])
  const [slider, toggle] = useState(false)
  const [position, slide] = useState(50)
  if (media.length < 2) return <small>至少需要两个图片或视频结果。</small>
  const pair = selected.map((key, i) => media.find(m => m.key === key) || media[i])
  const images = pair.every(m => m.kind === 'image')
  return <>
    <div className="cw-pair">
      {pair.map((item, i) => <Select key={i} aria-label={'对照版本 ' + (i + 1)}
        value={item.key} options={media.map(m => [m.key, m.label])}
        onChange={id => set(pair.map((m, j) => i === j ? id : m.key))} />)}
    </div>
    {images && slider ? <>
      <div className="cw-slider">
        {pair.map((item, i) => <img key={i} alt={item.label} src={item.url}
          style={{ clipPath: i ? 'inset(0 0 0 ' + position + '%)' : 'none' }} />)}
        <span style={{ left: position + '%' }} />
      </div>
      <input type="range" aria-label="对比分界" value={position} min="0" max="100"
        onChange={e => slide(Number(e.target.value))} />
    </> : <div className="cw-pair">
      {pair.map((item, i) => item.kind === 'image'
        ? <img key={i} alt={item.label} src={item.url} />
        : <video key={i} src={item.url} controls muted playsInline />)}
    </div>}
    {images && <button className="btn" onClick={() => toggle(!slider)}>{slider ? '并排对比' : '滑动对比'}</button>}
  </>
}

function Manager({ t, graph, selection, locate, close }) {
  const groups = liveGroups(t.project.canvasGroups, graph)
  const templates = Array.isArray(t.project.canvasTemplates) ? t.project.canvasTemplates : []
  const [tab, switchTab] = useState('分组')
  const [form, change] = useState(null)
  const [error, warn] = useState('')
  const ids = selection.filter(id => graph.nodes[id])
  const editable = !t.readOnly
  const start = next => { change(next); warn('') }
  const save = (patch, targets) => {
    if (!editable) return
    t.patchStep(patch)
    start(null)
    if (targets) {
      close()
      requestAnimationFrame(() => locate(targets))
    }
  }
  const make = () => {
    const { name, id, nodeIds, color, note, folded } = form
    if (form.mode === 'insert') {
      const result = insertTemplate(graph, form.template, form.find, form.replace)
      save({ canvas: result.canvas, canvasGroups: [...groups, { id: crypto.randomUUID(), name: name.trim(),
        color, note, folded: false, nodeIds: result.ids }] }, result.ids)
    } else if (form.mode === 'template') {
      if (templates.length >= 50) throw Error('最多保存 50 个工作流模板')
      const saved = workflowTemplate(graph, nodeIds, name.trim())
      save({ canvasTemplates: [...templates, saved] })
      switchTab('模板')
    } else {
      const rest = groups.filter(g => g.id !== id)
      if (rest.some(g => g.nodeIds.some(n => nodeIds.includes(n))) &&
          !confirm('选中节点已有分组，确认移入新分组？')) return
      const group = { id: id || crypto.randomUUID(), name: name.trim(), color, note, folded, nodeIds }
      save({ canvasGroups: liveGroups([group, ...rest], graph) })
    }
  }
  const init = { name: '', note: '', color: colors[0], folded: false, nodeIds: ids }
  return <Modal title="画布工作流" close={close} width={tab === '结果对比' ? 900 : 530}>
    <div className="cw-shell">
      <div className="cw-tabs">
        {['分组', '模板', '结果对比'].map(name => <button key={name} aria-pressed={tab === name}
          onClick={() => { switchTab(name); start(null) }}>{name}</button>)}
      </div>
      {tab === '结果对比' ? <Comparison graph={graph} ids={ids} /> : form ? (
        <form className="cw-editor" onSubmit={e => {
          e.preventDefault()
          try { make() } catch (err) { warn(err.message) }
        }}>
          <label>{form.mode === 'template' ? '模板名称' : '分组名称'}
            <input required autoFocus maxLength={50} value={form.name} onChange={e => change({ ...form, name: e.target.value })} />
          </label>
          {form.mode === 'insert' && <>
            <label>查找角色或提示词<input maxLength={100} value={form.find}
              onChange={e => change({ ...form, find: e.target.value })} /></label>
            <label>替换为<input maxLength={100} value={form.replace}
              onChange={e => change({ ...form, replace: e.target.value })} /></label>
          </>}
          {form.mode !== 'template' && <>
            <div className="row">
              {colors.map((color, i) => <button key={color} type="button" className="cw-swatch"
                aria-pressed={form.color === color} aria-label={'标记色 ' + (i + 1)} style={{ background: color }}
                onClick={() => change({ ...form, color })}>{form.color === color && <Check size={15} />}</button>)}
            </div>
            <label>分组便签<textarea maxLength={800} rows={3} value={form.note}
              onChange={e => change({ ...form, note: e.target.value })} /></label>
          </>}
          {error && <small className="danger" role="alert">{error}</small>}
          <div className="row">
            <button type="button" className="btn" onClick={() => start(null)}>取消</button>
            <button type="submit" className="primary" disabled={!form.name.trim()}>
              {form.mode === 'insert' ? '插入工作流' : '保存'}
            </button>
          </div>
        </form>
      ) : <>
        {editable && <div className="row wrap">
          <small className="flex">已选 {ids.length} 个节点</small>
          <button className="btn" disabled={!ids.length}
            onClick={() => start({ ...init, mode: tab === '模板' ? 'template' : 'group' })}>
            <Group size={15} />{tab === '模板' ? '保存选中为模板' : '新建分组'}
          </button>
        </div>}
        {tab === '分组' && (!groups.length ? <small>暂无分组</small> : groups.map(group =>
          <div className="cw-row" key={group.id} style={{ borderColor: group.color }}>
            {editable && <Icon icon={group.folded ? ChevronRight : ChevronDown} name={group.folded ? '展开分组' : '折叠分组'}
              onClick={() => save({ canvasGroups: groups.map(g => g.id === group.id ? { ...g, folded: !g.folded } : g) })} />}
            <div className="flex"><strong>{group.name}</strong> <small>{group.nodeIds.length} 个节点</small>
              {group.note && <p>{group.note}</p>}</div>
            <Icon icon={Crosshair} name="定位分组" onClick={() => { close(); locate(group.folded ? group.nodeIds.slice(0, 1) : group.nodeIds) }} />
            {editable && <>
              <Icon icon={Pencil} name="编辑分组" onClick={() => start({ ...init, ...group, mode: 'group' })} />
              <Icon icon={CopyPlus} name="分组存为模板" onClick={() => start({ ...init, ...group, mode: 'template' })} />
              <Icon icon={Trash2} name="解散分组" onClick={() => save({ canvasGroups: groups.filter(g => g.id !== group.id) })} />
            </>}
          </div>))}
        {tab === '模板' && (!templates.length ? <small>暂无模板</small> : templates.map(template =>
          <div className="cw-row" key={template.id}>
            <div className="flex"><strong>{template.name}</strong> <small>{template.nodes?.length} 个节点</small></div>
            {editable && <>
              <button className="btn" onClick={() => start({ ...init, name: template.name, mode: 'insert', template, find: '', replace: '' })}>
                <CopyPlus size={15} />使用模板
              </button>
              <Icon icon={Trash2} name="删除模板" onClick={() => confirm('确认删除该模板？') &&
                save({ canvasTemplates: templates.filter(item => item.id !== template.id) })} />
            </>}
          </div>))}
      </>}
    </div>
  </Modal>
}

export default function CanvasWorkflow(props) {
  const [open, show] = useState(false)
  return <>
    <Icon icon={Layers} name="画布工作流" onClick={() => show(true)} />
    {open && <Manager {...props} close={() => show(false)} />}
  </>
}
