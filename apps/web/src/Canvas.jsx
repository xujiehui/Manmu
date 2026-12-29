import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Background, ReactFlow, SelectionMode, MiniMap } from '@xyflow/react'
import { Boxes, Copy, Hand, Maximize, Minus, MousePointer2, Plus, Redo2, Trash2,
  Undo2, Unplug, Upload, Workflow, Bot } from 'lucide-react'
import { canvasJobTypes, connectionError, currentResult, emptyCanvas, staleNodes, validateCanvas } from '@manmu/core/canvas'
import { Icon } from './common'
import { uid } from './data'
import { defaultRoute } from './Routes'
import { CanvasEmpty, CanvasPicker, nodeTypes, types } from './CanvasItems'
import CanvasInspector from './CanvasInspector'
import CanvasAgent from './CanvasAgent'
import CanvasWorkflow, { workflowView } from './CanvasWorkflow'
import CanvasRun from './CanvasRun'
import ShotLinks from './ShotLinks'
import { Map as MapIcon } from 'lucide-react'
import { useCanvasJobs, withResult } from './canvasJobs'
import '@xyflow/react/dist/style.css'
import './canvas.css'

const empty = emptyCanvas()
const nodeWidth = 268
const nodeHeight = kind => ['image', 'video'].includes(kind) ? 246 : 180
const fit = { padding: 0.17, maxZoom: 1.15 }
const graphOf = t => t.currentProject().canvas || empty
const imported = url => ({ id: uid(), at: Date.now(), url })
const isMobile = () => matchMedia('(max-width: 800px)').matches

function readStorage(key) {
  try { return JSON.parse(localStorage.getItem(key)) } catch { return null }
}

