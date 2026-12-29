import { randomUUID } from 'node:crypto'
import { existsSync, linkSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { raw } from 'express'
import { validateCanvas } from '@manmu/core/canvas'
import { shotReferenceKey } from '@manmu/core/character'
import { check } from './store.mjs'
import { normalizeLegacy, resetApprovals, saveReviews } from './reviews.mjs'
import { captureSnapshot, snapshotRoutes } from './snapshots.mjs'

const mediaTypes = new Map(Object.entries({
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm',
  'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/ogg': '.ogg',
  'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/webm': '.webm', 'audio/flac': '.flac',
}))

export const editRoles = ['owner', 'editor']
const memberRoles = ['editor', 'reviewer', 'viewer']
const loadProject = `SELECT p.*,m.role,EXISTS(
    SELECT 1 FROM members t WHERE t.projectId=p.id AND t.role IN ('editor','reviewer')
  ) contributors FROM projects p JOIN members m ON m.projectId=p.id WHERE m.userId=?`
function decoded({ contributors, ...row }) {
  const data = JSON.parse(row.data)
  if (contributors) data.teamReview = true
  normalizeLegacy(data, row.revision, row.updatedAt)
  return { ...row, data }
}

export function readProject(store, userId, id, roles) {
  check(typeof id === 'string', 400, '请指定项目')
  const row = store.get(loadProject + ' AND p.id=?', userId, id)
  check(row, 404, '项目不存在或无权访问')
  check(!roles || roles.includes(row.role), 403, '当前成员无操作权限')
  return decoded(row)
}

const linkId = value => typeof value === 'string' && !!value && !Object.hasOwn(Object.prototype, value)

function checkScriptLinks(links) {
  check(Array.isArray(links), 400, '剧本关联列表无效')
  const ids = new Set(), shots = new Set()
  for (const link of links) {
    const row = link?.row
    check(linkId(link?.id) && !ids.has(link.id) && linkId(link.shotId) && !shots.has(link.shotId) &&
      (link.mode === 'rules' || link.mode === 'ai') && (link.paired === undefined || typeof link.paired === 'boolean') &&
      ['scene', 'description', 'speaker', 'dialogue', 'framing', 'motion'].every(key => typeof row?.[key] === 'string') &&
      Number.isFinite(row.duration) && row.duration > 0, 400, '剧本关联数据无效或重复')
    ids.add(link.id)
    shots.add(link.shotId)
  }
}

function validData(data) {
  check(data && typeof data === 'object' && !Array.isArray(data), 400, '缺少项目内容')
  check(data.budget == null || (Number.isFinite(data.budget) && data.budget >= 0), 400, '项目预算无效')
  for (const key of ['trash', 'archive', 'teamReview']) {
    check(data[key] === undefined || typeof data[key] === 'boolean', 400, '项目设置无效')
  }
  check(data.reviews === undefined || (data.reviews && typeof data.reviews === 'object' && !Array.isArray(data.reviews)),
    400, '审片记录无效')
  check(Array.isArray(data.episodes), 400, '剧集结构无效')
  const episodes = new Set()
  const shots = new Set()
  for (const ep of data.episodes) {
    check(typeof ep?.id === 'string' && ep.id && !episodes.has(ep.id) && Array.isArray(ep.shots), 400, '剧集结构无效')
    episodes.add(ep.id)
    if (ep.scriptLinks !== undefined) checkScriptLinks(ep.scriptLinks)
    for (const shot of ep.shots) {
      check(typeof shot?.id === 'string' && shot.id && !Object.hasOwn(Object.prototype, shot.id) &&
        !shots.has(shot.id), 400, '镜头编号无效或重复')
      shots.add(shot.id)
    }
  }
  if (data.shotLinks !== undefined) {
    check(data.shotLinks && typeof data.shotLinks === 'object' && !Array.isArray(data.shotLinks),
      400, '画布分镜关联表无效')
    // Removed nodes or shots may still be restored through undo or a snapshot.
    for (const [nodeId, link] of Object.entries(data.shotLinks)) {
      const node = data.canvas?.nodes?.[nodeId]
      check(linkId(nodeId) && linkId(link?.episodeId) && linkId(link.shotId) &&
        ['description', 'image', 'video'].includes(link.field) && typeof link.base === 'string' &&
        (!node || node.kind === (link.field === 'description' ? 'text' : link.field)),
        400, '画布分镜关联数据无效')
    }
  }
}

export function checkCanvas(store, projectId, art, canvas) {
  if (canvas === undefined) return
  try {
    validateCanvas(canvas)
  } catch (err) {
    check(false, 400, err.message)
  }
  // Check historical results too, including media that is not currently selected.
  const resolve = assetResolver(store, projectId, art)
  const urls = new Set()
  for (const node of Object.values(canvas.nodes)) {
    for (const result of node.results) {
      if (result.url) urls.add(result.url)
    }
  }
  for (const url of urls) resolve(url)
}

// A duplicated project keeps its own file references even after memberships diverge.
function duplicate(store, projectId, copyFrom, source, body) {
  const replacements = new Map()
  const remapped = body.replace(/\/api\/files\/([\da-f-]+\.[a-z0-9]+)/g, (url, old) => {
    if (replacements.has(old)) return replacements.get(old)
    check(store.get('SELECT 1 FROM files WHERE projectId=? AND filename=?', copyFrom, old), 404, '原项目素材缺失')
    const name = randomUUID() + extname(old)
    linkSync(join(store.files, old), join(store.files, name))
    store.run('INSERT INTO files VALUES(?,?)', name, projectId)
    replacements.set(old, '/api/files/' + name)
    return replacements.get(old)
  })
  if (!replacements.size || !Array.isArray(source.assets)) return remapped
  const copy = JSON.parse(remapped)
  // File IDs change on copy. Only rebase matching references, never clear a pre-existing stale warning.
  for (const [i, episode] of source.episodes.entries()) {
    for (const [j, shot] of episode.shots.entries()) {
      if (!shot.imageReferenceKey || shot.imageReferenceKey !== shotReferenceKey(source, shot)) continue
      const target = copy.episodes[i].shots[j]
      target.imageReferenceKey = shotReferenceKey(copy, target)
    }
  }
  return JSON.stringify(copy)
}

function findShots(data) {
  return new Map(data.episodes?.flatMap(ep => ep.shots.map(shot => [shot.id, [ep.id, shot]])))
}

export function projects(api, store, art) {
  const { get, run, all, atomic } = store
  const read = (req, roles) => readProject(store, req.user.id, req.params.id, roles)
  function checkLocks(project, userId, data) {
    const locks = all('SELECT * FROM locks WHERE projectId=? AND userId!=? AND expiresAt>?',
      project.id, userId, Date.now())
    if (!locks.length) return
    const before = findShots(project.data)
    const after = findShots(data)
    for (const { shotId } of locks) {
      check(isDeepStrictEqual(before.get(shotId), after.get(shotId)), 409, '其他人正在编辑此镜头')
    }
  }
  snapshotRoutes(api, store, { read, validData, checkLocks, checkCanvas, assetResolver, art })
  // Persist inferred team rules before removing or demoting a legacy project's last contributor.
  function enableTeam(project) {
    run(`UPDATE projects SET data=?, revision=revision+1, updatedAt=?
      WHERE id=? AND json_extract(data,'$.teamReview') IS NOT 1`,
      JSON.stringify({ ...project.data, teamReview: true }), Date.now(), project.id)
  }

  api.get('/projects', (req, res) => {
    res.json(all(loadProject + ' ORDER BY p.updatedAt DESC', req.user.id).map(decoded))
  })
  api.post('/projects', (req, res) => {
    const { data, copyFrom } = req.body || {}
    validData(data)
    resetApprovals(data)
    if (copyFrom && readProject(store, req.user.id, copyFrom, editRoles).data.teamReview) data.teamReview = true
    const id = randomUUID()
    checkCanvas(store, copyFrom || id, art, data.canvas)
    const body = JSON.stringify(data)
    atomic(() => {
      run('INSERT INTO projects(id,data,updatedAt) VALUES(?,?,?)', id, body, Date.now())
      run("INSERT INTO members VALUES(?,?,'owner')", id, req.user.id)
      if (copyFrom) run('UPDATE projects SET data=? WHERE id=?',
        duplicate(store, id, copyFrom, data, body), id)
    })
    res.json(readProject(store, req.user.id, id))
  })
  api.get('/projects/:id', (req, res) => res.json(read(req)))
  api.put('/projects/:id', (req, res) => {
    const project = read(req, [...editRoles, 'reviewer'])
    const { data, revision } = req.body || {}
    validData(data)
    check(revision === project.revision, 409, '项目已被其他人更新，请刷新并重新应用修改')
    if (project.role !== 'owner') {
      for (const field of ['budget', 'archive', 'trash', 'teamReview']) {
        check(data[field] === project.data[field], 403, '仅项目所有者可修改预算、归档、回收站或团队审片规则')
      }
    }
    check(!project.data.teamReview || data.teamReview === true, 403, '团队审片启用后不能关闭')
    if (project.role === 'reviewer') {
      const { reviews, ...prev } = project.data
      const { reviews: changed, ...next } = data
      check(isDeepStrictEqual(prev, next), 403, '审核者只能提交审核意见')
    } else checkLocks(project, req.user.id, data)
    checkCanvas(store, project.id, art, data.canvas)
    saveReviews(project, data, req.user.username)
    atomic(() => {
      captureSnapshot(store, project)
      const result = run('UPDATE projects SET data=?, revision=revision+1, updatedAt=? WHERE id=? AND revision=?',
        JSON.stringify(data), Date.now(), project.id, revision)
      check(result.changes, 409, '保存冲突，请刷新项目')
    })
    res.json(read(req))
  })

  api.get('/projects/:id/members', (req, res) => {
    const project = read(req)
    res.json(all(`SELECT u.id,u.username,m.role FROM members m JOIN users u ON m.userId=u.id
      WHERE m.projectId=? ORDER BY m.rowid`, project.id))
  })
  api.post('/projects/:id/members', (req, res) => {
    const project = read(req, ['owner'])
    const { username, role } = req.body || {}
    check(memberRoles.includes(role) && typeof username === 'string', 400, '成员名或权限无效')
    const target = get('SELECT id,username FROM users WHERE username=? AND password IS NOT NULL', username.trim())
    check(target, 404, '未找到该注册用户')
    check(target.id !== req.user.id, 409, '不能修改项目所有者')
    atomic(() => {
      if (role !== 'viewer' || project.data.teamReview) enableTeam(project)
      run('INSERT INTO members VALUES(?,?,?) ON CONFLICT(projectId,userId) DO UPDATE SET role=excluded.role',
        project.id, target.id, role)
      if (role !== 'editor') run('DELETE FROM locks WHERE projectId=? AND userId=?', project.id, target.id)
    })
    res.json({ ...target, role })
  })
  api.delete('/projects/:id/members/:userId', (req, res) => {
    const project = read(req, ['owner'])
    atomic(() => {
      if (project.data.teamReview) enableTeam(project)
      run("DELETE FROM members WHERE projectId=? AND userId=? AND role!='owner'", project.id, req.params.userId)
    })
    res.json({ ok: true })
  })

  api.get('/projects/:id/locks', (req, res) => {
    const project = read(req)
    res.json(all(`SELECT l.shotId,l.userId,u.username,l.expiresAt FROM locks l
      JOIN users u ON l.userId=u.id WHERE l.projectId=? AND l.expiresAt>?`, project.id, Date.now()))
  })
  api.put('/projects/:id/locks/:shotId', (req, res) => {
    const project = read(req, editRoles)
    const { shotId } = req.params
    const { id, username } = req.user
    const now = Date.now()
    const expiresAt = now + 90000
    const result = run(`INSERT INTO locks VALUES(?,?,?,?)
      ON CONFLICT(projectId,shotId) DO UPDATE SET expiresAt=excluded.expiresAt,userId=excluded.userId
      WHERE locks.userId=excluded.userId OR locks.expiresAt<=?`, project.id, id, shotId, expiresAt, now)
    check(result.changes, 409, '该镜头正由其他人编辑')
    res.json({ shotId, userId: id, username, expiresAt })
  })
  api.delete('/projects/:id/locks/:shotId', (req, res) => {
    run('DELETE FROM locks WHERE projectId=? AND shotId=? AND userId=?',
      req.params.id, req.params.shotId, req.user.id)
    res.json({ ok: true })
  })

  api.post('/projects/:id/files', (req, res, next) => {
    read(req, editRoles)
    check(mediaTypes.has(req.get('content-type')?.split(';')[0]), 415, '请上传支持的图片、视频或音频格式')
    next()
  }, raw({type: () => true, limit: '150mb', inflate: false}), async (req, res) => {
    check(req.body?.length, 400, '空文件无法上传')
    const filename = randomUUID() + mediaTypes.get(req.get('content-type').split(';')[0])
    await writeFile(join(store.files, filename), req.body, { flag: 'wx' })
    run('INSERT INTO files VALUES(?,?)', filename, req.params.id)
    res.json({ url: '/api/files/' + filename })
  })
  api.get('/files/:filename', (req, res) => {
    const row = get(`SELECT 1 FROM files f JOIN members m ON m.projectId=f.projectId
      WHERE m.userId=? AND f.filename=?`, req.user.id, req.params.filename)
    check(row, 404, '文件不存在或无权访问')
    res.set('Content-Security-Policy', "default-src 'none'; media-src 'self'; sandbox")
    res.sendFile(req.params.filename, { root: store.files, cacheControl: false })
  })
}

export function assetResolver(store, projectId, art) {
  return url => {
    check(typeof url === 'string', 400, '无效素材路径')
    const builtin = url.match(/^\/art\/([a-z\d_-]+\.[a-z\d]+)$/i)
    if (builtin && existsSync(join(art, builtin[1]))) return join(art, builtin[1])
    const filename = url.match(/^\/api\/files\/([\da-f-]+\.[a-z0-9]+)$/)?.[1]
    check(filename && store.get('SELECT 1 FROM files WHERE filename=? AND projectId=?', filename, projectId)
      && existsSync(join(store.files, filename)), 404, '素材缺失或不在当前项目内')
    return join(store.files, filename)
  }
}
