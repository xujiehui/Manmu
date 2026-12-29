import { useRef, useState } from 'react'
import {
  Check, Clapperboard, Coins, Copy, Download, Eye, FolderOpen, History,
  LoaderCircle, Settings2, Sparkles, Trash2, Unlink, Upload, X,
} from 'lucide-react'
import { costs, providerNames } from '@manmu/core'
import { canvasInput, currentResult, supportsLastFrame } from '@manmu/core/canvas'
import { Icon, Modal, Select, Thumb, attach } from './common'
import { defaultRoute, routeInfo, RouteSelect } from './Routes'
import { types } from './CanvasItems'
import { pad } from './data'
import './canvas-inspector.css'

function ApplyResult({ t, kind, result, close }) {
  const [episodeId, chooseEpisode] = useState(t.episode.id)
  const [shotId, chooseShot] = useState('')
  const episode = t.project.episodes.find(e => e.id === episodeId)
  const shot = episode?.shots.find(s => s.id === shotId)
  const field = result.text != null ? 'description' : kind
  const locked = s => s.locked || t.remoteLock(s.id)
  const apply = () => {
    if (!shot || locked(shot) || t.readOnly) return
    t.change(shotId, current => current.locked ? {} : field === 'description'
      ? { description: result.text } : attach(current, field, result.url), episodeId)
    close()
    t.notify('已应用到' + episode.name + ' · 镜头 ' + pad(episode.shots.indexOf(shot) + 1))
  }
  return (
    <Modal title="应用到分镜" close={close}>
      <div className="stack ci-apply">
        <label>
          目标剧集
          <Select aria-label="目标剧集" value={episodeId} options={t.project.episodes.map(e => [e.id, e.name])}
            onChange={id => { chooseEpisode(id); chooseShot('') }} />
        </label>
        <label>
          目标镜头
          <select aria-label="目标镜头" value={shotId} onChange={e => chooseShot(e.target.value)}>
            <option value="">{episode?.shots.length ? '选择镜头' : '本集暂无镜头'}</option>
            {episode?.shots.map((s, i) =>
              <option key={s.id} value={s.id} disabled={!!locked(s)}>
                {locked(s) ? '已锁定 · ' : ''}镜头 {pad(i + 1)} · {(s.description || s.scene || '未命名').slice(0, 40)}
              </option>
            )}
          </select>
        </label>
        {shot && <div className="ci-target">
          <Thumb shot={shot} />
          <small>{locked(shot) ? '镜头已锁定' : field === 'description'
            ? '将' + (shot.description ? '替换' : '写入') + '画面描述'
            : '将应用' + types[kind].name + (shot[field] ? '，原素材保留在历史版本中' : '')}</small>
        </div>}
        <button className="primary" disabled={!shot || !!locked(shot) || t.readOnly} onClick={apply}>
          <Check size={16} />确认应用
        </button>
      </div>
    </Modal>
  )
}

function DownloadResult({ result }) {
  if (result.url) return (
    <a className="ico" href={result.url} download aria-label="下载素材" title="下载素材"><Download size={16} /></a>
  )
  function download() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([result.text], { type: 'text/plain;charset=utf-8' }))
    link.download = 'manmu.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return <Icon name="下载文本" icon={Download} size={16} onClick={download} />
}

