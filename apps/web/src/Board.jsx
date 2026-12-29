import { reviewStatus } from '@manmu/core/review'
import { isLocalVoice } from '@manmu/core'
import { useRoute, RouteSelect, routeInfo } from './Routes'
import {
  projectVoice as voiceOf,
  audioStatus,
  confirmAudio,
  audioBounds,
  audioOverflows,
  fitAudio,
  trimAudio,
} from '@manmu/core/audio'
import { voiceOptions, voiceProblem } from './voices'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import {
  LayoutGrid,
  Scan,
  PanelRightOpen,
  CircleAlert,
  CircleCheck,
  Clock3,
  Rows3,
  Plus,
  Ellipsis,
  Video,
  Sparkles,
  LockKeyhole,
  LockKeyholeOpen,
  Upload,
  Check,
  Copy,
  Trash2,
  Filter,
  Image as Picture,
  AudioLines,
  Play,
  Maximize,
  SkipBack,
  SkipForward,
  ArrowUp,
  ArrowDown,
  History,
  LoaderCircle,
  MessageSquare,
  Box,
  Mic,
  Clapperboard,
  WandSparkles,
  Undo2,
  Redo2,
  Coins,
  Layers,
  X,
} from 'lucide-react'
import {
  api,
  uid,
  pad,
  stamp,
  seconds,
  blankShot,
  costs,
  linkedAssets,
  snapshotAssets,
} from './data'
import { Icon, Select, Thumb, Modal, attach, fieldKey } from './common'

function Strip({ shots, visible, selected, select, preview, cut }) {
  const idx = shots.indexOf(selected)
  const track = useRef()
  useEffect(() => {
    track.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected?.id])
  return (
    <div className="shotStrip">
      <div className="transport">
        <Icon name="上一镜" icon={SkipBack} disabled={idx === 0} onClick={() => select(shots[idx - 1])} />
        <button title="从当前镜头播放" onClick={preview}>
          <Play fill="currentColor" size={18} />
        </button>
        <Icon
          name="下一镜"
          icon={SkipForward}
          disabled={idx === shots.length - 1}
          onClick={() => select(shots[idx + 1])}
        />
        <div className="timecode">
          {stamp(seconds(shots.slice(0, idx)))} <span>/ {stamp(seconds(shots))}</span>
        </div>
      </div>
      <div className="thumbtrack" ref={track}>
        {shots.map((s, i) => (
          <button
            title={'镜头 ' + pad(i + 1)}
            key={s.id}
            onClick={() => select(s)}
            className={s === selected ? 'on' : visible.has(s.id) ? '' : 'dimmed'}
            aria-current={s === selected || undefined}
          >
            <Thumb shot={s} />
            <small>{pad(i + 1)}</small>
          </button>
        ))}
      </div>
      <Icon name="时间线剪辑" icon={Clapperboard} onClick={cut} />
    </div>
  )
}

function request(p, s, i, type) {
  const voice = voiceOf(p, s)
  if (type === 'audio') type = isLocalVoice(voice) ? 'local-speech' : 'speech'
  const asset = linkedAssets(p, s)
  const speech = type.endsWith('speech')
  const description = type === 'video' ? s.action || s.description : s.description
  const prompt = speech
    ? s.dialogue
    : [
        description,
        p.style,
        s.framing,
        s.motion,
        ...asset.map((a) => a.name + '：' + a.description),
        '不加文字、水印与对白框。',
      ].join('，')
  const ref = type === 'video' ? s.image : asset.find((a) => a.url)?.url
  return {
    type,
    shotId: s.id,
    label:
      '镜头 ' +
      pad(i + 1) +
      ' · ' +
      { image: '画面', video: '视频', speech: '配音', 'local-speech': '本地配音' }[type],
    input: {
      voice,
      speaker: s.speaker || '',
      speed: s.speed || 1,
      prompt,
      ratio: p.ratio,
      reference: ref,
      duration: s.duration,
      references:
        type === 'image'
          ? asset
              .map((a) => a.url)
              .filter(Boolean)
              .slice(0, 5)
          : undefined,
    },
  }
}

function BatchQuote({ t, targets, type, busy, start }) {
  const [balance, read] = useState(null)
  const [problem, setProblem] = useState('')
  const [attempt, retry] = useState(0)
  const kind = type === 'audio' ? 'speech' : type
  const selection = useRoute(t, kind, t.episode.id)
  const personal = selection.value.source === 'personal'
  const local =
    type === 'audio'
      ? targets.filter((s) => request(t.project, s, 0, type).type === 'local-speech').length
      : 0
  const invalid = type === 'audio' && targets.filter((s) =>
    voiceProblem(t.capabilities, voiceOf(t.project, s), selection.value)).length
  const cloud = targets.length - local
  const total = personal ? 0 : cloud * costs[type === 'audio' ? 'speech' : type]
  const needsQuote = total > 0
  useEffect(() => {
    if (!needsQuote) return
    let active = true
    setProblem('')
    read(null)
    Promise.all([api('/projects/' + t.record.id + '/production'), api('/me')])
      .then(([usage, me]) => {
        if (!active) return
        t.setUser(me)
        const limit = t.project.budget
        const budget = limit ? Math.max(0, limit - usage.totals.spent - usage.totals.reserved) : Infinity
        read(Math.min(me.credits, budget))
      })
      .catch((err) => {
        if (active) setProblem(err.message)
      })
    return () => {
      active = false
    }
  }, [t.record.id, t.project.budget, needsQuote, attempt])
  const over = needsQuote && balance !== null && balance < total
  return (
    <>
      {cloud > 0 && <RouteSelect {...selection.props} disabled={busy} />}
      <div className="row wrap">
        {local > 0 && <span>本地 {local} 镜</span>}
        {invalid > 0 && <small className="warn">{invalid} 镜音色不可用，请先改选音色</small>}
        {cloud > 0 && <b>{personal ? '个人密钥 ' + cloud + ' 次' : '预计 ' + total + ' 点'}</b>}
        {needsQuote &&
          (problem ? (
            <button className="textBtn" onClick={() => retry((n) => n + 1)}>
              额度读取失败，重试
            </button>
          ) : (
            <small className={over ? 'danger' : ''}>
              {balance === null ? '核对额度中' : (over ? '可用额度不足 · ' : '当前可用 ') + balance + ' 点'}
            </small>
          ))}
      </div>
      <button
        className="primary"
        disabled={!targets.length || !!invalid || busy || over || (needsQuote && balance === null)}
        onClick={() => start(selection.value)}
      >
        <Sparkles size={17} />
        生成 {targets.length} 个镜头
      </button>
    </>
  )
}

