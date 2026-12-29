import { useEffect, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  ChevronRight,
  Clapperboard,
  CircleCheck,
  CircleAlert,
  Coins,
  Film,
  Filter,
  ListChecks,
  RefreshCw,
  Search,
  Settings,
  Users,
  Focus,
  FilePenLine,
  Image as Picture,
  AudioLines,
  ClipboardCheck,
  History,
} from 'lucide-react'
import { api, pad, clock, kinds } from './data'
import { Icon, Select, Thumb } from './common'
import { episodeSummary, assignments } from './production'
import './overview.css'
import ProductionDesk from './ProductionDesk'

function EpisodeRow({ studio: t, row, usage }) {
  const { episode, count, sections, duration } = row
  const { go } = t
  const first = episode.shots.find((s) => s.image || s.video)
  return (
    <article className="ov-episode" aria-current={episode.id === t.episode.id ? 'true' : undefined}>
      <button className="ov-ident" onClick={() => go(count ? 'board' : 'script', null, episode.id)}>
        <div className="cover">{first ? <Thumb shot={first} /> : <Film size={18} />}</div>
        <div>
          <b title={episode.name}>{episode.name}</b>
          <small>
            {count} 镜 · {clock(duration)}
            {row.changes.length > 0 && <span className="warn"> · {row.changes.length} 待修改</span>}
          </small>
        </div>
      </button>
      <div className="ov-stages">
        {sections.map(({ page, label, total, done, next }, i) => {
          const complete = total > 0 && done === total
          const Glyph = complete ? CircleCheck : [Picture, AudioLines, ClipboardCheck][i]
          return (
            <button
              key={page}
              className={complete ? 'ov-complete' : ''}
              disabled={!total}
              onClick={() => go(page, next?.id || null, episode.id)}
              title={next ? label + '待处理 ' + (total - done) + ' 镜，定位下一处' : '查看' + label}
            >
              <span>
                <Glyph size={14} />
                {label}
                <small>{total ? done + '/' + total : '无'}</small>
              </span>
              <i>
                <em style={{ width: (total ? (done / total) * 100 : 0) + '%' }} />
              </i>
            </button>
          )
        })}
      </div>
      <div className="ov-actions">
        <button title="查看本集任务" onClick={() => t.openTasks({ episodeId: episode.id })}>
          {usage ? usage.spent + ' 点' : '任务'}
        </button>
        <Icon
          icon={count ? ChevronRight : FilePenLine}
          name={count ? '打开分镜' : '创作剧本'}
          onClick={() => go(count ? 'board' : 'script', null, episode.id)}
        />
      </div>
    </article>
  )
}

