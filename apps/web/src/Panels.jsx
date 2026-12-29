import { isApproved } from '@manmu/core/review'
import { resolutions, targetRates } from '@manmu/core/post'
import { copyEpisode } from './scriptSync'
import { useEffect, useState } from 'react'
import {
  Plus,
  ArrowUp,
  ArrowDown,
  Archive,
  Trash2,
  Check,
  Copy,
  ArrowUpFromLine,
  RotateCcw,
  Clapperboard,
  ArchiveRestore,
  CircleAlert,
  TriangleAlert,
  CircleCheck,
  ArrowUpRight,
  ChevronDown,
  Search,
  RectangleVertical,
  RectangleHorizontal,
  Square,
  FolderOpen,
  Play,
  Save,
} from 'lucide-react'
import { api, clock, seconds, blankEpisode, projectData, sample } from './data'
import { Icon, Modal, Select, Thumb } from './common'
import Management from './Management'
import TaskCenter from './TaskCenter'
import Timeline from './Timeline'
import './panelDetails.css'
import Snapshots from './Snapshots'
import Rehearsal from './Rehearsal'
const titles = {
  snapshots: '项目快照',
  rehearsal: '整集预演',
  projects: '项目中心',
  new: '新建项目',
  settings: '项目设置',
  episodes: '剧集管理',
  team: '团队成员',
  account: '个人账户',
  models: '模型设置',
  admin: '运营管理',
  jobs: '任务中心',
  export: '导出作品',
  preview: '连续预览',
  conflict: '项目版本冲突',
}
const ratios = [
  ['9:16', '竖屏', RectangleVertical],
  ['16:9', '横屏', RectangleHorizontal],
  ['1:1', '方形', Square],
]
function EpisodeCover({ episode }) {
  const shot = episode.shots.find((s) => s.video || s.image)
  return (
    <span className="cover" aria-hidden="true">
      {shot ? <Thumb shot={shot} /> : <Clapperboard size={21} />}
    </span>
  )
}