async function uploadMaterial(t, event, id, tab) {
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  try {
    const url = await t.upload(file)
    t.change(id, (shot) =>
      attach(shot, tab, url, tab === 'audio' ? { source: 'upload', at: Date.now() } : undefined),
    )
    t.notify('素材已应用')
  } catch (e) {
    t.notify(e)
  }
}

function Inspector({ studio: t, tab, choose, setPanel, run, busy, hide }) {
  const {
    episode: { shots },
    shot: s,
    project: p,
    change,
    open,
    readOnly,
    remoteLock,
    notify,
    generate,
  } = t
  const index = shots.indexOf(s),
    update = (patch) => change(s.id, patch),
    other = remoteLock(s.id)
  const disabled = readOnly || s.locked || !!other
  const [optimizing, opt] = useState(false)
  const label = tab === 'image' ? '画面' : tab === 'video' ? '视频' : '配音',
    input = useRef()
  const req = request(p, s, index, tab)
  const selection = useRoute(t, tab === 'audio' ? 'speech' : tab, s.id)
  const writing = useRoute(t, 'text', s.id)
  const reason = tab === 'audio' && voiceProblem(t.capabilities, req.input.voice, selection.value)
  const route = req.type === 'local-speech' ? { source: 'local' } : selection.value
  const { source } = route
  const { available, provider } = routeInfo(t, req.type, route)
  const cost = source === 'platform' ? costs[req.type] : 0
  const assets = linkedAssets(p, s)
  const improve = async () => {
    if (!s.description) return notify('请先填写画面描述')
    try {
      opt(true)
      const { text } = await generate({
        type: 'text',
        route: writing.value,
        label: '优化描述',
        shotId: s.id,
        input: {
          prompt:
            '用中文为漫画分镜优化以下画面描述，保留原意，补充光影和构图，只输出一段100字以内的描述：' +
            s.description,
        },
      })
      if (confirm('用以下内容替换镜头描述？\n' + text)) update({ description: text })
    } catch (e) {
      notify(e)
    } finally {
      writing.clear()
      opt(false)
    }
  }
  return (
    <aside className="inspector">
      <div className="insHead">
        <strong>镜头 {pad(index + 1)}</strong>
        <span className="spacer" />
        <Icon
          icon={s.locked ? LockKeyhole : LockKeyholeOpen}
          name={s.locked ? '解锁镜头' : '锁定镜头'}
          active={s.locked}
          disabled={readOnly || !!other}
          onClick={() => update({ locked: !s.locked, bindings: snapshotAssets(p, s) })}
        />
        <Icon icon={History} name="历史版本" onClick={() => setPanel('versions')} />
        <Icon icon={Ellipsis} name="镜头操作" onClick={() => setPanel('actions')} />
        <Icon icon={X} name="收起属性" className="narrowOnly" onClick={hide} />
      </div>
      <div className="insTabs">
        {[
          ['image', Picture, '画面'],
          ['video', Video, '视频'],
          ['audio', Mic, '配音'],
        ].map(([k, I, n]) => (
          <button
            key={k}
            aria-pressed={k === tab}
            className={k === tab ? 'on' : ''}
            onClick={() => choose(k)}
          >
            <I size={16} />
            {n}
          </button>
        ))}
      </div>
      <fieldset disabled={disabled} className="props">
        {readOnly ? (
          <div className="hint">当前角色仅可查看镜头</div>
        ) : other ? (
          <div className="hint">{other.username} 正在编辑此镜头</div>
        ) : (
          s.locked && <div className="hint">镜头已锁定</div>
        )}
        <div className="materialSource">
          <div className="propHeader">
            <b>素材来源</b>
            {s[tab] && (
              <button className="removeMaterial" onClick={() => update(attach(s, tab, ''))}>
                移除当前{label}
              </button>
            )}
          </div>
          <div className="row">
            <button className="btn flex" onClick={() => input.current.click()}>
              <Upload size={15} />
              上传{label}
            </button>
            <button className="btn flex" onClick={() => setPanel('pick')}>
              <Layers size={15} />
              素材库
            </button>
          </div>
          <input
            type="file"
            ref={input}
            hidden
            accept={tab + '/*'}
            onChange={(e) => uploadMaterial(t, e, s.id, tab)}
          />
        </div>
        {tab !== 'audio' ? (
          <>
            <div className="propIntro">
              <div className="propHeader">
                <b>{tab === 'image' ? '画面描述' : '动作描述'}</b>
                {tab === 'image' && (
                  <button onClick={improve} disabled={optimizing}>
                    <WandSparkles size={14} />
                    {optimizing ? '优化中' : 'AI 优化'}
                  </button>
                )}
              </div>
              <textarea
                aria-label={label + '描述'}
                className="prompt"
                placeholder={tab === 'image' ? '描述画面内容与构图…' : '补充主体动作、镜头运动和节奏…'}
                value={tab === 'image' ? s.description : (s.action ?? s.description)}
                onChange={(e) => update({ [tab === 'image' ? 'description' : 'action']: e.target.value })}
              />
              {tab === 'image' && <RouteSelect {...writing.props} disabled={optimizing} />}
            </div>
            <div>
              <div className="propHeader">
                <b>{tab === 'video' ? '起始画面' : '关联资产'}</b>
              </div>
              {tab === 'video' && s.image ? (
                <img className="reference" src={s.image} />
              ) : (
                <div className="linked">
                  {assets.map((a) => (
                    <button key={a.id} onClick={() => setPanel('assets')}>
                      {a.url ? <img src={a.url} /> : <Box size={15} />}
                      <span>{a.name}</span>
                    </button>
                  ))}
                  <Icon name="关联资产" className="linkPlus" icon={Plus} onClick={() => setPanel('assets')} />
                </div>
              )}
            </div>
            <div className="paramRow">
              <label>
                景别
                <Select
                  value={s.framing}
                  onChange={(framing) => update({ framing })}
                  options={['远景', '全景', '中景', '近景', '特写']}
                />
              </label>
              <label>
                运镜
                <Select
                  value={s.motion}
                  onChange={(motion) => update({ motion })}
                  options={['固定', '推近', '拉远', '左移', '右移']}
                />
              </label>
            </div>
          </>
        ) : (
          <>
            <label className="propIntro">
              说话人
              <input
                list="speakers"
                value={s.speaker || ''}
                onChange={(e) => update({ speaker: e.target.value, voice: '' })}
              />
              <datalist id="speakers">
                <option>旁白</option>
                {p.assets
                  .filter((a) => a.type === '角色')
                  .map((a) => (
                    <option key={a.id}>{a.name}</option>
                  ))}
              </datalist>
            </label>
            <label className="propIntro">
              台词与字幕
              <textarea
                className="prompt"
                value={s.dialogue || ''}
                onChange={(e) => update({ dialogue: e.target.value })}
              />
            </label>
            <div className="propIntro">
              云端配音模型
              <RouteSelect {...selection.props} disabled={busy} />
            </div>
            <label>
              音色
              <Select
                options={voiceOptions(t.capabilities, req.input.voice, selection.value)}
                value={req.input.voice}
                onChange={(voice) => update({ voice })}
              />
            </label>
            <label>
              {reason && <small className="warn">{reason}</small>}
              语速 · {s.speed || 1}x
              <input
                type="range"
                min=".5"
                max="2"
                step=".1"
                value={s.speed || 1}
                onChange={(e) => update({ speed: +e.target.value })}
              />
            </label>
            {s.audio && (
              <AudioPreview key={s.id + s.audio} voice={req.input.voice} shot={s} update={update} />
            )}
          </>
        )}
        <div>
          <div className="propHeader">
            <b>镜头时长</b>
            <div className="seconds">
              <input
                aria-label="镜头秒数"
                type="number"
                min=".5"
                max="300"
                step=".5"
                value={s.duration}
                onChange={(e) => update({ duration: Math.max(0.5, Math.min(300, +e.target.value)) })}
              />
              s
            </div>
          </div>
          <input
            aria-label="镜头时长"
            className="duration"
            type="range"
            min="0.5"
            max={Math.max(s.duration, 12)}
            step=".5"
            value={s.duration}
            onChange={(e) => update({ duration: +e.target.value })}
            style={{ '--filled': ((s.duration - 0.5) / (Math.max(s.duration, 12) - 0.5)) * 100 + '%' }}
          />
        </div>
      </fieldset>
      <div className="genFooter">
        {tab !== 'audio' && <RouteSelect {...selection.props} disabled={disabled || busy} />}
        {source === 'local' && <small>本地配音 · 不消耗额度</small>}
        <button
          className="primary"
          disabled={disabled || busy || !!reason}
          onClick={() => available ? run([s], tab, selection.value).finally(selection.clear) : open('models')}
        >
          {busy ? <LoaderCircle size={17} className="spin" /> : <Sparkles size={17} />}{' '}
          {busy ? '生成中' : available ? '生成' + label :
            provider.length > 10 ? '配置模型服务' : '配置 ' + provider + ' 服务'}
          {available && !!cost && (
            <span>
              <Coins size={14} />
              {cost} 点
            </span>
          )}
        </button>
      </div>
    </aside>
  )
}

