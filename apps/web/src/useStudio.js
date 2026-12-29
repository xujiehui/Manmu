import { useEffect, useRef, useState } from 'react'
import { api, uid, costs, sample, reconcile } from './data'
import { defaultRoute, routeInfo, loadModels } from './Routes'

export function useStudio() {
  const [user, setUser] = useState(null),
    [record, setRecord] = useState(null),
    [projects, setProjects] = useState([])
  const [jobs, setJobs] = useState([]),
    [members, setMembers] = useState([]),
    [locks, setLocks] = useState([])
  const [status, statusTo] = useState('已保存'),
    [error, fail] = useState(''),
    [modal, open] = useState(''),
    [toast, tell] = useState('')
  const [pos, navigate] = useState({ page: 'board' }),
    [conflict, setConflict] = useState(false)
  const [capabilities, setCapabilities] = useState(null)
  const [taskScope, setTaskScope] = useState({})
  const [canvasFocus, setCanvasFocus] = useState(null)
  const openTasks = (filters = {}) => {
    setTaskScope(filters)
    open('jobs')
  }
  const hist = useRef({ past: [], future: [] }).current
  const db = useRef({}).current,
    timer = useRef()
  const notify = (msg) => {
    tell(msg?.message || msg)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => tell(''), 4000)
  }
  const close = () => open('')
  const project = record?.data
  const episode = project?.episodes.find((e) => e.id === pos.episodeId) || project?.episodes[0]
  const shot = episode?.shots.find((s) => s.id === pos.shotId) || episode?.shots[0]
  const readOnly = !['owner', 'editor'].includes(record?.role)
  const go = (page, shotId = shot?.id, episodeId = episode?.id, boardTab) => {
    navigate({ page, shotId, episodeId, boardTab })
    close()
  }
  function useRecord(next, location = {}) {
    db.base = db.record = next
    db.conflict = false
    setConflict(false)
    hist.past = []
    hist.future = []
    setRecord(next)
    setMembers([])
    setLocks([])
    setJobs([])
    statusTo('已保存')
    navigate({ page: 'overview', ...location })
    close()
  }
  useEffect(() => {
    if (!record) return
    localStorage.setItem('position:' + user.id, JSON.stringify({ ...pos, id: record.id }))
  }, [pos, record?.id, user])
  async function refresh() {
    const id = db.record?.id
    const list = await api('/projects')
    setProjects(list)
    if (!id) return
    const latest = list.find((r) => r.id === id)
    if (
      db.record?.id === id &&
      db.base === db.record &&
      !db.saving &&
      latest &&
      (latest.revision > db.base.revision || latest.role !== db.base.role)
    ) {
      hist.past = []
      hist.future = []
      db.base = db.record = latest
      setRecord(latest)
    }
    const [m, l] = await Promise.all([api('/projects/' + id + '/members'), api('/projects/' + id + '/locks')])
    if (db.record.id === id) {
      setMembers(m)
      setLocks(l)
    }
  }
  async function load() {
    try {
      const me = await api('/me')
      setUser(me)
      loadModels(me)
        .then(setCapabilities)
        .catch(() =>
          setCapabilities({ localSpeech: { available: false, voices: [], reason: '未能获取本地语音能力' } }),
        )
      const last = JSON.parse(localStorage.getItem('position:' + me.id) || '{}')
      const list = await api('/projects')
      if (!list.length) list.push(await api('/projects', 'POST', { data: sample() }))
      setProjects(list)
      const found = list.find((p) => p.id === last.id && !p.data.trash)
      useRecord(found || list.find((p) => !p.data.trash) || list[0], found ? last : {})
    } catch (e) {
      fail(e.message)
    }
  }
  useEffect(() => {
    load()
  }, [])
  useEffect(() => {
    if (!record) return
    const id = record.id
    refresh().catch(notify)
    async function poll() {
      try {
        const remote = await api('/projects/' + id)
        if (db.record.id !== id) return
        if (db.record === db.base) statusTo('已保存')
        if (
          (remote.revision > db.base.revision || remote.role !== db.base.role) &&
          !db.saving &&
          db.base === db.record
        ) {
          hist.past = []
          hist.future = []
          db.base = db.record = remote
          setRecord(remote)
        }
        const list = await api('/projects/' + id + '/locks')
        if (db.record.id === id) setLocks(list)
      } catch (e) {
        statusTo('同步异常')
      }
    }
    const t = setInterval(poll, 5500)
    return () => clearInterval(t)
  }, [record?.id])
  const lockId =
    !readOnly && ['board', 'audio', 'cut'].includes(pos.page) && members.length > 1 ? shot?.id : null
  useEffect(() => {
    if (!lockId) return
    const url = '/projects/' + record.id + '/locks/' + lockId
    const acquire = () => api(url, 'PUT').catch(() => refresh().catch(notify))
    acquire()
    const t = setInterval(acquire, 40000)
    return () => {
      clearInterval(t)
      api(url, 'DELETE').catch(() => {})
    }
  }, [record?.id, lockId])
  function apply(next, history = true) {
    const previous = db.record
    if (history) {
      if (!db.burst || Date.now() - db.burst > 550) hist.past = [...hist.past.slice(-39), previous.data]
      db.burst = Date.now()
      hist.future = []
    }
    db.record = { ...previous, data: next }
    setRecord(db.record)
    statusTo('保存中')
    clearTimeout(db.task)
    db.task = setTimeout(() => flush().catch(notify), 450)
  }
  function undo(forward = false) {
    const [a, b] = forward ? [hist.future, hist.past] : [hist.past, hist.future]
    if (a.length && !readOnly) {
      b.push(db.record.data)
      db.burst = 0
      apply({ ...a.pop(), reviews: db.record.data.reviews, teamReview: db.record.data.teamReview }, false)
    }
  }
  function patch(updates) {
    if (db.record.id !== record.id) return
    if (!readOnly || (record.role === 'reviewer' && Object.keys(updates).every((k) => k === 'reviews')))
      apply({ ...db.record.data, ...updates }, !Object.hasOwn(updates, 'reviews'))
  }
  function patchEpisode(updates, targetId = episode.id) {
    if (db.record.id !== record.id) return
    patch({
      episodes: db.record.data.episodes.map((e) =>
        e.id === targetId ? { ...e, ...(typeof updates === 'function' ? updates(e) : updates) } : e,
      ),
    })
  }
  function change(id, updates, targetId = episode.id) {
    patchEpisode(
      (e) => ({
        shots: e.shots.map((s) =>
          s.id === id ? { ...s, ...(typeof updates === 'function' ? updates(s) : updates) } : s,
        ),
      }),
      targetId,
    )
  }
  async function flush() {
    clearTimeout(db.task)
    if (db.saving) await db.saving
    if (db.conflict) throw Error('请先处理保存冲突')
    if (db.base === db.record) return
    if (db.saving) return flush()
    db.saving = (async () => {
      while (db.record !== db.base) {
        const now = db.record,
          path = '/projects/' + now.id
        try {
          const saved = await api(path, 'PUT', { revision: db.base.revision, data: now.data })
          db.base = saved
          if (now === db.record) {
            db.record = saved
            setRecord(saved)
          } else {
            // Keep edits made in flight, but never replay client copies of server-owned review evidence.
            const data = db.record.data
            const reviews = { ...data.reviews }
            for (const [id, server] of Object.entries(saved.data.reviews || {})) {
              if (reviews[id] === now.data.reviews?.[id]) reviews[id] = server
              else if (reviews[id])
                reviews[id] = { ...reviews[id], approved: server.approved, history: server.history }
            }
            db.record = { ...saved, data: { ...data, reviews, teamReview: saved.data.teamReview } }
            setRecord(db.record)
          }
        } catch (err) {
          if (err.status === 409) {
            const remote = await api(path)
            try {
              if (remote.revision === db.base.revision) throw err
              // An approval must never be rebased onto content the reviewer hasn't seen.
              if (
                Object.entries(db.record.data.reviews || {}).some(
                  ([id, r]) =>
                    r.status !== db.base.data.reviews?.[id]?.status &&
                    ['已通过', '待修改'].includes(r.status),
                )
              )
                throw err
              const data = reconcile(db.base.data, db.record.data, remote.data)
              hist.past = []
              hist.future = []
              db.base = remote
              db.record = { ...remote, data }
              setRecord(db.record)
              continue
            } catch {
              db.conflict = true
              setConflict(true)
            }
          }
          statusTo('未保存')
          throw err
        }
      }
      statusTo('已保存')
    })()
    try {
      await db.saving
    } finally {
      db.saving = null
    }
  }
  useEffect(() => {
    const leave = (e) => {
      if (db.record !== db.base) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    const hidden = () => {
      if (document.hidden) flush().catch(notify)
    }
    addEventListener('beforeunload', leave)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      removeEventListener('beforeunload', leave)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [])
  async function switchTo(id) {
    await flush()
    useRecord(await api('/projects/' + id))
  }
  async function create(data, copyFrom) {
    if (!db.conflict) await flush()
    const next = await api('/projects', 'POST', { data, copyFrom })
    useRecord(next, { page: copyFrom || data.episodes[0].shots.length ? 'overview' : 'script' })
  }
  const upload = async (file) => (await api('/projects/' + record.id + '/files', 'POST', file)).url
  const waiters = useRef(new Map()).current
  async function updateJobs() {
    const list = await api('/jobs')
    // In large batches a job can fall outside the recent history before it completes.
    if (list.length === 250 && waiters.size) {
      const recent = new Set(list.map((job) => job.id))
      for (const id of waiters.keys()) {
        if (recent.has(id)) continue
        try {
          list.push(await api('/jobs/' + id))
        } catch (err) {
          if ([403, 404].includes(err.status)) {
            waiters.get(id)?.reject(err)
            waiters.delete(id)
          }
        }
      }
    }
    if (
      list.some(
        (j) =>
          j.source === 'platform' && (j.status === 'success' || j.status === 'failed') && waiters.has(j.id),
      )
    )
      api('/me')
        .then(setUser)
        .catch(() => {})
    setJobs(list.filter((j) => j.projectId === db.record?.id))
    for (const job of list) {
      if (!waiters.has(job.id) || ['queued', 'running'].includes(job.status)) continue
      const p = waiters.get(job.id)
      waiters.delete(job.id)
      if (job.status === 'success') p.resolve(job.result)
      else p.reject(Error(job.error || '任务已取消'))
    }
  }
  useEffect(() => {
    if (!record) return
    const poll = () => updateJobs().catch(() => {})
    poll()
    const id = setInterval(
      poll,
      waiters.size || jobs.some((j) => ['queued', 'running'].includes(j.status)) ? 1600 : 7000,
    )
    return () => clearInterval(id)
  }, [record?.id, jobs.filter((j) => ['queued', 'running'].includes(j.status)).length])
  function authorize(type, count = 1, selected, inputs = []) {
    if (type === 'local-speech' || type === 'export') return { source: 'local', profileId: 'local' }
    const route = selected || defaultRoute({ capabilities }, type)
    const { source: src } = route
    const { available, provider, profile } = routeInfo({ user, capabilities }, type, route)
    if (!available) {
      open('models')
      throw Error('请先配置 ' + provider + ' 服务或选择可用的计费方式')
    }
    if (type === 'image' && profile?.edits === false && inputs.some(i => i.reference || i.references?.length))
      throw Error('所选服务不支持参考图，请改选模型或移除参考图')
    const cost = src === 'platform' ? count * costs[type] : 0
    if (cost > user.credits) {
      open('account')
      throw Error('平台额度不足')
    }
    const msg = src === 'personal' ? '使用个人密钥，费用由供应商收取' : '预计消耗 ' + cost + ' 点平台额度'
    if (
      !window.confirm(
        '向 ' +
          provider + (profile?.baseUrl ? ' (' + new URL(profile.baseUrl).host + ')' : '') + ' · ' + route.model +
          ' 提交本次输入和所选参考素材，共 ' +
          count +
          ' 个任务。' +
          msg +
          '，确认生成？',
      )
    )
      throw Error('已取消生成')
    return route
  }
  async function submit({ type, input, label, shotId, batchId, route, canvasNodeId, canvasSignature, agentActionId }, approved) {
    const { source, model, profileId, profileVersion } = approved || authorize(type, 1, route, [input])
    await flush()
    const job = await api('/jobs', 'POST', {
      id: uid(),
      projectId: record.id,
      type,
      source,
      profileId,
      profileVersion,
      canvasNodeId,
      canvasSignature,
      agentActionId,
      input: { episodeId: canvasNodeId ? undefined : episode.id, ...input, model },
      batchId,
      shotId,
      label,
    })
    if (db.record.id === record.id) setJobs((list) => [job, ...list.filter((j) => j.id !== job.id)])
    if (source === 'platform')
      api('/me')
        .then(setUser)
        .catch(() => {})
    return job
  }
  async function generate(request, approved) {
    const job = await submit(request, approved)
    return new Promise((resolve, reject) => waiters.set(job.id, { resolve, reject }))
  }
  async function applyAgent(id) {
    await flush()
    const previous = db.record
    if (previous.id !== record.id) throw Error('项目已切换')
    const response = await api('/agent/actions/' + id + '/confirm', 'POST', {})
    const saved = response.project
    if (saved && db.record === previous && saved.revision === previous.revision + 1) {
      hist.past = [...hist.past.slice(-39), previous.data]
      hist.future = []
      hist.agent = { id, before: previous.data, after: saved.data }
      db.burst = 0
      db.base = db.record = saved
      setRecord(saved)
    } else if (db.record.id === previous.id) {
      // Concurrent local edits must follow ordinary three-way reconciliation.
      await flush()
      await refresh()
    }
    return response
  }
  const remoteLock = (id) => locks.find((l) => l.shotId === id && l.userId !== user.id)
  const pendingComments = conflict
    ? Object.entries(record.data.reviews || {}).flatMap(([id, r]) =>
        (r.comments || [])
          .filter((c) => !db.base.data.reviews?.[id]?.comments?.some((old) => old.id === c.id))
          .map((c) => ({ ...c, shotId: id })),
      )
    : []
  async function recoverComments() {
    const latest = await api('/projects/' + record.id)
    const reviews = { ...latest.data.reviews }
    for (const { shotId, ...comment } of pendingComments) {
      if (!latest.data.episodes.some((e) => e.shots.some((s) => s.id === shotId)))
        throw Error('原镜头已删除，请先复制批注')
      const r = reviews[shotId] || {}
      const comments = r.comments || []
      if (!comments.some((c) => c.id === comment.id))
        reviews[shotId] = { ...r, comments: [...comments, comment] }
    }
    const saved = await api('/projects/' + record.id, 'PUT', {
      revision: latest.revision,
      data: { ...latest.data, reviews },
    })
    useRecord(saved, pos)
    notify('批注已保留，请重新核对当前版本')
  }
  const resolveConflict = async (copy) =>
    copy
      ? create({ ...db.record.data, name: db.record.data.name + ' · 本地副本' }, record.id)
      : useRecord(await api('/projects/' + record.id), pos)
  return {
    user,
    setUser,
    record,
    projects,
    project,
    episode,
    shot,
    readOnly,
    page: pos.page,
    boardTab: pos.boardTab,
    restoreSnapshot: (saved) => {
      if (db.record.id !== saved.id) return
      useRecord(saved, { page: 'overview', episodeId: episode.id })
      notify('快照已恢复，恢复前的内容已自动备份')
    },
    go,
    canvasFocus,
    locateNode: id => {
      setCanvasFocus(id ? { id } : null)
      if (id) go('canvas')
    },
    modal,
    open,
    close,
    toast,
    notify,
    error,
    status,
    flush,
    patch,
    patchStep: updates => {
      db.burst = 0
      patch(updates)
      db.burst = 0
    },
    editCanvas: (canvas, typing = false) => {
      if (db.record.id !== record.id || !['owner', 'editor'].includes(db.record.role)) return
      if (!typing) db.burst = 0
      apply({ ...db.record.data, canvas })
      if (!typing) db.burst = 0
    },
    patchEpisode,
    change,
    hist,
    undo,
    jobs,
    updateJobs,
    openTasks,
    taskScope,
    members,
    remoteLock,
    refresh,
    switchTo,
    create,
    generate,
    submit,
    applyAgent,
    currentRevision: () => db.record.id === record.id ? db.record.revision : null,
    canUndoAgent: id => hist.agent?.id === id && hist.agent.after === record.data &&
      hist.past.at(-1) === hist.agent.before,
    authorize,
    upload,
    conflict,
    capabilities,
    refreshModels: async () => setCapabilities(await loadModels(user)),
    currentProject: () => db.record.data,
    pendingComments,
    recoverComments,
    resolveConflict,
  }
}
