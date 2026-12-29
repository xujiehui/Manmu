import { useEffect, useState } from 'react'
import { providerNames } from '@manmu/core'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  RotateCcw,
  RefreshCw,
  X,
  ArrowUpRight,
  Layers,
  Image,
  AudioLines,
  Video,
  FileText,
  Film,
  ListChecks,
  Check,
  ChevronDown,
  CircleAlert,
} from 'lucide-react'
import { Select, Icon, attach, fieldKey } from './common'
import { api, kinds, uid } from './data'
import { taskName, taskTarget } from './production'
import './tasks.css'

const states = { running: '生成中', queued: '排队中', failed: '失败', canceled: '已取消', success: '已完成' }
const glyphs = {
  image: Image,
  video: Video,
  text: FileText,
  speech: AudioLines,
  'local-speech': AudioLines,
  export: Film,
}
const base = { episodeId: '', status: '', type: '', mine: '0', batchId: '', page: 1, limit: 12 }
function charge(j) {
  if (j.source === 'local') return '本地'
  if (j.source === 'personal') return '个人密钥'
  const label = { running: '预留', queued: '预留', success: '消耗', failed: '已退回', canceled: '已退回' }
  return label[j.status] + ' ' + j.cost + ' 点'
}

function lockReason(t, shot) {
  if (!shot) return '找不到原镜头'
  if (t.readOnly) return '没有镜头编辑权限'
  if (shot.locked) return '原镜头已锁定'
  if (t.remoteLock(shot.id)) return '其他成员正在编辑原镜头'
  if (t.project.reviews?.[shot.id]?.status === '已通过') return '原镜头已通过审片'
  return ''
}