function AudioTake({ url, meta }) {
  const recorded = meta?.confirmed || meta
  return (
    <div className="audioTake">
      <audio src={url} preload="metadata" controls />
      {recorded?.dialogue != null ? (
        <>
          <small>
            {recorded.source === 'confirmed' ? '已核对' : recorded.model || '生成录音'} ·{' '}
            {recorded.speaker || '旁白'} · {recorded.voice} · {recorded.speed}x
          </small>
          <span>{recorded.dialogue || '无台词'}</span>
        </>
      ) : (
        <small>录音内容待核对</small>
      )}
    </div>
  )
}

function AudioPreview({ shot, update, voice }) {
  const [length, set] = useState(0)
  const status = audioStatus(shot, voice)
  const bounds = length && audioBounds(shot, length)
  return (
    <div className="stack">
      <audio controls src={shot.audio} onLoadedMetadata={(e) => set(e.target.duration)} />
      {['stale', 'unverified'].includes(status) && (
        <div>
          <small className="warn">{status === 'stale' ? '台词或配音设置已修改' : '录音内容待核对'}</small>
          <button
            className="textBtn"
            disabled={!length}
            onClick={() => update(confirmAudio(shot, voice, length))}
          >
            已试听，确认匹配
          </button>
        </div>
      )}
      {bounds && audioOverflows(bounds.duration, shot.duration) ? (
        <div className="row wrap">
          <small className="warn">配音 {bounds.duration.toFixed(3)} 秒，超出镜头</small>
          <button
            className="textBtn"
            disabled={bounds.duration > 300}
            onClick={() => update(fitAudio(shot, length))}
          >
            延长镜头
          </button>
          <button
            className="textBtn"
            onClick={() => {
              if (confirm('只保留镜头时长内的配音？原始文件仍会保留。')) update(trimAudio(shot, length))
            }}
          >
            裁短配音
          </button>
        </div>
      ) : null}
    </div>
  )
}

