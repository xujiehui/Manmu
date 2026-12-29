import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp, AtSign, Check, ChevronLeft, Clapperboard, Crosshair, History, ImagePlus, LoaderCircle, MessageCircle,
  MousePointer2, Pencil, Plus, RotateCw, SlidersHorizontal, Sparkles, Trash2, Undo2, X,
} from 'lucide-react'
import { costs, supportsVision } from '@manmu/core'
import { currentResult } from '@manmu/core/canvas'
import { types } from './CanvasItems'
import { defaultRoute, routeInfo, RouteSelect } from './Routes'
import { Icon, Modal, Select } from './common'
import { api, uid } from './data'
import DirectorPreview from './DirectorPreview'
import './canvas-agent.css'

const progress = status => status === 'queued' || status === 'running'
const statuses = {
  queued: '排队中', running: '正在思考', ready: '正在应用', applied: '已应用',
  pending: '请确认更改', canceled: '已取消', stale: '画布已更新，本次更改已失效', failed: '处理失败',
}
const nodeName = n => n?.title || types[n?.kind]?.name || '已删除节点'
const imageOf = n => n?.kind === 'image' && currentResult(n)?.url
const emptyDraft = { message: '', refs: [], images: [] }
const path = '/agent/sessions'
const directorTasks = [
  ['剧本转画布', '把所附剧本的开场拆成至多 6 个连续镜头，在画布新建对应的图片与视频节点并逐对连接。保持角色和场景一致，不修改已有节点。', false],
  ['镜头与运镜', '为本集开场设计统一的构图、光色与运镜方案，按镜号列出景别、运动方向、时长和提示词。仅给建议。', true],
  ['连续性与节奏', '按镜号检查本集素材绑定、角色一致性与镜头节奏，列出优先调整项。未见图片时仅依据文字和绑定分析。', true],
  ['预算建议', '根据本集缺失的画面、视频和配音，给出节省点数与完整制作两种方案。列出可用平台服务、单价、数量、总点数和预算缺口。仅作估算。', true],
]

function Director({ t, draft, update, close }) {
  const current = typeof t.project.directorMemory === 'string' ? t.project.directorMemory : ''
  const [saved, setSaved] = useState(current)
  const [memory, setMemory] = useState(current)
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState(false)
  const [error, setError] = useState('')
  const [episodeId, select] = useState(draft.episodeId || t.episode?.id)
  const episode = t.project.episodes.find(e => e.id === episodeId)
  const changed = memory !== saved
  const conflict = saved !== current && memory !== current
  async function save() {
    setSaving(true)
    setError('')
    try {
      if (memory !== current) t.patchStep({ directorMemory: memory })
      await t.flush()
      setSaved(memory)
      t.notify('项目创作记忆已保存')
    } catch (e) {
      setError(e.message)
    } finally { setSaving(false) }
  }
  function dismiss() {
    if (!saving && (!changed || confirm('放弃未保存的创作记忆？'))) close()
  }
  function prepare(message, adviceOnly) {
    if (draft.message && !confirm('替换当前输入内容？')) return
    update({ ...draft, episodeId, message, adviceOnly })
    close()
  }
  if (preview && episode) return <DirectorPreview t={t} episode={episode} close={close} back={() => setPreview(false)} />
  return <Modal title="AI 导演" close={dismiss} kind="ca-director">
    <label className="ca-line">
      <strong className="flex">附加分集</strong>
      <Select aria-label="附加分集" value={episodeId} onChange={select}
        options={t.project.episodes.map(e => [e.id, e.name])} />
    </label>
    <small>发送范围：剧本前 4000 字、前 20 镜摘要、全集节奏与平台预算。</small>
    <div className="ca-tasks">
      {directorTasks.map(([name, message, adviceOnly]) =>
        <button key={name} className="btn" disabled={!episode || saving || changed}
          onClick={() => prepare(message, adviceOnly)}>{name}</button>)}
      <button className="btn ca-scene-action" disabled={!episode?.shots.length || saving || changed || conflict}
        onClick={() => setPreview(true)}><Clapperboard size={16} />场景分镜方案</button>
    </div>
    <label className="ca-line" htmlFor="ca-memory">
      <strong className="flex">项目创作记忆</strong><small>{memory.length}/2000</small>
    </label>
    <textarea aria-label="项目创作记忆" id="ca-memory" value={memory} maxLength={2000} rows={5}
      placeholder="角色设定、镜头语言、色彩规范、创作禁忌…" disabled={saving}
      onChange={e => setMemory(e.target.value)} />
    <small>项目成员可见，随画布对话发送给所选模型。私人对话不会自动写入。</small>
    {conflict && !saving && <small className="warn">项目记忆已更新，请关闭后重新打开。</small>}
    {error && <small role="alert" className="danger">{error}</small>}
    <div className="ca-line">
      <button className="textBtn" disabled={saving || !memory} onClick={() => setMemory('')}>清空</button>
      <div className="flex" />
      <button className="primary" disabled={saving || !changed || conflict} onClick={save}>
        {saving && <LoaderCircle size={14} className="spin" />}保存记忆
      </button>
    </div>
  </Modal>
}

