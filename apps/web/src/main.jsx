import { createRoot } from 'react-dom/client'
import { Fragment, lazy, Suspense, useEffect, useState } from 'react'
import {
  CloudCheck,
  Monitor,
  Server,
  CloudAlert,
  FolderKanban,
  ClipboardCheck,
  Users,
  Boxes,
  FileText,
  ChevronDown,
  Clapperboard,
  PanelsTopLeft,
  Mic,
  Settings,
  Play,
  ArrowUpFromLine,
  LoaderCircle,
  ListChecks,
  ChartNoAxesCombined,
  ScanSearch,
  SlidersHorizontal,
  Ellipsis,
  Workflow,
} from 'lucide-react'
import './style.css'
import './panels.css'
import { useStudio } from './useStudio'
import Board from './Board'
import Overview from './Overview'
import Continuity from './Continuity.jsx'
import Library from './Library'
import Timeline from './Timeline'
import Panels from './Panels'
import { Icon, Modal } from './common'
const Canvas = lazy(() => import('./Canvas'))
const pages = [
  ['overview', '总览', ChartNoAxesCombined],
  ['script', '剧本', FileText],
  ['assets', '资产', Boxes],
  ['continuity', '连续性', ScanSearch],
  ['canvas', '画布', Workflow],
  ['board', '分镜', PanelsTopLeft],
  ['audio', '配音', Mic],
  ['cut', '剪辑', Clapperboard],
  ['review', '审片', ClipboardCheck],
]
function Mark() {
  return <img alt="" src="/mark.svg" width="34" height="30" />
}
const mobilePages = ['overview', 'board', 'cut', 'review']
function Navigation({ page, go, open }) {
  const [more, setMore] = useState(false)
  const tools = [
    ['projects', '项目中心', FolderKanban],
    ['team', '团队成员', Users],
    ['models', '模型设置', SlidersHorizontal],
    ['settings', '项目设置', Settings],
  ]
  return (
    <nav className="rail" aria-label="工作区">
      <button className="desktopNav" title="项目中心" onClick={() => open('projects')}>
        <FolderKanban size={20} />
        项目
      </button>
      {pages.map(([key, n, I]) => (
        <Fragment key={key}>
          {['script', 'board', 'review'].includes(key) && <hr />}
          <button
            aria-current={page === key ? 'page' : undefined}
            className={(mobilePages.includes(key) ? '' : 'desktopNav ') + (page === key ? 'current' : '')}
            onClick={() => go(key)}
          >
            <I size={20} />
            {n}
          </button>
        </Fragment>
      ))}
      <span className="spacer" />
      {tools.slice(2).map(([key, title, icon]) => (
        <Icon key={key} className="desktopNav" icon={icon} name={title} size={19} onClick={() => open(key)} />
      ))}
      <button
        className={'mobileNav' + (!mobilePages.includes(page) ? ' current' : '')}
        onClick={() => setMore(true)}
        aria-expanded={more}
      >
        <Ellipsis size={20} />
        更多
      </button>
      {more && (
        <Modal title="更多工作区" close={() => setMore(false)}>
          <div className="moreGrid">
            {[...pages.filter(([key]) => !mobilePages.includes(key)), ...tools].map(([key, n, I]) => (
              <button
                key={key}
                className={key === page ? 'current' : ''}
                onClick={() => {
                  setMore(false)
                  if (tools.some(([id]) => id === key)) open(key)
                  else go(key)
                }}
              >
                <I size={20} />
                {n}
              </button>
            ))}
          </div>
        </Modal>
      )}
    </nav>
  )
}
function App() {
  const t = useStudio()
  const { user, project, record, episode, page, go, open, modal, status, flush, notify } = t
  const desktop = window.manmuDesktop
  const offline = desktop && ['同步异常', '未保存'].includes(status)
  useEffect(() => desktop?.onSave(flush), [])
  const saveOrReconnect = async () => {
    try {
      await flush()
      if (offline) await t.refresh()
      notify(offline ? '已重新连接' : '已保存')
    } catch (err) {
      notify(err)
    }
  }
  useEffect(() => {
    function key(e) {
      if (modal || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable)
        return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        t.undo(e.shiftKey)
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        flush()
          .then(() => notify('已保存'))
          .catch(notify)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  if (!record)
    return (
      <div className="empty">
        <Mark />
        {t.error ? (
          <>
            <span>{t.error}</span>
            <button className="btn" onClick={() => location.reload()}>
              重新连接
            </button>
            {desktop && <button className="textBtn" onClick={desktop.choose}>切换工作区</button>}
          </>
        ) : (
          <LoaderCircle className="spin" size={18} />
        )}
      </div>
    )
  const active = t.jobs.filter((j) => ['running', 'queued'].includes(j.status)).length
  return (
    <>
      <header className="appHeader">
        <button className="brand" title="项目中心" onClick={() => open('projects')}>
          <Mark />
          <b>漫幕</b>
        </button>
        {desktop && (
          <button className="workspaceSource" title={'切换工作区 · ' + location.origin}
            aria-label="切换工作区" onClick={desktop.choose}>
            {desktop.local ? <Monitor size={16} /> : <Server size={16} />}
            <span>{desktop.local ? '本机工作区' : location.host}</span>
            <ChevronDown size={13} />
          </button>
        )}
        <div className="crumbs">
          <button className="projectName" onClick={() => open('projects')}>
            <span>{project.name}</span>
            <ChevronDown size={14} />
          </button>
          <span className="slash">/</span>
          <button className="epName" onClick={() => open('episodes')}>
            <span>{episode.name}</span>
            <ChevronDown size={14} />
          </button>
        </div>
        <button
          className={'synced' + (offline ? ' warn' : '')}
          title={offline ? '重新连接并保存' : '项目保存状态'}
          onClick={saveOrReconnect}
        >
          {status === '已保存' ? (
            <CloudCheck size={17} />
          ) : status === '保存中' ? (
            <LoaderCircle className="spin" size={16} />
          ) : (
            <CloudAlert size={17} color="#ffb07d" />
          )}
          <span>{offline ? status + ' · 重试' : status}</span>
        </button>
        <span className="spacer" />
        <button title="任务中心" className="quick" onClick={() => t.openTasks()}>
          <ListChecks size={18} />
          <span>任务中心</span>
          {!!active && <small>{active}</small>}
        </button>
        <Icon name="团队成员" icon={Users} size={18} className="team" onClick={() => open('team')} />
        <div className="vline" />
        <button className="btn" title="预览" disabled={!episode.shots.length} onClick={() => open('preview')}>
          <Play size={15} />
          <span>预览</span>
        </button>
        <button className="btn exportBtn" title="导出" onClick={() => open('export')}>
          <ArrowUpFromLine size={16} />
          <span>导出</span>
        </button>
        <button className="avatar" title="个人账户" onClick={() => open('account')}>
          {user.guest ? <img src="/art/13.jpg" alt="个人账户" /> : user.username.slice(0, 1)}
        </button>
      </header>
      <div className="surface">
        <Navigation page={page} go={go} open={open} />
        <main key={record.id + (page === 'canvas' ? '' : episode.id) + page}>
          {page === 'canvas' ? (
            <Suspense fallback={<LoaderCircle className="spin" />}><Canvas t={t} /></Suspense>
          ) : page === 'overview' ? (
            <Overview studio={t} />
          ) : page === 'continuity' ? (
            <Continuity studio={t} />
          ) : page === 'script' || page === 'assets' ? (
            <Library {...t} />
          ) : page === 'cut' ? (
            <Timeline studio={t} />
          ) : (
            <Board studio={t} />
          )}
        </main>
      </div>
      <Panels t={t} />
      {t.toast && !modal && (
        <div role="status" className="toast">
          {t.toast}
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')).render(<App />)