function Results({ node, history, disabled, onResult }) {
  const [preview, setPreview] = useState(null)
  const isImage = node.kind === 'image'
  const Glyph = types[node.kind].Icon
  const close = () => setPreview(null)
  return (
    <div className="ci-results">
      <strong className="row"><History size={15} />历史结果 <small>{history.length}</small></strong>
      {history.map(r => {
        const current = r.id === node.current
        const label = r.model || (r.url ? '导入素材' : '文案')
        const name = (providerNames[r.provider] || '') + ' ' + label
        return (
          <div key={r.id} className="ci-result">
            <button type="button" aria-pressed={current} title={current ? '当前结果' : '使用此结果'}
              disabled={disabled} onClick={() => !current && onResult(r)}>
              {isImage ? <img src={r.url} alt="" loading="lazy" /> : <Glyph size={16} />}
              <div className="flex">
                <div className="ci-name" title={name}>{label}</div>
                <small>{new Date(r.at).toLocaleString('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</small>
              </div>
              {current && <Check size={15} />}
            </button>
            <Icon name="预览结果" icon={Eye} size={16} onClick={() => setPreview(r)} />
            <DownloadResult result={r} />
          </div>
        )
      })}
      {preview && <Modal title={types[node.kind].name + '预览'} width={780} close={close}>
        <div className="stack ci-preview">
          {preview.text != null ? <p>{preview.text}</p> : isImage
            ? <img src={preview.url} alt="图片预览" />
            : <video src={preview.url} controls playsInline />}
          <div className="row">
            <small className="flex">{providerNames[preview.provider]} {preview.model}</small>
            <DownloadResult result={preview} />
            {preview.id !== node.current && !disabled &&
              <button className="primary" onClick={() => { onResult(preview); close() }}>使用此结果</button>}
          </div>
        </div>
      </Modal>}
    </div>
  )
}

export default function CanvasInspector({
  t, canvas, node, job, stale, route, onRoute, onChange, onRun, onClose, onDisconnect, onResult,
  onUpload, onPick, onDuplicate, onDelete, history = [],
}) {
  const file = useRef()
  const [applying, apply] = useState(null)
  const { kind } = node
  const { Icon: Glyph, name, color } = types[kind]
  const media = kind === 'image' || kind === 'video'
  const generate = kind !== 'text'
  const type = kind === 'copy' ? 'text' : kind
  const selected = route || defaultRoute(t, type)
  const { available, profile } = routeInfo(t, type, selected)
  const busy = ['running','queued'].includes(job?.status)
  const disabled = t.readOnly || busy
  const result = generate ? currentResult(node) : node.prompt.trim() && { text: node.prompt }
  const links = Object.values(canvas.edges).filter(edge => edge.target === node.id)
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1))
  const { input, error } = generate ? canvasInput(canvas, node.id) : {}
  const canUseFrames = kind === 'video' && supportsLastFrame(profile?.provider, selected.model)
  const frameLinks = links.filter(edge => canvas.nodes[edge.source]?.kind === 'image')
  let problem = error
  if (node.twoFrames && !canUseFrames) problem = '首尾帧模式仅支持 Seedance 2.0'
  if (kind === 'image' && profile?.edits === false && input?.reference) problem = '所选服务不支持参考图'
  if (kind === 'video' && selected.profileId === 'gemini' && node.ratio === '1:1')
    problem = 'Gemini 视频请选择 16:9 或 9:16'
  const maxDuration = profile?.provider === 'ark' && /seedance-2-[56]-/.test(selected.model) ? 30 : 15
  const minDuration = profile?.provider === 'ark' ? 4 : 3
  const duration = Math.max(minDuration, Math.min(maxDuration, Math.ceil(node.duration || 4)))
  return (
    <aside className="canvas-inspector" aria-label="节点属性">
      <header className="row">
        <Glyph size={17} color={color} />
        <strong className="flex">{name}节点</strong>
        {!t.readOnly && <>
          <Icon name="复制节点" icon={Copy} size={16} onClick={() => onDuplicate()} />
          <Icon name="删除节点" icon={Trash2} size={16} onClick={() => onDelete()} />
        </>}
        <Icon name="关闭属性" icon={X} onClick={() => onClose()} />
      </header>
      <div className="ci-body stack">
        <label>节点标题
          <input aria-label="节点标题" value={node.title} readOnly={t.readOnly} maxLength={120}
            placeholder={name} onChange={e => onChange({ title: e.target.value })} />
        </label>
        {links.length > 0 && <div className="ci-links">
          <strong>输入来源 <small>{links.length}</small></strong>
          {links.map(edge => {
            const source = canvas.nodes[edge.source]
            const { Icon: SourceIcon, name: sourceName, color: sourceColor } = types[source.kind]
            return <div className="row" key={edge.id}>
              <SourceIcon size={15} color={sourceColor} />
              {node.twoFrames && source.kind === 'image' && <small>{edge === frameLinks[0] ? '首帧' : '尾帧'}</small>}
              <span className="ci-name flex">{source.title || sourceName}</span>
              {!t.readOnly && <Icon name="断开连接" icon={Unlink} size={15} onClick={() => onDisconnect(edge.id)} />}
            </div>
          })}
        </div>}
        <label>{generate ? '提示词' : '文本内容'}
          <textarea className="prompt" aria-label={generate ? '提示词' : '文本内容'} value={node.prompt}
            placeholder={generate ? '输入创作要求…' : '输入文本…'} readOnly={t.readOnly}
            maxLength={media ? 16000 : 100000} onChange={e => onChange({ prompt: e.target.value })} />
        </label>
        {media && <>
          <div className="ci-params">
            <label>画幅比例
              <Select value={node.ratio || '16:9'} disabled={t.readOnly} aria-label="画幅比例"
                options={['16:9', '9:16', '1:1']} onChange={ratio => onChange({ ratio })} />
            </label>
            {kind === 'video' && <label>生成时长
              <Select value={String(duration)} disabled={t.readOnly} aria-label="生成时长"
                options={Array.from({ length: maxDuration - minDuration + 1 }, (_, i) =>
                  [String(minDuration + i), minDuration + i + ' 秒'])}
                onChange={v => onChange({ duration: Number(v) })} />
            </label>}
          </div>
          {(canUseFrames || node.twoFrames) && <label className="row">
            <input type="checkbox" checked={!!node.twoFrames} disabled={disabled}
              onChange={e => {
                if (!e.target.checked && frameLinks.length > 1) return t.notify('请先断开一张图片')
                onChange({ twoFrames: e.target.checked })
              }} />
            首尾帧模式
          </label>}
          {!t.readOnly && <div className="ci-params">
            <input hidden type="file" ref={file}
              accept={kind === 'video' ? 'video/mp4,video/quicktime,video/webm' : 'image/png,image/jpeg,image/webp,image/gif'}
              onChange={e => {
                const selected = e.target.files[0]
                e.target.value = ''
                if (selected) onUpload(selected)
              }} />
            <button className="btn" disabled={busy} onClick={() => file.current.click()}><Upload size={15} />上传{name}</button>
            <button className="btn" disabled={busy} onClick={() => onPick()}><FolderOpen size={15} />项目素材</button>
          </div>}
        </>}
        {stale && <small className="warn">输入已更新，当前结果为旧版本</small>}
        {result && !t.readOnly && <button className="btn" onClick={() => apply(result)}>
          <Clapperboard size={16} />应用到分镜
        </button>}
        {history.length > 0 && <Results node={node} history={history} disabled={disabled} onResult={onResult} />}
      </div>
      {generate && <footer>
        {job?.status === 'failed' && <small className="danger" role="alert">{job.error || '生成失败'}</small>}
        {busy && <progress max="100" aria-label="生成进度" value={job.progress || 0} />}
        {!t.readOnly && <>
          <RouteSelect t={t} value={selected} kind={type} onChange={onRoute} disabled={busy} temporary />
          {!busy && problem && <small className="warn">{problem}</small>}
          <button className="primary" disabled={busy || !!(available && problem)}
            onClick={() => available ? onRun() : t.open('models')}>
            {busy ? <><LoaderCircle className="spin" size={16} />{job.status === 'queued' ? '排队中' : '生成中'}</>
              : !available ? <><Settings2 size={16} />配置模型服务</>
              : <><Sparkles size={16} />生成{kind === 'copy' ? '文案' : name}
                {selected.source === 'platform' && <><Coins size={14} />{costs[type]} 点</>}
              </>}
          </button>
        </>}
      </footer>}
      {applying && <ApplyResult t={t} result={applying} kind={kind} close={() => apply(null)} />}
    </aside>
  )
}