function Projects({ t }) {
  const [q, find] = useState(''),
    [mode, set] = useState('active')
  useEffect(() => {
    t.flush().then(t.refresh).catch(t.notify)
  }, [])
  const filtered = t.projects
    .filter(
      (r) =>
        r.data.name.toLowerCase().includes(q.trim().toLowerCase()) &&
        (r.data.trash ? 'trash' : r.data.archive ? 'archive' : 'active') === mode,
    )
    .sort((a, b) => Number(b.id === t.record.id) - Number(a.id === t.record.id) || b.updatedAt - a.updatedAt)
  const modify = async (r, data) => {
    if (data.trash && !confirm('将「' + r.data.name + '」移至回收站？')) return
    try {
      if (r.id === t.record.id) {
        t.patch(data)
        await t.flush()
      } else await api('/projects/' + r.id, 'PUT', { data: { ...r.data, ...data }, revision: r.revision })
      await t.refresh()
    } catch (e) {
      t.notify(e)
    }
  }
  return (
    <div className="stack projectBrowser">
      <div className="projectTools">
        <div className="projectSearch">
          <Search size={16} />
          <input
            type="search"
            aria-label="搜索项目"
            placeholder="搜索项目"
            value={q}
            onChange={(e) => find(e.target.value)}
          />
        </div>
        <Select
          aria-label="项目状态"
          className="auto"
          value={mode}
          onChange={set}
          options={[
            ['active', '全部项目'],
            ['archive', '已归档'],
            ['trash', '回收站'],
          ]}
        />
        <button className="primary" onClick={() => t.open('new')}>
          <Plus size={16} />
          新建项目
        </button>
      </div>
      {filtered.map((r) => (
        <div className="projectItem" key={r.id}>
          <button
            className="projectLink"
            aria-current={r.id === t.record.id}
            onClick={() => (r.id === t.record.id ? t.close() : t.switchTo(r.id).catch(t.notify))}
          >
            <EpisodeCover episode={r.data.episodes[0]} />
            <span className="flex">
              <span className="projectTitle">
                <strong title={r.data.name}>{r.data.name}</strong>
                {r.id === t.record.id && <Check size={15} aria-label="当前项目" />}
              </span>
              <small>
                {r.data.ratio} · {r.data.episodes.length} 集
              </small>
              <small className="lastEdit">
                更新于 {new Date(r.updatedAt).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}
              </small>
            </span>
          </button>
          {r.id === t.record.id && mode === 'active' && (
            <button className="textBtn projectResume" onClick={t.close}>
              {t.readOnly ? '继续查看' : '继续创作'}
              <ArrowUpRight size={15} />
            </button>
          )}
          {['owner', 'editor'].includes(r.role) && (
            <Icon
              icon={Copy}
              name="复制项目"
              onClick={() =>
                t
                  .create({ ...r.data, trash: false, archive: false, name: r.data.name + ' · 副本' }, r.id)
                  .catch(t.notify)
              }
            />
          )}
          {r.role === 'owner' && (
            <>
              {mode === 'active' ? (
                <>
                  <Icon icon={Archive} name="归档" onClick={() => modify(r, { archive: true })} />
                  <Icon
                    className="dangerAction"
                    icon={Trash2}
                    name="移至回收站"
                    onClick={() => modify(r, { trash: true })}
                  />
                </>
              ) : (
                <Icon
                  name="还原"
                  icon={ArchiveRestore}
                  onClick={() => modify(r, { trash: false, archive: false })}
                />
              )}
            </>
          )}
        </div>
      ))}
      {!filtered.length && (
        <div className="empty" role="status">
          <FolderOpen size={24} />
          {q.trim() ? '没有匹配的项目' : '暂无项目'}
        </div>
      )}
      <div className="row">
        <small className="flex">{filtered.length} 个项目</small>
        <button className="textBtn" onClick={() => t.create(sample()).catch(t.notify)}>
          <Clapperboard size={15} />
          新建示例项目 · 凤凰之泪
        </button>
      </div>
    </div>
  )
}
function Settings({ t, creating }) {
  const [p, set] = useState(creating ? projectData('') : t.project)
  const [busy, toggle] = useState(false)
  const submit = async (e) => {
    e.preventDefault()
    if (!p.name.trim() || busy) return
    try {
      toggle(true)
      if (creating) await t.create(p)
      else {
        t.patch({
          name: p.name.trim(),
          ratio: p.ratio,
          ...(t.record.role === 'owner' && { budget: p.budget }),
          style: p.style,
        })
        await t.flush()
        t.close()
      }
    } catch (e) {
      t.notify(e)
    } finally {
      toggle(false)
    }
  }
  return (
    <form className="stack projectSettings" onSubmit={submit}>
      <label>
        项目名称
        <input
          autoFocus
          required
          readOnly={!creating && t.readOnly}
          maxLength={60}
          value={p.name}
          placeholder="输入漫剧名称"
          onChange={(e) => set({ ...p, name: e.target.value })}
        />
      </label>
      <fieldset className="ratioOptions" disabled={!creating && t.readOnly}>
        <legend>画幅</legend>
        {ratios.map(([ratio, title, Glyph]) => (
          <label key={ratio}>
            <input
              type="radio"
              name="ratio"
              value={ratio}
              checked={p.ratio === ratio}
              onChange={() => set({ ...p, ratio })}
            />
            <Glyph size={20} />
            <span>{ratio} · {title}</span>
          </label>
        ))}
      </fieldset>
      <label>
        视觉风格
        <input
          value={p.style}
          readOnly={!creating && t.readOnly}
          onChange={(e) => set({ ...p, style: e.target.value })}
        />
      </label>
      <label>
        项目平台额度上限（0 为不限）
        <input
          type="number"
          min={0}
          disabled={!creating && t.record.role !== 'owner'}
          value={p.budget || 0}
          onChange={(e) => set({ ...p, budget: +e.target.value })}
        />
      </label>
      {p.attribution && <small className="hint">{p.attribution}</small>}
      <button className="primary" disabled={busy || !p.name.trim() || (!creating && t.readOnly)}>
        {creating ? <Plus size={16} /> : <Save size={16} />}
        {creating ? '创建项目' : '保存设置'}
      </button>
    </form>
  )
}
function Episodes({ t }) {
  const { project: p, episode, patch, go, readOnly } = t
  const [name, setName] = useState(episode.name)
  const add = (copy) => {
    const ep = copy ? copyEpisode(episode) : blankEpisode(p.episodes.length + 1)
    patch({ episodes: [...p.episodes, ep] })
    go(copy ? 'board' : 'script', null, ep.id)
  }
  const sort = (i, delta) => {
    const es = p.episodes.slice()
    es.splice(i + delta, 0, es.splice(i, 1)[0])
    patch({ episodes: es })
  }
  return (
    <div className="stack episodeBrowser">
      {p.episodes.map((e, i) => (
        <div className="row" key={e.id}>
          <button
            className={'pick flex ' + (e === episode ? 'mint' : '')}
            onClick={() => go(t.page, null, e.id)}
          >
            <span title={e.name}>{e.name}</span>
            <small>{e.shots.length} 镜</small>
          </button>
          <Icon name="上移" icon={ArrowUp} disabled={readOnly || i === 0} onClick={() => sort(i, -1)} />
          <Icon
            name="下移"
            icon={ArrowDown}
            disabled={readOnly || i === p.episodes.length - 1}
            onClick={() => sort(i, 1)}
          />
        </div>
      ))}
      <label>
        当前集名称
        <div className="row">
          <input value={name} onChange={(e) => setName(e.target.value)} />
          <button
            className="btn"
            disabled={readOnly || !name.trim()}
            onClick={() => {
              t.patchEpisode({ name: name.trim() })
              t.close()
            }}
          >
            重命名
          </button>
        </div>
      </label>
      <div className="row">
        <button className="btn flex" disabled={readOnly} onClick={() => add(true)}>
          <Copy size={15} />
          复制当前集
        </button>
        <button className="primary flex" disabled={readOnly} onClick={() => add(false)}>
          <Plus size={15} />
          新建剧集
        </button>
      </div>
    </div>
  )
}