export default function Canvas({ t }) {
  const key = 'canvas:' + t.user.id + ':' + t.record.id
  const initial = useMemo(() => readStorage(key), [key])
  const [flow, init] = useState(null)
  const [zoom, setZoom] = useState(initial?.zoom || 1)
  const [pan, setPan] = useState(isMobile)
  const [minimap, showMap] = useState(false)
  const [selection, select] = useState([])
  const [focus, inspect] = useState(null)
  const [agent, setAgent] = useState(null)
  const [highlight, setHighlight] = useState([])
  const [menu, showMenu] = useState(null)
  const [picker, pick] = useState(null)
  const [drag, setDrag] = useState({})
  const stage = useRef()
  const fileInput = useRef()
  const graph = t.project.canvas || empty
  const node = graph.nodes[focus]
  const stale = useMemo(() => staleNodes(graph), [graph])
  const editable = !t.readOnly
  const chatting = editable && agent === true
  const [routes, setRoutes] = useState(() => readStorage(key + ':routes') || {})
  const route = node && node.kind !== 'text'
    ? routes[node.id] || defaultRoute(t, canvasJobTypes[node.kind]) : null

  function commit(next, typing) {
    try {
      validateCanvas(next)
      t.editCanvas(next, typing)
      return true
    } catch (err) { t.notify(err); return false }
  }
  function edit(id, patch) {
    const current = graphOf(t)
    if (!current.nodes[id]) return
    const updated = { ...current.nodes[id], ...patch }
    commit({ ...current, nodes: { ...current.nodes, [id]: updated } },
      Object.keys(patch).length === 1 && ('prompt' in patch || 'title' in patch))
  }
  const { jobs, history, run } = useCanvasJobs(t, node, key + ':pending', edit)
  function locate(ids) {
    const targets = ids.filter(id => graphOf(t).nodes[id])
    if (!targets.length || !flow) return
    select(targets)
    inspect(targets[0])
    setHighlight(targets)
    requestAnimationFrame(() => {
      if (!stage.current) return
      const panel = stage.current.parentElement.querySelector('.canvas-agent:not([hidden])')
      if (isMobile() && panel) {
        const bounds = flow.getNodesBounds(targets.map(id => ({ id })))
        const width = stage.current.clientWidth
        const height = stage.current.clientHeight - panel.offsetHeight - 58
        const scale = Math.max(0.1, Math.min(1, (width - 24) / bounds.width, (height - 12) / bounds.height))
        flow.setViewport({
          x: width / 2 - (bounds.x + bounds.width / 2) * scale,
          y: 58 + height / 2 - (bounds.y + bounds.height / 2) * scale, zoom: scale,
        }, { duration: 200 })
      } else flow.fitView({ ...fit, nodes: targets.map(id => ({ id })), duration: 240 })
    })
  }
  useEffect(() => {
    if (!highlight.length) return
    const timer = setTimeout(() => setHighlight([]), 2000)
    return () => clearTimeout(timer)
  }, [highlight])
  function applyResult(id, result) {
    const target = graphOf(t).nodes[id]
    if (target) edit(id, withResult(target, result))
  }

  function center() {
    const box = stage.current.getBoundingClientRect()
    return flow.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
  }
  function openNode(id) {
    select(id ? [id] : [])
    inspect(id)
    showMenu(null)
  }
  function add(kind, point, item = {}, source) {
    if (!flow || !editable) return
    const current = graphOf(t)
    const pos = point || center()
    const id = uid()
    const writing = ['copy', 'text'].includes(kind)
    let next = {
      id, kind, x: Math.round(pos.x - 134), y: Math.round(pos.y - (writing ? 85 : 122)),
      prompt: item.prompt || '', title: (item.title || types[kind].name).slice(0, 120), results: [],
    }
    if (!writing) next.ratio = t.project.ratio
    if (kind === 'video') next.duration = item.duration || 4
    if (item.url) next = withResult(next, imported(item.url))
    if (!point) {
      while (Object.values(current.nodes).some(n => Math.abs(n.x - next.x) < 260 && Math.abs(n.y - next.y) < 230))
        next.y += 260
    }
    const graph = { ...current, nodes: { ...current.nodes, [id]: next } }
    if (source) {
      const edge = uid()
      graph.edges = { ...current.edges, [edge]: { id: edge, source, target:id, order: Date.now() } }
    }
    if (!commit(graph)) return
    openNode(id)
  }
  function connect({ source, target }) {
    const current = graphOf(t)
    const error = connectionError(current, source, target)
    if (error) return t.notify(error)
    const id = uid()
    const order = Math.max(0, ...Object.values(current.edges).map(e => e.order)) + 1
    commit({ ...current, edges: { ...current.edges, [id]: { id, source, target, order } } })
  }
  function disconnect(id) {
    const current = graphOf(t)
    const edges = { ...current.edges }
    delete edges[id]
    commit({ ...current, edges })
    showMenu(null)
  }
  function remove(ids) {
    const current = graphOf(t)
    const nodes = { ...current.nodes }, edges = { ...current.edges }
    for (const id of ids) delete nodes[id]
    for (const edge of Object.values(edges)) {
      if (!nodes[edge.source] || !nodes[edge.target]) delete edges[edge.id]
    }
    commit({ ...current, nodes, edges })
    openNode(null)
  }
  function duplicate(ids) {
    const current = graphOf(t)
    const nodes = { ...current.nodes }, edges = { ...current.edges }
    const copies = {}
    for (const id of ids) {
      const n = nodes[id]
      if (!n) continue
      const copy = uid()
      copies[id] = copy
      nodes[copy] = { ...n, id: copy, x: n.x + 40, y: n.y + 50, title: (n.title.slice(0, 115) + ' 副本') }
    }
    for (const edge of Object.values(current.edges)) {
      if (!copies[edge.source] || !copies[edge.target]) continue
      const id = uid()
      edges[id] = { ...edge, id, source: copies[edge.source], target: copies[edge.target] }
    }
    if (!commit({ ...current, nodes, edges })) return
    select(Object.values(copies))
    inspect(ids.length === 1 ? copies[ids[0]] : null)
    showMenu(null)
  }
  async function upload(file, target, point) {
    if (!file || !editable) return
    const kind = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : ''
    if (!kind || (target && target.kind !== kind)) return t.notify('请选择匹配的图片或视频')
    try {
      const url = await t.upload(file)
      if (target) applyResult(target.id, imported(url))
      else add(kind, point, { url, title: file.name })
    } catch (err) { t.notify(err) }
  }
  const context = useCallback((e, id, edge) => {
    e.preventDefault()
    const rect = stage.current.getBoundingClientRect()
    showMenu({
      id, edge, point: flow?.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
      left: Math.max(0, Math.min(rect.width - 174, e.clientX - rect.left)),
      top: Math.max(0, Math.min(rect.height - (id ? 214 : edge ? 64 : 190), e.clientY - rect.top)),
    })
  }, [flow])
  function onNodesChange(changes) {
    const moved = changes.filter(c => c.type === 'position' && c.position)
    const choices = changes.filter(c => c.type === 'select')
    if (choices.length) select(old => {
      const ids = new Set(old)
      for (const c of choices) c.selected ? ids.add(c.id) : ids.delete(c.id)
      return [...ids]
    })
    if (!editable || !moved.length) return
    if (moved.some(c => c.dragging)) {
      setDrag(previous => ({ ...previous, ...Object.fromEntries(moved.map(c => [c.id, c.position])) }))
      return
    }
    const current = graphOf(t)
    const nodes = { ...current.nodes }
    for (const { id, position } of moved) {
      if (nodes[id]) nodes[id] = { ...nodes[id], x: position.x, y: position.y }
    }
    setDrag({})
    commit({ ...current, nodes })
  }
  useEffect(() => {
    if (!flow || !t.canvasFocus) return
    const target = graph.nodes[t.canvasFocus.id]
    if (target) {
      setAgent(false)
      openNode(target.id)
    }
    t.locateNode(null)
  }, [flow, t.canvasFocus])
  // The desktop inspector narrows the stage; on touch screens it covers the bottom.
  // Pan only enough to reveal the selected node without changing a useful zoom.
  useEffect(() => {
    if (!flow || !node || chatting) return
    const reveal = () => {
      const box = stage.current.getBoundingClientRect()
      const panel = stage.current.parentElement.querySelector('.canvas-inspector')?.getBoundingClientRect()
      const bottom = isMobile() && panel ? panel.top - box.top : box.height - 75
      const width = nodeWidth
      const height = nodeHeight(node.kind)
      const view = flow.getViewport()
      const scale = Math.max(0.1, Math.min(Math.max(view.zoom, 0.65), (box.width - 42) / width, (bottom - 74) / height))
      const x = node.x * scale + view.x, y = node.y * scale + view.y
      if (view.zoom === scale && x >= 16 && x + width * scale <= box.width - 16 &&
        y >= 56 && y + height * scale <= bottom) return
      flow.setViewport({
        x: box.width / 2 - (node.x + width / 2) * scale,
        y: (bottom + 56) / 2 - (node.y + height / 2) * scale,
        zoom: scale,
      }, { duration: 160 })
    }
    const frame = requestAnimationFrame(reveal)
    window.addEventListener('resize', reveal)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', reveal)
    }
  }, [flow, node?.id, node?.x, node?.y, chatting])
  useEffect(() => {
    function keydown(e) {
      if (t.modal || picker || document.querySelector('dialog[open]') ||
        e.target.closest('input,textarea,select,[contenteditable=true]')) return
      if (e.key === 'Escape') openNode(null)
      if (!editable || !selection.length) return
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault()
        remove(selection)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault()
        duplicate(selection)
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })

  const previews = {}
  const groups = workflowView(t.project.canvasGroups, graph)
  const edges = Object.values(graph.edges).map(e => {
    const source = graph.nodes[e.source]
    if (graph.nodes[e.target].kind === 'video' && source.kind === 'image')
      previews[e.target] = currentResult(source)?.url
    return { ...e, hidden: !!(groups.get(e.source)?.hidden || groups.get(e.target)?.hidden),
      style: { stroke: types[source.kind].color, strokeWidth: 2 } }
  })
  const nodes = Object.values(graph.nodes).map(n => ({
    id: n.id, type: 'creative', position: drag[n.id] || { x: n.x, y: n.y },
    // Keep measured dimensions across controlled updates so React Flow retains its port bounds.
    measured: { width: nodeWidth, height: nodeHeight(n.kind) },
    selected: selection.includes(n.id),
    hidden: !!groups.get(n.id)?.hidden, style: groups.get(n.id)?.style,
    className: [groups.get(n.id)?.className, highlight.includes(n.id) && 'cn-highlight'].filter(Boolean).join(' '),
    data: { node: n, job: jobs[n.id], group: groups.get(n.id)?.group,
      stale: stale.has(n.id), preview: previews[n.id], menu: context },
  }))
  const picked = menu?.id && selection.includes(menu.id) ? selection : [menu?.id]
  return (
    <div className="canvas-space">
      <div className="cn-stage" ref={stage}
        onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault()
          upload(e.dataTransfer.files[0], null, flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }))
        }}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onInit={init}
          fitView={!initial && !!nodes.length} fitViewOptions={fit} defaultViewport={initial || undefined}
          minZoom={0.1} maxZoom={4} zoomOnDoubleClick={false} colorMode="dark"
          nodesDraggable={editable && !pan} nodesConnectable={editable} deleteKeyCode={null}
          panOnDrag={pan || !editable ? true : [1, 2]} selectionOnDrag={!pan && editable}
          selectionMode={SelectionMode.Partial} onNodesChange={onNodesChange}
          onMove={(_, v) => setZoom(v.zoom)}
          onMoveEnd={(_, v) => localStorage.setItem(key, JSON.stringify(v))}
          onConnect={connect} onPaneClick={() => openNode(null)}
          onNodeClick={(e, n) => {
            if (e.shiftKey || e.metaKey || e.ctrlKey) inspect(null)
            else openNode(n.id)
          }}
          onSelectionStart={() => { inspect(null); showMenu(null) }}
          onNodeDragStart={() => showMenu(null)}
          onDoubleClick={e => {
            if (e.target.classList.contains('react-flow__pane') && editable)
              add('text', flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }))
          }}
          onPaneContextMenu={e => editable && context(e)}
          onNodeContextMenu={(e, n) => editable && context(e, n.id)}
          onEdgeClick={(e, edge) => editable && context(e, null, edge.id)}
          onEdgeContextMenu={(e, edge) => editable && context(e, null, edge.id)}>
          <Background color="#43454b" gap={22} size={1.2} />
          {minimap && <MiniMap position="bottom-left" pannable zoomable nodeColor={n => types[n.data.node.kind].color}
            style={{height:98,width:145,bottom:70}} />}
        </ReactFlow>
        <div className="cn-caption"><Workflow size={17} />项目画布<small>{nodes.length} 个节点</small></div>
        {editable && <div className="cn-import">
          <CanvasWorkflow {...{ t, graph, selection, commit, locate }} />
          <CanvasRun {...{ t, graph, selection, routes, jobs }} />
          <ShotLinks {...{ t, graph, locate }} />
          <Icon icon={Upload} name="上传图片或视频" onClick={() => fileInput.current.click()} />
          <input hidden type="file" ref={fileInput} accept="image/*,video/*"
            onChange={e => { upload(e.target.files[0]); e.target.value = '' }} />
          <button className="btn" onClick={() => pick({})}><Boxes size={16} />导入素材</button>
          <button className="btn cn-agent-toggle" aria-label="AI Agent" aria-pressed={chatting}
            onClick={() => setAgent(!chatting)}><Bot size={17} />AI Agent</button>
        </div>}
        {!nodes.length && <CanvasEmpty add={add} pick={() => pick({})} readOnly={!editable} />}
        <div className="cn-tools">
          <Icon icon={MousePointer2} active={!pan} name="选择" onClick={() => setPan(false)} />
          <Icon icon={Hand} active={pan} name="平移" onClick={() => setPan(true)} />
          {editable && <>
            <i />
            {Object.entries(types).map(([kind, { name, Icon: Glyph, color }]) =>
              <Icon key={kind} icon={Glyph} name={'添加' + name} style={{ color }} onClick={() => add(kind)} />)}
            <i />
            <Icon icon={Undo2} name="撤销" disabled={!t.hist.past.length} onClick={() => t.undo()} />
            <Icon icon={Redo2} name="重做" disabled={!t.hist.future.length} onClick={() => t.undo(true)} />
          </>}
        </div>
        <div className="cn-zoom">
          <Icon icon={MapIcon} name="小地图" active={minimap} onClick={() => showMap(!minimap)} />
          <Icon icon={Minus} name="缩小" onClick={() => flow.zoomOut()} />
          <button onClick={() => flow.zoomTo(1)} title="实际大小">{Math.round(zoom * 100)}%</button>
          <Icon icon={Plus} name="放大" onClick={() => flow.zoomIn()} />
          <i />
          <Icon icon={Maximize} name="适配画布" onClick={() => flow.fitView({ ...fit, duration: 200 })} />
        </div>
        {menu && <div className="cn-menu" style={{ left: menu.left, top: menu.top }}>
          {menu.id ? <>
            {editable && graph.nodes[menu.id] && Object.entries(types).map(([kind,{Icon:Glyph,name}]) => {
              const from = graph.nodes[menu.id]
              if (kind === 'text' || from.kind === 'video' || (from.kind === 'image' && kind === 'copy')) return null
              return <button key={kind} onClick={() => add(kind,
                { x: from.x + 510, y: from.y + (kind === 'copy' ? 85 : 122) }, {}, from.id)}>
                <Glyph />连接{name}
              </button>
            })}
            <button disabled={!editable} onClick={() => duplicate(picked)}><Copy />复制节点</button>
            <button disabled={!editable} className="danger" onClick={() => remove(picked)}><Trash2 />删除节点</button>
          </> : menu.edge ? (
            <button onClick={() => disconnect(menu.edge)}><Unplug />断开连线</button>
          ) : Object.entries(types).map(([kind, { name, Icon: Glyph }]) =>
            <button key={kind} onClick={() => add(kind, menu.point)}><Glyph />添加{name}</button>)}
        </div>}
      </div>
      {editable && agent !== null && <CanvasAgent key={t.record.id} t={t} canvas={graph}
        selection={selection.filter(id => graph.nodes[id])} visible={chatting} jobs={jobs}
        onClose={() => { setAgent(false); openNode(null) }}
        onProperties={() => { inspect(selection[0]); setAgent(false) }}
        onLocate={locate}
        onGenerate={(id, turnId) => {
          const target = graphOf(t).nodes[id]
          if (!target) return t.notify('原节点已移除')
          return run(routes[id] || defaultRoute(t, canvasJobTypes[target.kind]), target, turnId)
        }} />}
      {node && !chatting && <CanvasInspector key={node.id} t={t} canvas={graph} node={node} stale={stale.has(node.id)}
        route={route} job={jobs[node.id]} history={history}
        onRoute={value => {
          const next = { ...routes, [node.id]: value }
          localStorage.setItem(key + ':routes', JSON.stringify(next))
          setRoutes(next)
        }}
        onChange={patch => edit(node.id, patch)} onRun={() => run(route)}
        onClose={() => openNode(null)} onDisconnect={disconnect}
        onResult={result => applyResult(node.id, result)} onUpload={file => upload(file, node)}
        onPick={() => pick({ target: node })} onDuplicate={() => duplicate([node.id])}
        onDelete={() => remove([node.id])} />}
      {picker && <CanvasPicker t={t} target={picker.target} close={() => pick(null)} choose={item => {
        if (picker.target) applyResult(picker.target.id, imported(item.url))
        else add(item.kind, null, item)
        pick(null)
      }} />}
    </div>
  )
}
