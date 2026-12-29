import { memo, useState } from 'react'
import { Handle, Position } from '@xyflow/react'
import { Image, Film, Type, Sparkles, Ellipsis, Workflow, LoaderCircle, AlertCircle } from 'lucide-react'
import { currentResult } from '@manmu/core/canvas'
import { Modal, Select, Icon } from './common'
import { pad } from './data'

export const types = {
  text: { name: '文本', Icon: Type, color: '#f5bf76' },
  copy: { name: 'AI 文案', Icon: Sparkles, color: '#c5a6ff' },
  image: { name: '图片', Icon: Image, color: '#61dfbb' },
  video: { name: '视频', Icon: Film, color: '#8dbbff' },
}

const CanvasItem = memo(function CanvasItem({ data, isConnectable }) {
  const { node, job, stale, preview, menu } = data
  const { name, Icon: Glyph, color } = types[node.kind]
  const result = currentResult(node)
  const writing = node.kind === 'text' || node.kind === 'copy'
  const busy = job?.status === 'running' || job?.status === 'queued'
  return (
    <article className="cn-item" style={{ '--node-color': color }}>
      {node.kind !== 'text' && <Handle position={Position.Left} type="target" isConnectable={isConnectable} />}
      <header>
        <Glyph size={17} />
        <strong title={data.group ? data.group.name + ' · ' + data.group.note : node.title}>
          {data.group && data.group.name + ' / '}{node.title || name}
        </strong>
        {isConnectable && <Icon icon={Ellipsis} name="节点操作" className="nodrag"
          onClick={e => { e.stopPropagation(); menu(e, node.id) }} />}
      </header>
      {writing ? (
        <p>{result?.text || node.prompt || (node.kind === 'copy' ? '待生成文案' : '空白文本')}</p>
      ) : (
        <div className="cn-visual">
          {node.kind === 'video' && result?.url
            ? <video className="nodrag" muted controls src={result.url} preload="metadata" />
            : result?.url || preview
              ? <img draggable={false} src={result?.url || preview} alt={node.title} />
              : <Glyph size={36} strokeWidth={1.3} />}
          {!result && preview && <span>起始帧</span>}
        </div>
      )}
      <footer>
        <span>{name}{writing ? ' · ' + (result?.text || node.prompt).length + ' 字' : ' · ' + node.ratio}
          {node.kind === 'video' && ' · ' + node.duration + 's'}</span>
        {busy ? <em><LoaderCircle size={13} className="spin" />{job.status === 'queued' ? '排队中' : '生成中'}</em>
          : job?.status === 'failed' ? <em className="danger">生成失败</em>
          : stale ? <em className="warn"><AlertCircle size={13} />待更新</em>
          : result ? <span>{result.model || '已导入'}</span>
          : node.kind !== 'text' && <span>待生成</span>}
      </footer>
      {node.kind !== 'video' && <Handle position={Position.Right} type="source" isConnectable={isConnectable} />}
    </article>
  )
}, (prev, next) => prev.isConnectable === next.isConnectable &&
  Object.keys(next.data).every(k => next.data[k] === prev.data[k]))
export const nodeTypes = { creative: CanvasItem }

export function CanvasPicker({ t, target, choose, close }) {
  const [source, setSource] = useState(target?.kind === 'video' ? t.episode.id : 'assets')
  const ep = t.project.episodes.find(e => e.id === source)
  const rows = ep ? ep.shots.flatMap((shot, index) => {
    const title = ep.name + ' · 镜头 ' + pad(index + 1)
    return [
      { title, kind: 'image', url: shot.image, prompt: shot.description },
      { title, kind: 'video', url: shot.video, prompt: shot.action || shot.description, duration: shot.duration },
      { title, kind: 'text', prompt: shot.description },
    ]
  }) : t.project.assets.filter(a => a.type !== '音频').map(a => ({
    title: a.name, kind: a.type === '视频' ? 'video' : 'image', url: a.url, prompt: a.description,
  }))
  const choices = rows.filter(item => (!target || item.kind === target.kind) &&
    (item.kind === 'text' ? item.prompt : item.url))
  return (
    <Modal title="导入项目素材" close={close} width={660}>
      <Select aria-label="素材来源" value={source} onChange={setSource}
        options={[['assets', '资产库'], ...t.project.episodes.map(e => [e.id, e.name])]} />
      <div className="cn-materials">
        {choices.map((item, i) => <button key={i} onClick={() => choose(item)}>
          {item.kind === 'image' ? <img loading="lazy" src={item.url} alt="" />
            : item.kind === 'video' ? <video muted preload="metadata" src={item.url} />
            : <p>{item.prompt}</p>}
          <small>{types[item.kind].name} · {item.title}</small>
        </button>)}
      </div>
      {!choices.length && <small>暂无可导入的素材</small>}
    </Modal>
  )
}

export function CanvasEmpty({ add, pick, readOnly }) {
  return <div className="cn-empty">
    <Workflow size={36} />
    <strong>空白画布</strong>
    {!readOnly && <div className="row">
      <button className="btn" onClick={pick}><Image size={16} />导入素材</button>
      <button className="primary" onClick={() => add('text')}><Type size={16} />新建文本</button>
    </div>}
  </div>
}