function FocusStage({ shot, index, ratio, review, openPanel }) {
  const [original, setOriginal] = useState(false)
  const hasMedia = shot.image || shot.video
  return (
    <section className="focusStage" aria-label={'镜头 ' + pad(index + 1)}>
      <div className="stageControls">
        <strong>镜头 {pad(index + 1)}</strong>
        <small>{shot.duration.toFixed(1)}s</small>
        <span className="spacer" />
        {hasMedia && (
          <div className="frameToggle">
            <button aria-pressed={!original} onClick={() => setOriginal(false)}>
              成片 {ratio}
            </button>
            <button aria-pressed={original} onClick={() => setOriginal(true)}>
              原素材
            </button>
          </div>
        )}
        {openPanel && (
          <Icon className="narrowOnly" icon={PanelRightOpen} name="镜头属性" onClick={openPanel} />
        )}
      </div>
      <div className="stageCanvas">
        <div className={original ? 'sourceFrame' : 'projectFrame'}>
          {shot.video ? (
            <video src={shot.video} controls playsInline />
          ) : shot.image ? (
            <img alt={'镜头 ' + pad(index + 1)} src={shot.image} />
          ) : (
            <span className="empty">
              <Picture size={28} />
              缺少画面
            </span>
          )}
        </div>
      </div>
      {review && shot.audio && <audio controls src={shot.audio} />}
      {(shot.dialogue || shot.description) && (
        <p>{shot.dialogue ? (shot.speaker || '旁白') + '：' + shot.dialogue : shot.description}</p>
      )}
    </section>
  )
}

function ShotState({ shot, project, job, status, locked, review }) {
  const audio = shot.audio && audioStatus(shot, voiceOf(project, shot))
  let state
  if (job?.status === 'failed' && !shot[fieldKey(job.type)]) state = [CircleAlert, '生成失败', 'danger']
  else if (status === '待修改' || status === '待复核') state = [CircleAlert, status, 'warn']
  else if (['stale', 'unverified'].includes(audio)) state = [AudioLines, '配音待核对', 'warn']
  else if (job?.status === 'running') state = [LoaderCircle, job.progress + '%', 'running']
  else if (job?.status === 'queued') state = [Clock3, '排队中', 'running']
  else if (locked) state = [LockKeyhole, '已锁定', 'muted']
  else if (status === '已通过') state = [CircleCheck, status, 'mint']
  else if (review || status === '待审核') state = [Clock3, status || '待制作', 'muted']
  else if (shot.audio) state = [AudioLines, '已配音', 'mint']
  if (!state) return null
  const [I, label, tone] = state
  return (
    <span className={'shotState ' + tone} title={label}>
      <I className={I === LoaderCircle ? 'spin' : ''} size={14} />
      <span>{label}</span>
    </span>
  )
}