function AgentTurn({ t, turn, busy, nodes, jobs, onLocate, onGenerate, decide, edit }) {
  const { id, status, nodeIds = [], changes = [], generate = [] } = turn
  const targets = nodeIds.filter(key => nodes[key])
  return (
    <article className="ca-turn">
      <p className="ca-user">{turn.message}</p>
      {(!!turn.references?.length || turn.episodeId) && <div className="ca-tags">
        {turn.episodeId && <small>{turn.adviceOnly ? '只读 · ' : ''}
          {t.project.episodes.find(e => e.id === turn.episodeId)?.name || '已删除分集'}</small>}
        {turn.references.map(key => <small key={key}>
          {turn.images?.includes(key) ? '图片 · ' : '@'}{nodeName(nodes[key])}
        </small>)}
      </div>}
      <div className="ca-status">
        {progress(status) || status === 'ready' ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}
        <strong>{status === 'applied' && !changes.length ? '已回复' : statuses[status]}</strong>
        <small title={turn.model}>{turn.model}</small>
      </div>
      {turn.reply && <p>{turn.reply}</p>}
      {turn.error && <small className="danger">{turn.error}</small>}
      {changes.length > 0 && <ul className={turn.dangerous ? 'warn' : ''}>
        {changes.map((change, i) => <li key={i}>{change}</li>)}
      </ul>}
      <div className="ca-controls">
        {(status === 'pending' || status === 'ready' && !busy) && <>
          <button className="btn" disabled={busy} onClick={() => decide(turn, false)}>取消操作</button>
          <button className="primary" disabled={busy} onClick={() => decide(turn, true)}>
            <Check size={15} />确认应用
          </button>
        </>}
        {['failed', 'stale', 'canceled'].includes(status) &&
          <button className="textBtn" disabled={busy} onClick={() => edit(turn)}><Pencil size={14} />重新编辑</button>}
        {status === 'applied' && <>
          {!!targets.length && <button className="textBtn" onClick={() => onLocate(targets)}>
            <Crosshair size={15} />定位节点
          </button>}
          {t.canUndoAgent(id) && <button className="textBtn" onClick={() => t.undo()}>
            <Undo2 size={15} />撤销更改
          </button>}
        </>}
      </div>
      {status === 'applied' && generate.filter(key => nodes[key]).map(key => {
        const running = progress(jobs[key]?.status)
        return <button className="btn ca-generate" key={key} disabled={busy || running}
          onClick={() => onGenerate(key, id)}>
          <Sparkles size={14} /><span>{running ? '生成中' : '生成'} {nodeName(nodes[key])}</span>
        </button>
      })}
    </article>
  )
}

function savedRoute(key) {
  try { return JSON.parse(localStorage.getItem(key)) } catch { return null }
}