function PreflightIssues({ issues, go, needsConfirmation }) {
  const [expanded, expand] = useState(false)
  const errors = issues.filter((i) => i.severity === 'error')
  const warnings = issues.filter((i) => i.severity === 'warning')
  const ordered = [...errors, ...warnings]
  return (
    <>
      <div className="row checkSummary" role="status">
        {!issues.length && (
          <span className="preflightOk">
            <CircleCheck size={16} />
            检查通过
          </span>
        )}
        {!!errors.length && <span className="danger">{errors.length} 项错误</span>}
        {!!warnings.length && <span className="warn">{warnings.length} 项警告</span>}
        {!!issues.length && (
          <small>{errors.length ? '需修复后导出' : needsConfirmation ? '需确认未审版本' : '可继续导出'}</small>
        )}
      </div>
      {!!issues.length && (
        <ul className="preflightIssues">
          {(expanded ? ordered : ordered.slice(0, 3)).map(({ code, severity, message, shotId }, i) => {
            const page =
              code === 'REVIEW_PENDING'
                ? 'review'
                : code.startsWith('AUDIO_')
                  ? 'audio'
                  : code.startsWith('MUSIC_') || code === 'TRIM_INVALID' || code === 'VIDEO_SHORT'
                    ? 'cut'
                    : shotId && 'board'
            return (
              <li key={i} className={severity}>
                {severity === 'error' ? (
                  <CircleAlert size={15} className="danger" aria-label="错误" />
                ) : (
                  <TriangleAlert size={15} className="warn" aria-label="警告" />
                )}
                {page ? (
                  <button
                    title={
                      { review: '定位审片', audio: '定位配音', cut: '定位剪辑', board: '定位分镜' }[page]
                    }
                    onClick={() => go(page, shotId)}
                  >
                    <span>{message}</span>
                    <ArrowUpRight size={15} />
                  </button>
                ) : (
                  <span>{message}</span>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {issues.length > 3 && (
        <button className="textBtn" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? '收起' : '查看全部 ' + issues.length + ' 项'}
          <ChevronDown size={15} />
        </button>
      )}
    </>
  )
}

function Export({ t }) {
  const [format, choose] = useState('mp4'),
    [height, setHeight] = useState('1080'),
    [bitrate, setBitrate] = useState(''),
    [coverShotId, setCover] = useState(''),
    [fps, setFps] = useState('24'),
    [subtitles, show] = useState(true),
    [busy, toggle] = useState(false),
    [attempt, retry] = useState(0),
    [confirmed, confirm] = useState(null),
    [result, setResult] = useState(null)
  const { episode: e, project: p } = t
  const cover = format === 'mp4' && e.shots.find(s => s.id === coverShotId && (s.video || s.image))
  const path =
    '/projects/' + t.record.id + '/episodes/' + e.id + '/preflight?format=' + format + '&fps=' + fps
  const key = path + ':' + t.record.revision + ':' + attempt
  const check = result?.key === key ? result : null
  useEffect(() => {
    let active = true
    async function inspect() {
      try {
        await t.flush()
        if (!active) return
        const { revision, issues } = await api(path)
        if (active) setResult({ key, revision, issues })
      } catch (err) {
        if (active) setResult({ key, error: err.message })
      }
    }
    inspect()
    return () => {
      active = false
    }
  }, [key])
  const pending = format === 'mp4' && check?.issues?.some((i) => i.code === 'REVIEW_PENDING')
  const allowOverride = pending && !p.teamReview && !check.issues.some((i) => i.severity === 'error')
  const blocked =
    (pending && (!allowOverride || confirmed !== check)) ||
    busy ||
    t.readOnly ||
    !check?.issues ||
    check.issues.some((i) => i.severity === 'error')
  const run = async () => {
    if (blocked) return
    try {
      toggle(true)
      await t.submit({
        type: 'export',
        label: p.name + ' · ' + e.name + (format === 'stems' ? '.stems.zip' : '.' + format),
        input: {
          episodeId: e.id,
          format,
          subtitles,
          height: +height,
          ...(format === 'mp4' && bitrate ? { bitrate: +bitrate } : {}),
          ...(cover ? { coverShotId: cover.id } : {}),
          fps: +fps,
          revision: check.revision,
          confirmUnreviewed: !!allowOverride && confirmed === check,
        },
      })
      t.openTasks({ episodeId: e.id, type: 'export' })
    } catch (e) {
      if (e.status === 409) retry((n) => n + 1)
      t.notify(e)
    } finally {
      toggle(false)
    }
  }
  return (
    <div className="stack exportFlow">
      <div className="row exportSubject">
        {cover ? <span className="cover" aria-hidden="true"><Thumb shot={cover} /></span> : <EpisodeCover episode={e} />}
        <div className="flex">
          <strong>{p.name} · {e.name}</strong>
          <small>
            {p.ratio} · {e.shots.length} 镜 · {clock(seconds(e.shots))}
          </small>
        </div>
      </div>
      <label>
        交付格式
        <Select
          options={[
            ['mp4', 'MP4 视频 · H.264 / AAC'],
            ['srt', 'SRT 字幕'],
            ['zip', 'ZIP 素材包'],
            ['stems', 'ZIP 音频分轨 · 48 kHz WAV'],
          ]}
          value={format}
          onChange={choose}
          disabled={busy}
        />
      </label>
      {format === 'stems' && <small>对白 / 旁白 / 配乐 / 混音 · 立体声 WAV · SRT 字幕 · 时间码清单</small>}
      {format === 'mp4' && (
        <section className="exportQuality" aria-label="质量参数">
          <div className="row wrap">
            <label className="flex">
              分辨率
              <Select
                value={height}
                options={resolutions.map(h => [String(h), h + 'P'])}
                onChange={setHeight}
                disabled={busy}
              />
            </label>
            <label className="flex">
              帧率
              <Select options={['24', '25', '30']} value={fps} onChange={setFps} disabled={busy} />
            </label>
            <label className="flex">
              目标码率
              <Select value={bitrate} disabled={busy} onChange={setBitrate}
                options={[[ '', '自动' ], ...targetRates.map(rate => [String(rate), rate + ' Mbps'])]} />
            </label>
          </div>
          <div className="row wrap">
            <label className="flex">
              封面镜头
              <Select disabled={busy} value={cover?.id || ''} onChange={setCover}
                options={[[ '', '不嵌入封面' ], ...e.shots.flatMap((s, i) => s.video || s.image
                  ? [[s.id, '镜头 ' + (i + 1) + ' · ' + (s.description || s.scene || '未命名').slice(0, 36)]]
                  : [])]} />
            </label>
            <label className="check">
              <input type="checkbox" checked={subtitles} onChange={() => show(!subtitles)} disabled={busy} />
              烧录字幕
            </label>
          </div>
        </section>
      )}
      <section className="preflight" aria-label="导出检查">
        <strong>导出检查</strong>
        {!check ? (
          <small role="status">正在检查剧集…</small>
        ) : check.error ? (
          <div className="row">
            <span className="danger flex" role="alert">
              {check.error}
            </span>
            <button className="btn" onClick={() => retry((n) => n + 1)}>
              <RotateCcw size={15} />
              重试
            </button>
          </div>
        ) : (
          <PreflightIssues
            key={key}
            issues={check.issues}
            go={t.go}
            needsConfirmation={allowOverride && confirmed !== check}
          />
        )}
      </section>
      <footer className="exportSubmit">
        {pending && p.teamReview && (
          <div className="row wrap">
            <small className="danger">团队项目需全镜通过审片</small>
            <button className="textBtn" onClick={() => t.open('preview')}>
              <Play size={14} />
              未审预览
            </button>
          </div>
        )}
        {allowOverride && (
          <label className="check">
            <input
              type="checkbox"
              checked={confirmed === check}
              disabled={busy}
              onChange={(ev) => confirm(ev.target.checked ? check : null)}
            />
            确认以未审版本导出
          </label>
        )}
        {t.readOnly && <small>需要项目所有者或创作者权限才能导出</small>}
        <button className="primary" disabled={blocked} onClick={run}>
          <ArrowUpFromLine size={16} />
          {busy ? '正在提交…' : '开始导出'}
        </button>
      </footer>
    </div>
  )
}
export default function Panels({ t }) {
  const m = t.conflict ? 'conflict' : t.modal
  if (!m) return null
  return (
    <Modal
      key={m}
      width={{ preview: 1120, rehearsal: 1100, snapshots: 760, projects: 750, jobs: 780, export: 540, models: 550 }[m] || 500}
      kind={m}
      title={
        m === 'preview' && t.episode.shots.some((s) => !isApproved(t.project, t.episode, s))
          ? '未审预览'
          : titles[m]
      }
      close={t.conflict ? null : t.close}
    >
      {m === 'snapshots' ? (
        <Snapshots t={t} />
      ) : m === 'rehearsal' ? (
        <Rehearsal t={t} />
      ) : m === 'projects' ? (
        <Projects t={t} />
      ) : m === 'settings' || m === 'new' ? (
        <Settings t={t} creating={m === 'new'} />
      ) : m === 'episodes' ? (
        <Episodes t={t} />
      ) : m === 'export' ? (
        <Export t={t} />
      ) : m === 'jobs' ? (
        <TaskCenter t={t} />
      ) : m === 'preview' ? (
        <div className="previewPane">
          <Timeline studio={t} preview />
        </div>
      ) : m === 'conflict' ? (
        <div className="stack">
          {t.record.role === 'reviewer' ? (
            <>
              <p>版本已更新，请重新核对审片结论。保留批注不会沿用旧的通过或退回决定。</p>
              {!!t.pendingComments.length && (
                <>
                  <textarea
                    readOnly
                    aria-label="未保存批注"
                    value={t.pendingComments.map((c) => c.text).join('\n')}
                  />
                  <button className="primary" onClick={() => t.recoverComments().catch(t.notify)}>
                    保留批注并载入新版
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <p>其他成员修改了相同内容。可将本地编辑另存为副本，或放弃本地编辑并读取最新版本。</p>
              <button className="primary" onClick={() => t.resolveConflict(true).catch(t.notify)}>
                另存副本
              </button>
            </>
          )}
          <button className="btn" onClick={() => t.resolveConflict(false).catch(t.notify)}>
            放弃本地修改并读取最新版本
          </button>
        </div>
      ) : (
        <Management {...t} />
      )}
      {t.toast && <div className="modalToast">{t.toast}</div>}
    </Modal>
  )
}