function Usage({ studio: t, report }) {
  const [group, groupBy] = useState('episodes')
  const name = (r) =>
    group === 'members'
      ? r.username
      : group === 'types'
        ? kinds[r.type]
        : t.project.episodes.find((e) => e.id === r.episodeId)?.name || '项目级或历史任务'
  return (
    <section>
      <div className="ov-head">
        <strong>任务与额度</strong>
        <Select
          className="auto"
          aria-label="统计维度"
          value={group}
          onChange={groupBy}
          options={[
            ['episodes', '按剧集'],
            ['types', '按任务类型'],
            ['members', '按成员'],
          ]}
        />
      </div>
      {report && (
        <div className="ov-report">
          <table>
            <thead>
              <tr>
                {['归属', '成功 / 总计', '平台', '个人密钥', '本地', '已消耗', '预留'].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report[group].map((r) => (
                <tr key={r.userId || r.episodeId || r.type || 'legacy'}>
                  <td>{name(r)}</td>
                  <td>
                    {r.success} / {r.total}
                  </td>
                  <td>{r.platform} 次</td>
                  <td>{r.personal} 次</td>
                  <td>{r.local} 次</td>
                  <td>{r.spent} 点</td>
                  <td>{r.reserved} 点</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!report[group].length && <p className="muted">暂无生成或导出记录</p>}
        </div>
      )}
    </section>
  )
}

export default function Overview({ studio: t }) {
  const { project, record, user, go, open, openTasks } = t
  const [report, setReport] = useState(null),
    [error, setError] = useState(''),
    [tab, setTab] = useState('剧集进度')
  const [version, refresh] = useState(0),
    [query, search] = useState(''),
    [unfinished, onlyUnfinished] = useState(false),
    [todoFilter, filter] = useState('全部')
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const result = await api('/projects/' + record.id + '/production')
        if (alive) {
          setReport(result)
          setError('')
        }
      } catch (err) {
        if (alive) setError(err.message)
      }
    }
    load()
    const timer = setInterval(load, 6500)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [record.id, record.revision, version])
  const rows = project.episodes.map((ep) => episodeSummary(project, ep))
  const total = report?.totals,
    budget = project.budget || 0
  const tasks = assignments(project, user.id)
  const list = rows.filter(
    (r) =>
      (!unfinished || !r.count || r.sections.some(({ next }) => next)) &&
      r.episode.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const todos = tasks.filter((item) => todoFilter === '全部' || item.state === todoFilter)
  const shots = rows.reduce((n, r) => n + r.count, 0)
  const approved = rows.reduce((n, r) => n + r.sections[2].done, 0)
  const numbers = [
    ['剧集', rows.length + ' 集', Film],
    ['分镜', shots + ' 镜', Clapperboard],
    ['总时长', clock(rows.reduce((n, r) => n + r.duration, 0)), Activity],
    ['已通过审片', approved + ' / ' + shots, CircleCheck],
  ]
  return (
    <div className="ov-root" data-ratio={project.ratio}>
      <div className="ov-main">
        <div className="ov-head">
          <h2>制作总览</h2>
          {!t.readOnly && <button className="btn" onClick={() => open('snapshots')}>
            <History size={15} />项目快照
          </button>}
          <button className="btn" onClick={() => open('episodes')}>
            <Film size={15} />
            剧集管理
          </button>
        </div>
        <ProductionDesk key={t.episode.id} t={t} report={report} />
        <div className="ov-stats">
          {numbers.map(([label, value, Glyph]) => (
            <div key={label}>
              <small>
                <Glyph size={15} />
                {label}
              </small>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <div className="ov-tabs">
          {['剧集进度', '我的待办', '用量统计'].map((n) => (
            <button key={n} aria-pressed={n === tab} onClick={() => setTab(n)}>
              {n}
              {n === '我的待办' ? ' · ' + tasks.length : ''}
            </button>
          ))}
        </div>
        {tab === '剧集进度' ? (
          <>
            <div className="ov-head ov-controls">
              <strong>{unfinished ? '未完成' : '全部剧集'} <small>{list.length}</small></strong>
              <button
                className="btn"
                aria-pressed={unfinished}
                title="只看未完成"
                onClick={() => onlyUnfinished(!unfinished)}
              >
                <Filter size={15} />
                <span>只看未完成</span>
              </button>
              <label className="ov-search">
                <Search size={16} />
                <input
                  aria-label="搜索剧集"
                  type="search"
                  placeholder="搜索剧集"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </label>
            </div>
            {list.map((r) => (
              <EpisodeRow
                key={r.episode.id}
                studio={t}
                row={r}
                usage={report?.episodes.find((v) => v.episodeId === r.episode.id)}
              />
            ))}
            {!list.length && (
              <div className="ov-empty">
                没有匹配的剧集
                <button className="textBtn" onClick={() => { search(''); onlyUnfinished(false) }}>
                  清除筛选
                </button>
              </div>
            )}
          </>
        ) : tab === '我的待办' ? (
          <>
            <div className="ov-head">
              <strong>指派给我</strong>
              <Select
                className="auto"
                aria-label="待办状态"
                value={todoFilter}
                onChange={filter}
                options={['全部', '待制作', '制作中', '待审核', '待复核', '待修改']}
              />
            </div>
            {todos.map(({ episode, shot, state, index }) => (
              <button
                className="ov-todo"
                key={shot.id}
                onClick={() =>
                  go(['待审核', '待修改', '待复核'].includes(state) ? 'review' : 'board', shot.id, episode.id)
                }
              >
                <div className="cover">
                  <Thumb shot={shot} />
                </div>
                <span>
                  <small>
                    {episode.name} · 镜头 {pad(index + 1)}
                  </small>
                  {shot.description || '未填写描述'}
                </span>
                <small className={['待修改', '待复核'].includes(state) ? 'warn' : ''}>{state}</small>
                <ChevronRight size={15} />
              </button>
            ))}
            {!todos.length && <p className="muted">当前没有待办镜头</p>}
          </>
        ) : (
          <Usage studio={t} report={report} />
        )}
      </div>
      <aside className="ov-side">
        <div className="ov-head">
          <strong>项目额度</strong>
          <Icon icon={Settings} name="预算设置" onClick={() => open('settings')} />
        </div>
        {error && (
          <div className="row warn">
            {error}
            <Icon icon={RefreshCw} name="重新加载" onClick={() => refresh(version + 1)} />
          </div>
        )}
        {total && (
          <>
            <div className="ov-balance">
              <Coins size={18} />
              <b>{total.spent}</b>
              <small>点 / {budget ? budget + ' 点' : '不限'}</small>
            </div>
            {budget > 0 && (
              <div className="ov-budget">
                <i style={{ width: Math.min(100, (total.spent / budget) * 100) + '%' }} />
                <em style={{ width: Math.min(100, (total.reserved / budget) * 100) + '%' }} />
              </div>
            )}
            <div className="ov-detail">
              <span>排队及运行预留</span>
              <span>{total.reserved} 点</span>
            </div>
            {!!budget && (
              <div className="ov-detail">
                <span>剩余项目预算</span>
                <span>{Math.max(0, budget - total.spent - total.reserved)} 点</span>
              </div>
            )}
            <div className="ov-detail">
              <span>个人密钥成功调用</span>
              <span>{total.personal} 次</span>
            </div>
            <div className="ov-detail">
              <span>本地成功任务</span>
              <span>{total.local} 次</span>
            </div>
          </>
        )}
        <hr />
        <div className="ov-head">
          <strong>团队任务</strong>
          <Icon icon={ListChecks} name="查看所有任务" onClick={() => openTasks()} />
        </div>
        {total &&
          [
            ['active', '进行中', total.queued + total.running],
            ['failed', '失败', total.failed],
            ['success', '已完成', total.success],
          ].map(([status, n, v]) => (
            <button className="ov-detail" key={status} onClick={() => openTasks({ status })}>
              <span className={status === 'failed' && v ? 'danger' : ''}>
                {status === 'failed' && !!v && <CircleAlert size={15} />}
                {n}
              </span>
              <span className={status === 'failed' && v ? 'danger' : ''}>
                {v}
                <ChevronRight size={14} />
              </span>
            </button>
          ))}
        <hr />
        <button className="ov-short" onClick={() => go('continuity')}>
          <Focus size={17} />
          连续性检查
          <ArrowUpRight size={15} />
        </button>
        <button className="ov-short" onClick={() => open('team')}>
          <Users size={17} />
          团队成员<small>{t.members.length} 人</small>
        </button>
      </aside>
    </div>
  )
}