function Composer({ t, nodes, selection, draft, update, disabled, send }) {
  const key = 'canvas:' + t.user.id + ':' + t.record.id + ':agent-route'
  const [chosen, choose] = useState(() => savedRoute(key))
  const [picker, pick] = useState(null)
  const input = useRef()
  const { message, refs, images, episodeId } = draft
  const episode = episodeId && t.project.episodes.find(e => e.id === episodeId)
  const route = chosen || defaultRoute(t, 'text')
  const info = routeInfo(t, 'text', route)
  const vision = supportsVision(route.profileId, route.model, info.profile)
  const candidates = selection.filter(id => nodes[id] && !refs.includes(id))
  const matches = picker && Object.values(nodes).filter(node =>
    nodeName(node).toLowerCase().includes(picker.query.toLowerCase()) &&
    (picker.image ? imageOf(node) && !images.includes(node.id) : !refs.includes(node.id)))
  const invalid = refs.some(id => !nodes[id]) ? '引用的节点已删除'
    : episodeId && !episode ? '引用的分集已删除'
    : images.some(id => !imageOf(nodes[id])) ? '参考图已失效'
    : images.length && !vision ? '当前模型不支持图片输入'
    : refs.length > 20 ? '最多引用 20 个节点' : ''
  function include(ids, attach = false) {
    const next = [...new Set([...refs, ...ids])]
    if (next.length > 20) return t.notify('最多引用 20 个节点')
    const text = picker?.at == null ? message : message.slice(0, picker.at) + message.slice(picker.end)
    update({ ...draft, message: text, refs: next, images: attach ? [...images, ...ids] : images })
    pick(null)
    input.current.focus()
  }
  function type(e) {
    const value = e.target.value
    update({ ...draft, message: value })
    const end = e.target.selectionStart
    const match = value.slice(0, end).match(/@([^@\s]*)$/)
    pick(match ? { at: match.index, end, query: match[1] } : null)
  }
  const configured = info.available
  const canSend = !disabled && configured && !invalid && message.trim()
  const submit = () => {
    if (!canSend) return
    pick(null)
    send(route)
  }
  return (
    <div className="ca-compose">
      {picker && <div className="ca-lookup">
        <div className="ca-line">
          {picker.at != null ? <strong className="flex">引用节点</strong>
            : <input className="flex" autoFocus placeholder={picker.image ? '搜索参考图' : '搜索节点'}
              value={picker.query} onChange={e => pick({ ...picker, query: e.target.value })}
              onKeyDown={e => { if (e.key === 'Escape') pick(null) }} />}
          <Icon icon={X} name="关闭搜索" onClick={() => pick(null)} />
        </div>
        <div className="ca-list">
          {!matches.length && <small>{picker.image ? '暂无可用图片' : '未找到节点'}</small>}
          {matches.map(n => {
            const { Icon: Glyph, color } = types[n.kind]
            return <button key={n.id} onClick={() => include([n.id], picker.image)}>
              {picker.image ? <img src={imageOf(n)} alt="" loading="lazy" /> : <Glyph color={color} size={16} />}
              <span>{nodeName(n)}</span>
            </button>
          })}
        </div>
      </div>}
      <div className="ca-field">
        {(refs.length > 0 || episodeId) && <div className="ca-tags">
          {episodeId && <button aria-label="移除分集" title="移除分集"
            onClick={() => update({ ...draft, episodeId: undefined, adviceOnly: undefined })}>
            <Clapperboard size={12} /><span>{draft.adviceOnly ? '只读 · ' : ''}{episode?.name || '已删除分集'}</span>
            <X size={12} />
          </button>}
          {refs.map(id => {
            const n = nodes[id]
            return <button key={id} aria-label={'移除引用 ' + nodeName(n)}
              title={'移除引用 ' + nodeName(n)} onClick={() => update({
                ...draft, refs: refs.filter(r => r !== id), images: images.filter(r => r !== id),
              })}>
              {images.includes(id) && imageOf(n) ? <img src={imageOf(n)} alt="" /> : <AtSign size={12} />}
              <span>{nodeName(n)}</span><X size={12} />
            </button>
          })}
        </div>}
        <textarea ref={input} aria-label="画布指令" value={message} maxLength={4000} disabled={disabled}
          placeholder="描述你要创作的内容…" onChange={type}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') pick(null)
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (picker?.at == null) submit()
              else if (matches.length) include([matches[0].id])
            }
          }} />
        <div className="ca-line">
          <Icon icon={AtSign} name="引用节点" disabled={disabled} onClick={() => pick({ query: '' })} />
          <Icon icon={ImagePlus} name="添加参考图" disabled={disabled || !vision || images.length >= 5}
            title={!vision ? '当前模型不支持图片输入' : '添加参考图'} onClick={() => pick({ image: true, query: '' })} />
          <Icon icon={MousePointer2} name="引用选中节点" disabled={disabled || !candidates.length}
            onClick={() => include(candidates)} />
          <small className="flex">{message.length}/4000</small>
          <Icon icon={ArrowUp} className="ca-send" name="发送消息" disabled={!canSend} onClick={submit} />
        </div>
      </div>
      {invalid && <small className="warn">{invalid}</small>}
      <RouteSelect temporary t={t} kind="text" value={route} disabled={disabled}
        onChange={value => { choose(value); localStorage.setItem(key, JSON.stringify(value)) }} />
      {configured ? <small>{route.source === 'personal' ? '个人密钥 · 服务商计费' : '每次发送 ' + costs.text + ' 点'}
        {images.length > 0 && ' · 附带 ' + images.length + ' 张图片'}</small>
        : <button className="textBtn" onClick={() => t.open('models')}>配置模型服务</button>}
    </div>
  )
}