export default function Board({ studio: t }) {
  const {
    project: p,
    episode: e,
    shot,
    go,
    patchEpisode,
    change,
    readOnly,
    page,
    open,
    notify,
    remoteLock,
    jobs,
  } = t
  const shots = e.shots,
    idx = shots.indexOf(shot),
    audio = page === 'audio',
    review = page === 'review'
  const [tab, choose] = useState(audio ? 'audio' : 'image'),
    [panel, setPanel] = useState(''),
    [narrow, show] = useState(null)
  const [view, setView] = useState(review ? 'focus' : audio ? 'rows' : 'grid'),
    [filter, setFilter] = useState('全部'),
    [checked, check] = useState([])
  const [batchScope, setBatchScope] = useState('全部')
  const rows = view === 'rows'
  const boardScroll = useRef()
  const imageUpload = useRef()
  const uploadId = useRef()
  const positions = useRef({})
  const previousView = useRef('grid')
  const lastShotId = useRef(shot?.id)
  const switchView = (next) => {
    if (next === view) return
    if (view !== 'focus') previousView.current = view
    if (boardScroll.current)
      positions.current[view] = { top: boardScroll.current.scrollTop, id: shot?.id, filter }
    setView(next)
  }
  useEffect(() => {
    function escape(event) {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]') || event.isComposing) return
      if (narrow && window.matchMedia('(max-width: 899px)').matches) show(false)
      else if (view === 'focus') switchView(previousView.current)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [narrow, view])
  useLayoutEffect(() => {
    const scroll = boardScroll.current
    if (!scroll) return
    const saved = positions.current[view]
    delete positions.current[view]
    if (saved && saved.id === shot?.id && saved.filter === filter) scroll.scrollTop = saved.top
    else scroll.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  }, [view, shot?.id, filter])
  const [batchType, batch] = useState(audio ? 'audio' : 'image'),
    [range, scope] = useState('缺失')
  const [drag, dragging] = useState(null),
    [busy, wait] = useState(false),
    [focus, zoom] = useState(null)
  const vis = shots.filter(
    (s) =>
      filter === '全部' ||
      (filter === '缺少画面' && !s.image && !s.video) ||
      (filter === '未配音' && !s.audio && s.dialogue) ||
      (filter === '已锁定' && s.locked) ||
      (filter === '我的任务' && s.assignee === t.user.id) ||
      (['待审核', '待复核', '待修改'].includes(filter) && reviewStatus(p, e, s) === filter),
  )
  const select = (s, edit = false) => {
    if (!visible.has(s.id)) setFilter('全部')
    go(page, s.id)
    if (edit) show(true)
  }
  const visible = new Set(vis.map((s) => s.id))
  const [w, h] = p.ratio.split(':').map(Number)
  const layout = { '--frame': w + '/' + h, '--ratio': w / h }
  const current = visible.has(shot?.id) ? shot : vis[0]
  useLayoutEffect(() => {
    // A jump from preflight or the task center must win over a previous filter.
    const jumped = lastShotId.current !== shot?.id
    lastShotId.current = shot?.id
    if (jumped && shot && !visible.has(shot.id)) setFilter('全部')
    else if (current && current !== shot) go(page, current.id)
  }, [current?.id, shot?.id])
  const latestJob = new Map()
  for (const job of jobs) {
    if (job.shotId && job.type !== 'text' && !latestJob.has(job.shotId)) latestJob.set(job.shotId, job)
  }
  const closed = (s) => readOnly || s.locked || !!remoteLock(s.id)
  const move = (from, to) => {
    if (readOnly || from == null || to < 0 || to >= shots.length || closed(shots[from])) return
    const list = shots.slice()
    list.splice(to, 0, list.splice(from, 1)[0])
    patchEpisode({ shots: list })
  }
  const insert = (copy = false) => {
    const s = copy
      ? { ...shot, id: uid(), locked: false }
      : { ...blankShot(), scene: shot?.scene || '场景 1' }
    const list = shots.slice()
    list.splice(copy ? idx + 1 : list.length, 0, s)
    patchEpisode({ shots: list })
    select(s, true)
    setPanel('')
    setFilter('全部')
    requestAnimationFrame(() => document.getElementById(s.id)?.scrollIntoView({ block: 'nearest' }))
  }
  function remove() {
    if (!confirm('删除镜头 ' + pad(idx + 1) + '？')) return
    patchEpisode({ shots: shots.filter((s) => s !== shot) })
    setPanel('')
    show(false)
  }
  const run = async (list, key, selected) => {
    if (!list.length) return
    if (key === 'audio') {
      const reason = list.map((s) => voiceProblem(t.capabilities, voiceOf(p, s), selected)).find(Boolean)
      if (reason) return notify(reason)
    }
    const reqs = list.map((s) => request(p, s, shots.indexOf(s), key))
    if (
      reqs.some((r) => !r.input.prompt?.trim()) ||
      (key === 'image' && list.some((s) => !s.description?.trim()))
    )
      return notify('请先填写画面描述或台词')
    try {
      const sources = {}
      for (const type of new Set(reqs.map((r) => r.type))) {
        const inputs = reqs.filter((r) => r.type === type).map(r => r.input)
        sources[type] = t.authorize(type, inputs.length, selected, inputs)
      }
      wait(true)
      setPanel('')
      const batchId = reqs.length > 1 ? uid() : undefined
      const promises = reqs.map((r, i) =>
        t.generate({ ...r, batchId }, sources[r.type]).then(({ url, audioMeta }) => {
          // A late result must not replace a newer edit. It remains in the task center.
          change(r.shotId, (current) =>
            current.locked ||
            current[key] !== list[i][key] ||
            current.dialogue !== list[i].dialogue ||
            (key === 'audio' &&
              (current.speaker !== list[i].speaker ||
                voiceOf(t.currentProject(), current) !== r.input.voice ||
                (current.speed || 1) !== r.input.speed)) ||
            current.description !== list[i].description
              ? {}
              : attach(current, key, url, audioMeta),
          )
        }),
      )
      const results = await Promise.allSettled(promises)
      const failed = results.filter((r) => r.status === 'rejected')
      notify(
        failed.length ? failed.length + ' 项失败：' + failed[0].reason.message : '生成完成，已保存至任务中心',
      )
    } catch (err) {
      notify(err)
    } finally {
      wait(false)
    }
  }
  const candidates = batchScope === '筛选' ? vis : shots
  const scopeShots = batchScope === '自选' ? shots.filter((s) => checked.includes(s.id)) : candidates
  const targets = scopeShots.filter(
    (s) => !closed(s) && (range === '全部' || !s[batchType]) && (batchType !== 'audio' || s.dialogue?.trim()),
  )
  const panelNames = {
    actions: '镜头 ' + pad(idx + 1) + ' · 操作',
    assets: '关联资产',
    versions: '历史版本',
    batch: '批量生成',
    pick: '选择素材',
    filter: '筛选分镜',
    larger: '查看画面',
  }
  const media = p.assets.filter((a) =>
    panel === 'assets'
      ? ['角色', '场景', '道具'].includes(a.type)
      : a.url &&
        (tab === 'audio'
          ? a.type === '音频'
          : tab === 'video'
            ? a.type === '视频'
            : !['音频', '视频'].includes(a.type)),
  )
  const versions = [
    ...new Set(
      [
        shot?.[tab],
        ...(shot?.[tab + 'Versions'] || []),
        ...jobs.filter((j) => j.shotId === shot?.id && fieldKey(j.type) === tab).map((j) => j.result?.url),
      ].filter(Boolean),
    ),
  ]
  return (
    <div
      className={'production ' + (narrow ? 'showPanel' : narrow === false ? 'hidePanel' : '')}
      data-ratio={p.ratio}
      style={layout}
    >
      <div className="board">
        <input
          hidden
          type="file"
          accept="image/png,image/jpeg,image/webp"
          ref={imageUpload}
          onChange={(e) => uploadMaterial(t, e, uploadId.current, 'image')}
        />
        <div className="bar">
          <h2>{audio ? '角色配音' : review ? '审片与批注' : '分镜工作台'}</h2>
          <span className="count">{shots.length} 镜</span>
          <span className="ratioLabel">{p.ratio}</span>
          <div className="seg">
            {[
              ['grid', '故事板', LayoutGrid],
              ['rows', '分镜表', Rows3],
              ['focus', '单镜精修', Scan],
            ].map(([key, title, icon]) => (
              <Icon
                key={key}
                name={title}
                active={view === key}
                aria-pressed={view === key}
                icon={icon}
                onClick={() => switchView(key)}
              />
            ))}
          </div>
          <Icon name="筛选" active={filter !== '全部'} icon={Filter} onClick={() => setPanel('filter')} />
          <span className="spacer" />
          {!readOnly && (
            <>
              <div className="historyTools">
                <Icon name="撤销" icon={Undo2} disabled={!t.hist.past.length} onClick={() => t.undo()} />
                <Icon
                  name="重做"
                  icon={Redo2}
                  disabled={!t.hist.future.length}
                  onClick={() => t.undo(true)}
                />
              </div>
              <button className="btn" title="添加镜头" onClick={() => insert()}>
                <Plus size={16} />
                <span>添加镜头</span>
              </button>
              <button
                className="btn mint"
                title="批量生成"
                onClick={() => {
                  batch(tab)
                  check([])
                  setBatchScope(filter === '全部' ? '全部' : '筛选')
                  scope('缺失')
                  setPanel('batch')
                }}
                disabled={!shots.length || busy}
              >
                <Sparkles size={16} />
                <span>批量生成</span>
              </button>
            </>
          )}
        </div>
        {filter !== '全部' && (
          <div className="filterRow">
            <button onClick={() => setFilter('全部')}>
              {filter} {vis.length}/{shots.length}
              <X size={14} />
            </button>
          </div>
        )}
        {view === 'focus' && current ? (
          <FocusStage
            key={current.id}
            shot={current}
            index={shots.indexOf(current)}
            ratio={p.ratio}
            review={review}
            openPanel={() => show(true)}
          />
        ) : (
          <div className="boardScroll" ref={boardScroll}>
            {!vis.length ? (
              <div className="empty">
                <Clapperboard size={34} />
                {shots.length ? '暂无符合条件的镜头' : '本集暂无分镜'}
                <button className="btn" onClick={() => (shots.length ? setFilter('全部') : go('script'))}>
                  {shots.length ? '清除筛选' : '前往剧本'}
                </button>
              </div>
            ) : (
              <div className={'tiles ' + (rows ? 'asRows' : '')}>
                {vis.map((s) => {
                  const i = shots.indexOf(s),
                    selected = s === shot,
                    locked = s.locked || remoteLock(s.id)
                  const job = latestJob.get(s.id)
                  const status = reviewStatus(p, e, s)
                  return (
                    <article
                      key={s.id}
                      tabIndex="0"
                      aria-label={'镜头 ' + pad(i + 1)}
                      id={s.id}
                      draggable={!closed(s)}
                      onDragStart={(ev) => {
                        dragging(i)
                        ev.dataTransfer.setData('text/plain', s.id)
                      }}
                      onDragOver={(ev) => ev.preventDefault()}
                      onDragEnd={() => dragging(null)}
                      onDrop={() => move(drag, i)}
                      onKeyDown={(ev) => {
                        if (ev.target === ev.currentTarget && ev.key === 'Enter') select(s, true)
                      }}
                      className={'tile ' + (selected ? 'selected ' : '') + (drag === i ? 'dragging' : '')}
                      onClick={() => select(s, true)}
                      onDoubleClick={(event) => {
                        if (!event.target.closest('button, audio')) switchView('focus')
                      }}
                    >
                      <div className="still">
                        <Thumb shot={s} />
                        {!s.image &&
                          !s.video &&
                          (closed(s) || review || audio ? (
                            <Picture size={28} />
                          ) : (
                            <div className="emptyMedia">
                              <Icon
                                name="上传画面"
                                icon={Upload}
                                onClick={(ev) => {
                                  ev.stopPropagation()
                                  select(s, true)
                                  choose('image')
                                  uploadId.current = s.id
                                  imageUpload.current.click()
                                }}
                              />
                              <Icon
                                name="素材库"
                                icon={Layers}
                                onClick={(ev) => {
                                  ev.stopPropagation()
                                  select(s)
                                  choose('image')
                                  setPanel('pick')
                                }}
                              />
                            </div>
                          ))}
                        <span className="shotNo">{pad(i + 1)}</span>
                        <div className="durationTag">
                          {s.video ? <Video size={13} /> : null}
                          {Number(s.duration).toFixed(1)}s
                        </div>
                        {(s.image || s.video) && (
                          <Icon
                            className="enlarge"
                            name="放大预览"
                            icon={Maximize}
                            onClick={(ev) => {
                              ev.stopPropagation()
                              zoom(s)
                              setPanel('larger')
                            }}
                          />
                        )}
                      </div>
                      <div className="caption">
                        <div className="tileInfo">
                          {audio ? (
                            <strong>{s.speaker || '旁白'}</strong>
                          ) : (
                            <>
                              <span>{s.framing}</span>
                              <em />
                              <span>{s.motion}</span>
                            </>
                          )}
                          <span className="spacer" />
                          <ShotState
                            shot={s}
                            project={p}
                            job={job}
                            status={status}
                            locked={locked}
                            review={review}
                          />
                          {!readOnly && (
                            <Icon
                              name="更多操作"
                              icon={Ellipsis}
                              onClick={(ev) => {
                                ev.stopPropagation()
                                select(s)
                                setPanel('actions')
                              }}
                            />
                          )}
                        </div>
                        <div className="summary" title={s.description}>
                          {audio ? s.dialogue || '暂无台词' : s.description || '尚未填写画面描述'}
                        </div>
                        {rows && !audio && (
                          <div className="line">
                            {s.speaker}：{s.dialogue || '无台词'}
                          </div>
                        )}
                        {audio && s.audio && <audio controls src={s.audio} />}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </div>
        )}
        {!!shots.length && (
          <Strip
            shots={shots}
            visible={visible}
            selected={shot}
            select={(s) => select(s)}
            preview={() => open('preview')}
            cut={() => go('cut')}
          />
        )}
      </div>
      {shot &&
        vis.length > 0 &&
        (review ? (
          <Review key={shot.id} t={t} hide={() => show(false)} />
        ) : (
          <Inspector
            studio={t}
            tab={tab}
            choose={choose}
            setPanel={setPanel}
            run={run}
            busy={busy}
            hide={() => show(false)}
          />
        ))}
      {panel && (
        <Modal width={panel === 'larger' ? 940 : 460} title={panelNames[panel]} close={() => setPanel('')}>
          {panel === 'filter' && (
            <div className="stack">
              {['全部', '缺少画面', '未配音', '已锁定', '我的任务', '待审核', '待复核', '待修改'].map((f) => (
                <button
                  key={f}
                  className="btn"
                  onClick={() => {
                    setFilter(f)
                    setPanel('')
                  }}
                >
                  {filter === f && <Check size={15} />}
                  {f}
                </button>
              ))}
            </div>
          )}
          {panel === 'larger' && (
            <FocusStage shot={focus} index={shots.findIndex((s) => s.id === focus.id)} ratio={p.ratio} />
          )}
          {panel === 'actions' && (
            <div className="stack">
              <label>
                所属场次
                <input
                  disabled={closed(shot)}
                  value={shot.scene || ''}
                  onChange={(ev) => change(shot.id, { scene: ev.target.value })}
                />
              </label>
              <label>
                负责人
                <Select
                  disabled={closed(shot)}
                  options={[
                    ['', '未指派'],
                    ...t.members
                      .filter((m) => ['editor', 'owner'].includes(m.role))
                      .map((m) => [m.id, m.username]),
                  ]}
                  value={shot.assignee || ''}
                  onChange={(assignee) => change(shot.id, { assignee })}
                />
              </label>
              <div className="row">
                {[-1, 1].map((n) => (
                  <button
                    className="btn flex"
                    key={n}
                    disabled={closed(shot) || !shots[idx + n]}
                    onClick={() => move(idx, idx + n)}
                  >
                    {n === 1 ? <ArrowDown size={14} /> : <ArrowUp size={14} />}
                    {n === 1 ? '后移' : '前移'}
                  </button>
                ))}
              </div>
              <button className="btn" disabled={readOnly} onClick={() => insert(true)}>
                <Copy size={15} />
                复制镜头
              </button>
              <button
                className="btn"
                disabled={readOnly || !!remoteLock(shot.id)}
                onClick={() => {
                  change(shot.id, { locked: !shot.locked, bindings: snapshotAssets(p, shot) })
                  setPanel('')
                }}
              >
                <LockKeyhole size={15} />
                {shot.locked ? '解锁' : '锁定'}镜头
              </button>
              <button
                className="btn"
                onClick={() => {
                  setPanel('')
                  go('review')
                }}
              >
                <MessageSquare size={15} />
                进入审片
              </button>
              <button className="btn danger" disabled={closed(shot)} onClick={remove}>
                <Trash2 size={15} />
                删除镜头
              </button>
            </div>
          )}
          {['assets', 'pick'].includes(panel) && (
            <div className="stack">
              {panel === 'assets' && shot.assetIds?.length > 0 && (
                <div className="row">
                  <button
                    className="btn flex"
                    onClick={() => change(shot.id, { bindings: snapshotAssets(p, shot) })}
                  >
                    固定当前参考版本
                  </button>
                  <button className="btn flex" onClick={() => change(shot.id, { bindings: {} })}>
                    跟随资产默认版本
                  </button>
                </div>
              )}
              {!media.length && (
                <button className="btn" onClick={() => go('assets')}>
                  前往资产库添加素材
                </button>
              )}
              {media.map((a) => (
                <button
                  key={a.id}
                  className="pick"
                  onClick={() => {
                    const ids = shot.assetIds || []
                    if (panel === 'pick') {
                      change(shot.id, attach(shot, tab, a.url))
                      setPanel('')
                    } else {
                      const assetIds = ids.includes(a.id) ? ids.filter((k) => k !== a.id) : [...ids, a.id]
                      change(shot.id, { assetIds, bindings: snapshotAssets(p, { ...shot, assetIds }) })
                    }
                  }}
                >
                  {a.url && !['视频', '音频'].includes(a.type) && <img src={a.url} />}
                  <span>{a.name}</span>
                  <small>
                    {a.type}
                    {panel === 'assets' && shot.bindings?.[a.id] ? ' · 已固定' : ''}
                  </small>
                  {panel === 'assets' && shot.assetIds?.includes(a.id) && <Check size={16} />}
                </button>
              ))}
              <button className="primary" onClick={() => setPanel('')}>
                完成
              </button>
            </div>
          )}
          {panel === 'versions' && (
            <div className="stack">
              {!versions.length && <p>暂无版本</p>}
              {versions.map((v, i) => (
                <div key={v} className="row">
                  {tab === 'audio' ? (
                    <AudioTake
                      url={v}
                      meta={shot.audioMeta?.[v] || jobs.find((j) => j.result?.url === v)?.result?.audioMeta}
                    />
                  ) : tab === 'video' ? (
                    <video className="ver" src={v} controls />
                  ) : (
                    <img className="ver" src={v} />
                  )}
                  <button
                    className="btn"
                    disabled={closed(shot) || v === shot[tab]}
                    onClick={() => {
                      change(
                        shot.id,
                        attach(
                          shot,
                          tab,
                          v,
                          !shot.audioMeta?.[v]
                            ? jobs.find((j) => j.result?.url === v)?.result?.audioMeta
                            : undefined,
                        ),
                      )
                      setPanel('')
                    }}
                  >
                    {v === shot[tab] ? '当前版本' : '使用此版'}
                  </button>
                </div>
              ))}
            </div>
          )}
          {panel === 'batch' && (
            <div className="stack">
              <div className="row">
                <Select
                  aria-label="生成类型"
                  options={[
                    ['image', '生成画面'],
                    ['video', '生成视频'],
                    ['audio', '生成配音'],
                  ]}
                  value={batchType}
                  onChange={batch}
                />
                <Select
                  aria-label="已有素材"
                  options={[
                    ['缺失', '仅补齐缺失'],
                    ['全部', '包含已生成'],
                  ]}
                  value={range}
                  onChange={scope}
                />
              </div>
              <div className="scopeSelector" role="group" aria-label="镜头范围">
                {[
                  ['筛选', '当前筛选'],
                  ['全部', '本集全部'],
                  ['自选', '手动选择'],
                ].map(([value, title]) => (
                  <button
                    key={value}
                    disabled={value === '筛选' && filter === '全部'}
                    aria-pressed={value === batchScope}
                    onClick={() => {
                      setBatchScope(value)
                      check([])
                    }}
                  >
                    {title}
                  </button>
                ))}
              </div>
              <div className="checkList">
                {candidates.map((s) => (
                  <button
                    key={s.id}
                    className={scopeShots.includes(s) && !closed(s) ? 'on' : ''}
                    aria-pressed={scopeShots.includes(s) && !closed(s)}
                    disabled={closed(s)}
                    onClick={() => {
                      const selected = scopeShots.map((s) => s.id)
                      setBatchScope('自选')
                      check(
                        selected.includes(s.id) ? selected.filter((id) => id !== s.id) : [...selected, s.id],
                      )
                    }}
                  >
                    {pad(shots.indexOf(s) + 1)}
                  </button>
                ))}
              </div>
              <small>
                范围 {scopeShots.length} 镜 · 跳过 {scopeShots.length - targets.length} 镜 · 实际生成{' '}
                {targets.length} 镜
              </small>
              <BatchQuote
                t={t}
                targets={targets}
                type={batchType}
                busy={busy}
                start={route => run(targets, batchType, route)}
              />
            </div>
          )}
        </Modal>
      )}
    </div>
  )
}

function Review({ t, hide }) {
  const { project: p, shot: s, episode: e, patch, user } = t
  const review = p.reviews?.[s.id] || {},
    comments = review.comments || []
  const [text, set] = useState('')
  const status = reviewStatus(p, e, s) || '待制作'
  const states = ['待制作', '制作中', '待审核']
  if (['owner', 'reviewer'].includes(t.record.role)) states.push('已通过', '待修改')
  const update = (data) => patch({ reviews: { ...p.reviews, [s.id]: { ...review, ...data } } })
  const time = stamp(seconds(e.shots.slice(0, e.shots.indexOf(s))))
  return (
    <aside className="inspector">
      <div className="insHead">
        <strong>
          {time} · 镜头 {pad(e.shots.indexOf(s) + 1)}
        </strong>
        <span className="spacer" />
        <Icon className="narrowOnly" icon={X} name="收起" onClick={hide} />
      </div>
      <div className="props">
        <label>
          审核状态
          <Select
            disabled={t.record.role === 'viewer' || t.status !== '已保存'}
            options={states.includes(status) ? states : [status, ...states]}
            value={status}
            onChange={(status) => {
              update({ status })
              t.flush().catch(t.notify)
            }}
          />
        </label>
        {status === '待复核' && <small className="warn">当前版本尚未通过，请重新核对镜头。</small>}
        {!!review.history?.length && (
          <details className="reviewLog">
            <summary>审核记录 · {review.history.length}</summary>
            {[...review.history].reverse().map((h, i) => (
              <div className="comment" key={i}>
                <strong>
                  {h.status} · v{h.revision}
                </strong>
                <small>
                  {h.author} · {new Date(h.at).toLocaleString()}
                </small>
                {h.snapshot && (
                  <>
                    {h.snapshot.video ? (
                      <video src={h.snapshot.video} preload="none" controls />
                    ) : (
                      h.snapshot.image && <img src={h.snapshot.image} alt="审核版本画面" loading="lazy" />
                    )}
                    {h.snapshot.audio && <audio src={h.snapshot.audio} preload="none" controls />}
                    <p>
                      {h.snapshot.duration} 秒 · {h.snapshot.dialogue || '无台词'}
                    </p>
                  </>
                )}
              </div>
            ))}
          </details>
        )}
        {comments.map((c) => (
          <div key={c.id} className="comment">
            <small>
              {c.author} · {c.time} · v{c.rev}
            </small>
            <p>{c.text}</p>
          </div>
        ))}
        <label>
          批注意见
          <textarea className="prompt" value={text} onChange={(ev) => set(ev.target.value)} />
        </label>
        <button
          className="primary"
          disabled={!text.trim() || t.record.role === 'viewer'}
          onClick={() => {
            update({
              comments: [
                ...comments,
                {
                  text,
                  id: uid(),
                  time,
                  author: user.guest ? '访客' : user.username,
                  rev: t.record.revision,
                },
              ],
            })
            set('')
          }}
        >
          提交批注
        </button>
      </div>
    </aside>
  )
}
