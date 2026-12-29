import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { reviewSnapshot } from '@manmu/core/review'
import { saveReviews } from './reviews.mjs'
import { check } from './store.mjs'

const protectedKeys = ['budget', 'archive', 'trash', 'teamReview', 'reviews']
const fields = 'id, name, revision, kind, createdAt'
const writers = ['owner', 'editor']

// Store the last saved state before editing. Media are immutable project files;
// sessions, job history, membership, money and review decisions are not restorable.
export function captureSnapshot(store, project, kind = 'auto', name = '') {
  const { get, run } = store
  const now = Date.now()
  if (kind === 'auto' && get(`SELECT 1 FROM projectSnapshots
    WHERE projectId=? AND kind='auto' AND createdAt>? LIMIT 1`, project.id, now - 300000)) return
  if (kind === 'named') {
    check(get("SELECT count(*) n FROM projectSnapshots WHERE projectId=? AND kind='named'", project.id).n < 50,
      409, '已保存 50 个命名快照，请先删除不再需要的快照')
  }
  const data = { ...project.data }
  for (const key of protectedKeys) delete data[key]
  const row = { id: randomUUID(), name, revision: project.revision, kind, createdAt: now }
  run('INSERT INTO projectSnapshots(id,projectId,name,kind,revision,createdAt,data) VALUES(?,?,?,?,?,?,?)',
    row.id, project.id, name, kind, project.revision, now, JSON.stringify(data))
  if (kind !== 'named') {
    run(`DELETE FROM projectSnapshots WHERE id IN (
      SELECT id FROM projectSnapshots WHERE projectId=? AND kind=?
      ORDER BY createdAt DESC,rowid DESC LIMIT -1 OFFSET ?)`, project.id, kind, kind === 'auto' ? 30 : 10)
  }
  return row
}

function replaceOrInsert(items, saved, id) {
  const index = saved.findIndex(row => row.id === id)
  check(index >= 0, 404, '所选内容不在快照中')
  const copy = [...items]
  const current = items.findIndex(row => row.id === id)
  if (current === -1) copy.splice(index, 0, saved[index])
  else copy[current] = saved[index]
  return copy
}

function restoreData(live, saved, { scope, episodeId, shotId }) {
  const data = scope === 'project' ? { ...saved } : structuredClone(live)
  if (scope === 'project') {
    for (const key of protectedKeys) if (Object.hasOwn(live, key)) data[key] = live[key]
  } else {
    check(scope === 'episode' || scope === 'shot', 400, '请选择恢复范围')
    const original = saved.episodes.find(ep => ep.id === episodeId)
    check(original, 404, '该快照中没有指定剧集')
    if (scope === 'episode') {
      data.episodes = replaceOrInsert(data.episodes, saved.episodes, episodeId)
    } else {
      const target = data.episodes.find(ep => ep.id === episodeId)
      check(target, 409, '原剧集已移除，请先恢复该剧集')
      target.shots = replaceOrInsert(target.shots, original.shots, shotId)
    }
    // Bring back missing references only, never replace shared assets during a partial restore.
    const required = new Set(original.shots.filter(s => scope === 'episode' || s.id === shotId)
      .flatMap(s => s.assetIds || []))
    for (const asset of saved.assets || []) {
      if (required.has(asset.id) && !data.assets?.some(a => a.id === asset.id)) (data.assets ??= []).push(asset)
    }
  }
  const before = new Map(live.episodes.flatMap(ep => ep.shots.map(s => [s.id, { ep, s }])))
  const locked = new Set([...before].filter(([, ref]) => ref.s.locked).map(([id]) => id))
  for (const ep of data.episodes) {
    for (const shot of ep.shots) {
      const prior = before.get(shot.id)
      for (const key of ['assignee', 'locked']) {
        if (prior && Object.hasOwn(prior.s, key)) shot[key] = prior.s[key]
        else delete shot[key]
      }
      if (locked.has(shot.id) && equal(prior.s, shot)
        && equal(reviewSnapshot(live, prior.ep, prior.s), reviewSnapshot(data, ep, shot))) locked.delete(shot.id)
    }
  }
  check(!locked.size, 409, '恢复会影响已锁定镜头，请先解锁或缩小恢复范围')
  return data
}

export function snapshotRoutes(api, store, { read, validData, checkLocks, checkCanvas, assetResolver, art }) {
  const { get, run, all, atomic } = store
  const list = '/projects/:id/snapshots'
  const item = list + '/:snapshot'
  const find = (req, project) => {
    const row = get(`SELECT ${fields},data FROM projectSnapshots WHERE id=? AND projectId=?`,
      req.params.snapshot, project.id)
    check(row, 404, '快照不存在或已清理')
    return { ...row, data: JSON.parse(row.data) }
  }
  api.get(list, (req, res) => {
    const project = read(req, writers)
    res.json(all(`SELECT ${fields} FROM projectSnapshots WHERE projectId=? ORDER BY createdAt DESC,rowid DESC`, project.id))
  })
  api.post(list, (req, res) => {
    const name = req.body?.name
    check(typeof name === 'string' && name.trim() && name.trim().length <= 60, 400, '请输入 1 至 60 字的快照名称')
    res.json(atomic(() => {
      const project = read(req, writers)
      check(req.body.revision === project.revision, 409, '项目已更新，请刷新后创建快照')
      return captureSnapshot(store, project, 'named', name.trim())
    }))
  })
  api.get(item, (req, res) => res.json(find(req, read(req, writers))))
  api.delete(item, (req, res) => {
    const project = read(req, ['owner'])
    const result = run("DELETE FROM projectSnapshots WHERE projectId=? AND id=? AND kind='named'",
      project.id, req.params.snapshot)
    check(result.changes, 404, '指定命名快照不存在')
    res.json({ ok: true })
  })
  api.post(item + '/restore', (req, res) => {
    res.json(atomic(() => {
      const project = read(req, ['owner'])
      check(req.body?.revision === project.revision, 409, '项目已更新，请重新核对后恢复')
      const original = find(req, project)
      const data = restoreData(project.data, original.data, req.body)
      validData(data)
      checkLocks(project, req.user.id, data)
      checkCanvas(store, project.id, art, data.canvas)
      const resolve = assetResolver(store, project.id, art)
      const assets = new Set()
      const scan = value => {
        if (value && typeof value === 'object') Object.values(value).forEach(scan)
        else if (typeof value === 'string' && /^\/(?:api\/files\/[\da-f-]+|art\/[\w-]+)\.[a-z0-9]+$/i.test(value))
          assets.add(value)
      }
      scan(data)
      for (const url of assets) resolve(url)
      saveReviews(project, data, req.user.username)
      const body = JSON.stringify(data)
      check(Buffer.byteLength(body) <= 8 * 1024 * 1024 - 1024, 413, '项目数据过大，请缩小恢复范围')
      captureSnapshot(store, project, 'backup', '恢复前备份')
      run('UPDATE projects SET data=?,revision=revision+1,updatedAt=? WHERE id=?',
        body, Date.now(), project.id)
      return read(req)
    }))
  })
}