export default function CanvasAgent({
  t, canvas, selection, visible, onClose, onProperties, onLocate, onGenerate, jobs,
}) {
  const collection = '/projects/' + t.record.id + path
  const [sessions, list] = useState([])
  const [session, open] = useState(null)
  const [history, showHistory] = useState(false)
  const [director, showDirector] = useState(false)
  const [draft, update] = useState(emptyDraft)
  const [busy, wait] = useState(true)
  const [error, fail] = useState('')
  const thread = useRef()
  const applied = useRef(new Set())
  const submitted = useRef(null)
  const turns = session?.turns || []
  const last = turns.at(-1)
  const waiting = turns.find(turn => progress(turn.status) || ['pending','ready'].includes(turn.status))

  async function request(action) {
    wait(true)
    fail('')
    try { await action() } catch (err) { fail(err.message) } finally { wait(false) }
  }
  async function switchTo(id) {
    const next = id && await api(path + '/' + id)
    open(next || null)
    showHistory(false)
    update(emptyDraft)
  }
  async function load() {
    const all = await api(collection)
    list(all)
    await switchTo(all[0]?.id)
  }
  async function refresh(id) {
    const next = await api(path + '/' + id)
    if (submitted.current && next.turns.some(turn => turn.id === submitted.current.id)) {
      if (draft === submitted.current.draft) update(emptyDraft)
      submitted.current = null
    }
    open(next)
    list(all => [
      { id, title: next.title, updatedAt: next.turns.at(-1)?.createdAt || Date.now() },
      ...all.filter(s => s.id !== id),
    ])
  }
  async function create() {
    const next = await api(collection, 'POST', {})
    list(all => [next, ...all])
    open({ ...next, turns: [] })
    showHistory(false)
    update(emptyDraft)
    return next
  }
  function remove(id) {
    if (!confirm('删除此对话及其历史记录？此操作不可撤销。')) return
    request(async () => {
      await api(path + '/' + id, 'DELETE')
      const rest = sessions.filter(s => s.id !== id)
      list(rest)
      if (session?.id === id) await switchTo(rest[0]?.id)
    })
  }
  function send({ profileId, profileVersion, model, source }) {
    if (busy || waiting || t.readOnly) return
    request(async () => {
      await t.flush()
      const target = session || await create()
      update(draft)
      const body = {
        revision: t.currentRevision(), message: draft.message.trim(),
        episodeId: draft.episodeId, adviceOnly: draft.adviceOnly,
        nodeIds: draft.refs, imageIds: draft.images, profileId, profileVersion, model, source,
      }
      // Reuse the id on a manual retry if the original HTTP response was lost.
      const signature = JSON.stringify([target.id, body])
      const id = submitted.current?.signature === signature ? submitted.current.id : uid()
      submitted.current = { id, signature, draft }
      await api(path + '/' + target.id + '/messages', 'POST', { ...body, id })
      update(emptyDraft)
      await refresh(target.id)
    })
  }
  function decide(turn, accept) {
    request(async () => {
      if (accept) {
        const result = await t.applyAgent(turn.id)
        if (result?.status === 'applied' && turn.nodeIds?.length) onLocate(turn.nodeIds)
      } else await api('/agent/actions/' + turn.id + '/cancel', 'POST', {})
      await refresh(session.id)
    })
  }
  function edit(turn) {
    if (draft.message && !confirm('替换当前输入内容？')) return
    update({ message: turn.message, refs: turn.references || [], images: turn.images || [],
      episodeId: turn.episodeId, adviceOnly: turn.adviceOnly })
  }
  useEffect(() => { request(load) }, [collection])
  useEffect(() => {
    if (last?.source !== 'platform') return
    let active = true
    api('/me').then(user => { if (active) t.setUser(user) }).catch(() => {})
    return () => { active = false }
  }, [last?.id, last?.status])
  useEffect(() => {
    if (!visible || !session || busy || !waiting || error) return
    if (waiting.status === 'ready' && !applied.current.has(waiting.id)) {
      applied.current.add(waiting.id)
      decide(waiting, true)
      return
    }
    if (!progress(waiting.status)) return
    let stopped = false
    const timer = setTimeout(async () => {
      try {
        const next = await api(path + '/' + session.id)
        if (!stopped) open(next)
      } catch (err) {
        if (!stopped) fail(err.message)
      }
    }, 1200)
    return () => { stopped = true; clearTimeout(timer) }
  }, [visible, session, waiting, busy, error])
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
  }, [visible, session?.id, last?.id, last?.status, history])
  return (
    <aside className="canvas-agent" hidden={!visible} aria-label="画布助手">
      <header className="ca-line">
        <div className="ca-tabs">
          <button aria-pressed="true" onClick={() => showHistory(false)}><MessageCircle size={15} />对话</button>
          <button aria-pressed="false" disabled={selection.length !== 1} onClick={onProperties}>
            <SlidersHorizontal size={15} />属性
          </button>
        </div>
        <div className="flex" />
        <Icon icon={Clapperboard} name="AI 导演" active={director} disabled={busy || !!waiting || t.readOnly}
          onClick={() => { showHistory(false); showDirector(true) }} />
        <Icon icon={History} name="历史对话" active={history} disabled={busy}
          onClick={() => showHistory(!history)} />
        <Icon icon={Plus} name="新建对话" disabled={busy} onClick={() => request(create)} />
        <Icon icon={X} name="关闭助手" onClick={onClose} />
      </header>
      {director && <Director {...{ t, draft, update }} close={() => showDirector(false)} />}
      {history ? <div className="ca-history ca-list">
        <button onClick={() => showHistory(false)}><ChevronLeft size={16} />对话记录</button>
        {sessions.map(s => <div key={s.id} className="ca-line">
          <button className="flex" aria-current={session?.id === s.id} disabled={busy}
            onClick={() => request(() => switchTo(s.id))}>
            <span>{s.title || '新对话'}</span>
            <small>{new Date(s.updatedAt).toLocaleDateString()}</small>
          </button>
          <Icon icon={Trash2} name="删除对话" size={15} disabled={busy} onClick={() => remove(s.id)} />
        </div>)}
        {!sessions.length && <small>暂无对话</small>}
      </div> : <>
        <div className="ca-thread" ref={thread} role="log" aria-label="对话记录">
          {!turns.length && <div className="ca-empty"><Sparkles size={23} />
            <strong>{busy ? '正在连接…' : '画布助手'}</strong>
            {!busy && !draft.message && <div className="ca-starters">
              {['创建三个连续镜头的图片节点', '按生成顺序整理画布', '分析当前画布的构图与叙事'].map(message =>
                <button key={message} onClick={() => update({ ...draft, message })}>{message}</button>
              )}
            </div>}
          </div>}
          {turns.map(turn => <AgentTurn key={turn.id}
            {...{ t, turn, busy, nodes: canvas.nodes, jobs, onLocate, decide, edit }}
            onGenerate={(id, turnId) => request(async () => {
              await onGenerate(id, turnId)
              await refresh(session.id)
            })} />)}
        </div>
        <Composer key={session?.id} {...{ t, nodes: canvas.nodes, selection, draft, update, send }}
          disabled={busy || !!waiting || t.readOnly} />
      </>}
      {error && <div className="ca-error ca-line" role="alert">
        <small className="danger flex">{error}</small>
        <Icon icon={RotateCw} name="刷新对话" disabled={busy}
          onClick={() => request(session ? () => refresh(session.id) : load)} />
      </div>}
    </aside>
  )
}