export default function TaskCenter({ t }) {
  const [filters, filter] = useState({ ...base, ...t.taskScope }),
    [selected, pick] = useState(''),
    [response, set] = useState(null),
    [reload, refresh] = useState(0),
    [failure, fail] = useState(''),
    [busy, wait] = useState(false)
  const root = '/projects/' + t.record.id + '/tasks'
  const query = root + '?' + new URLSearchParams(filters)
  const data = response?.query === query ? response.data : null
  const reset = (patch) => {
    pick('')
    filter({ ...filters, page: 1, ...patch })
  }
  const update = () => refresh((n) => n + 1)
  useEffect(() => {
    let active = true,
      timer
    async function fetchPage() {
      let delay = 7000
      try {
        const result = await api(query)
        if (!active) return
        if (!result.items.length && result.page > 1) {
          filter((f) => ({ ...f, page: 1 }))
          return
        }
        if (result.items.some((j) => j.status === 'queued' || j.status === 'running')) delay = 1600
        set({ query, data: result })
        fail('')
      } catch (e) {
        if (active) fail(e.message)
      }
      if (active) timer = setTimeout(fetchPage, delay)
    }
    fetchPage()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query, reload])
  async function action(j, cmd) {
    if (busy) return
    const batch = cmd === 'batch'
    const msg = batch
      ? '仅重试该批次中由你提交的 ' +
        j.batchFailed +
        ' 项失败任务。平台预计 ' +
        j.batchCost +
        ' 点，个人密钥任务由服务商计费。'
      : '使用原服务重新提交：' + (providerNames[j.provider] || '') + ' · ' +
        (j.model || kinds[j.type]) + '，' +
        (j.source === 'personal'
          ? '个人密钥，供应商计费'
          : j.source === 'platform'
            ? j.cost + ' 点'
            : '本地') +
        '。'
    if (cmd !== 'cancel' && !confirm(msg)) return
    try {
      wait(true)
      if (batch) {
        const result = await api(root + '/retry-failed', 'POST', { batchId: j.batchId, requestId: uid() })
        t.notify('已重新提交 ' + result.count + ' 项任务')
      } else await api('/jobs/' + j.id + '/' + cmd, 'POST')
      update()
      await t.updateJobs()
      t.setUser(await api('/me'))
    } catch (e) {
      t.notify(e)
    } finally {
      wait(false)
    }
  }
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1
  const apply = async (j, episode, shot) => {
    if (busy) return
    const key = fieldKey(j.type)
    if (shot[key] && !confirm('使用这份素材替换当前镜头版本？原版本将保留。')) return
    try {
      wait(true)
      const fields = attach(shot, key, j.result.url, j.result.audioMeta)
      t.change(shot.id, fields, episode.id)
      await t.flush()
      t.go(key === 'audio' ? 'audio' : 'board', shot.id, episode.id)
      t.notify('已应用到 ' + episode.name)
    } catch (e) {
      t.notify(e)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="tc">
      <div className="tc-filters">
        <Select
          aria-label="按剧集筛选"
          value={filters.episodeId}
          onChange={(episodeId) => reset({ episodeId })}
          options={[['', '全部剧集'], ...t.project.episodes.map((e) => [e.id, e.name])]}
        />
        <Select
          aria-label="按任务类型筛选"
          value={filters.type}
          onChange={(type) => reset({ type })}
          options={[['', '全部类型'], ...Object.entries(kinds)]}
        />
        <Select
          aria-label="按状态筛选"
          value={filters.status}
          onChange={(status) => reset({ status })}
          options={[
            ['', '全部状态'],
            ['active', '进行中'],
            ['failed', '失败'],
            ['success', '已完成'],
            ['canceled', '已取消'],
          ]}
        />
        <Select
          aria-label="按成员筛选"
          value={filters.mine}
          onChange={(mine) => reset({ mine })}
          options={[
            ['0', '团队任务'],
            ['1', '仅我的'],
          ]}
        />
      </div>
      <div className="tc-info">
        {filters.batchId && (
          <button className="textBtn" onClick={() => reset({ batchId: '' })}>
            批次 {filters.batchId.slice(0, 6)}
            <X size={12} />
          </button>
        )}
        {data && (
          <small role="status">
            共 {data.total} 项{!!data.failed && <span className="danger"> · {data.failed} 项失败</span>}
          </small>
        )}
        <span className="spacer" />
        <button
          className="textBtn"
          onClick={() => {
            pick('')
            filter(base)
          }}
        >
          重置
        </button>
        <Icon name="刷新任务" icon={RefreshCw} onClick={update} />
      </div>
      {failure && (
        <div className="row warn" role="alert">
          {failure}
          <button className="btn" onClick={update}>
            重试
          </button>
        </div>
      )}
      {!data && !failure && <p className="muted" role="status">正在读取任务…</p>}
      {data?.items.length === 0 && (
        <div className="empty">
          <ListChecks size={26} />
          暂无符合条件的任务
        </div>
      )}
      {data?.items.map((j) => {
        const own = j.userId === t.user.id
        const { episode, shot } = taskTarget(t.project, j)
        const result = j.result
        const Glyph = glyphs[j.type] || FileText
        const expanded = selected === j.id
        const charging = j.status === 'running' || j.status === 'queued'
        const material = j.status === 'success' && result?.url && j.type !== 'export'
        const applied = material && shot?.[fieldKey(j.type)] === result.url
        const unavailable = material && !applied && lockReason(t, shot)
        const state = !material ? states[j.status] : applied ? '已应用' : '已生成'
        const member = j.username?.startsWith('访客-') ? '访客' : j.username
        return (
          <div className={'taskLine' + (expanded ? ' expanded' : '')} key={j.id}>
            <div className="row">
              <Glyph size={18} className="tc-kind" />
              <button
                className="tc-primary"
                onClick={() => pick(expanded ? '' : j.id)}
                aria-expanded={expanded}
              >
                <b title={j.label}>{j.label || kinds[j.type]}</b>
                <small className="tc-meta">
                  <span>{episode?.name || '项目任务'} · {own ? '我' : member || '访客'}</span>
                  <span>{charge(j)}</span>
                </small>
              </button>
              <small className={'tc-state ' + (material && !applied ? 'generated' : j.status)}>
                {state}
                {j.status === 'running' ? ' ' + j.progress + '%' : ''}
              </small>
              {own && j.status === 'queued' && (
                <Icon name="取消任务" disabled={busy} icon={X} onClick={() => action(j, 'cancel')} />
              )}
              {own && !t.readOnly && ['failed', 'canceled'].includes(j.status) && (
                <Icon name="重试" disabled={busy} icon={RotateCcw} onClick={() => action(j, 'retry')} />
              )}
              {result?.url && (
                <a className="ico" download={taskName(j)} title="下载结果" aria-label="下载结果" href={result.url}>
                  <Download size={18} />
                </a>
              )}
              <Icon
                name={expanded ? '收起' : '查看'}
                icon={ChevronDown}
                aria-expanded={expanded}
                onClick={() => pick(expanded ? '' : j.id)}
              />
            </div>
            {charging && <progress aria-label={state} max="100" value={j.progress} />}
            {j.error && (
              <small className="tc-failure danger">
                <CircleAlert size={14} /> {j.error}
              </small>
            )}
            {expanded && (
              <div className="tc-result">
                <small>
                  {new Date(j.createdAt).toLocaleString()} · {providerNames[j.provider] || j.provider} · {j.model || kinds[j.type]}
                  {j.profileVersion && ' · v' + j.profileVersion}
                </small>
                {result &&
                  j.type !== 'export' &&
                  (result.text ? (
                    <p>{result.text}</p>
                  ) : j.type === 'image' ? (
                    <img src={result.url} className="full" alt={j.label || '生成画面'} />
                  ) : j.type === 'video' ? (
                    <video controls className="full" src={result.url} />
                  ) : (
                    <audio controls src={result.url} />
                  ))}
                {j.type === 'export' && result?.url?.endsWith('.mp4') && (
                  <video controls className="full" src={result.url} />
                )}
                {unavailable && <small className="warn">{unavailable}，无法应用结果</small>}
                <div className="row wrap">
                  {j.canvasNodeId && t.project.canvas?.nodes[j.canvasNodeId] && (
                    <button className="btn" onClick={() => t.locateNode(j.canvasNodeId)}>
                      <ArrowUpRight size={14} />定位画布节点
                    </button>
                  )}
                  {shot && (
                    <button
                      className="btn"
                      onClick={() => t.go(j.type.endsWith('speech') ? 'audio' : 'board', shot.id, episode.id)}
                    >
                      <ArrowUpRight size={14} />
                      定位原镜头
                    </button>
                  )}
                  {shot && material && !applied && (
                    <button
                      className="primary"
                      disabled={!!unavailable || busy}
                      onClick={() => apply(j, episode, shot)}
                    >
                      <Check size={15} />
                      应用到原镜头
                    </button>
                  )}
                  {j.batchId && (
                    <button className="btn" onClick={() => reset({ ...base, batchId: j.batchId })}>
                      <Layers size={15} />
                      同批任务
                    </button>
                  )}
                  {own && j.batchFailed > 0 && !t.readOnly && (
                    <button className="btn" disabled={busy} onClick={() => action(j, 'batch')}>
                      <RotateCcw size={14} />
                      重试本批失败项 ({j.batchFailed})
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      })}
      {pages > 1 && (
        <div className="tc-nav">
          <Icon
            name="上一页"
            icon={ChevronLeft}
            disabled={filters.page <= 1}
            onClick={() => reset({ page: filters.page - 1 })}
          />
          <span>
            {filters.page} / {pages}
          </span>
          <Icon
            name="下一页"
            icon={ChevronRight}
            disabled={filters.page >= pages}
            onClick={() => reset({ page: filters.page + 1 })}
          />
        </div>
      )}
    </div>
  )
}
