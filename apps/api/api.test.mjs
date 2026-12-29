import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { canvasInput } from '@manmu/core/canvas'
import { pinAsset, referenceChanged, shotReferenceKey } from '@manmu/core/character'
import { createApp } from './index.mjs'
import { openStore } from './store.mjs'

async function workspace(t, handlers = {}, prepare) {
  const dir = await mkdtemp(join(tmpdir(), 'manmu-api-'))
  const env = { MANMU_DATA: dir, OPENAI_API_KEY: 'platform-openai', GEMINI_API_KEY: 'platform-gemini' }
  if (prepare) prepare(env)
  const app = await createApp({ env, ...handlers })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const root = 'http://127.0.0.1:' + server.address().port
  t.after(async () => {
    server.close()
    await once(server, 'close')
    await app.locals.close()
    await rm(dir, { force: true, recursive: true })
  })
  return () => {
    let cookie = ''
    return async (path, body, status = 200, method = body === undefined ? 'GET' : 'POST') => {
      const upload = Buffer.isBuffer(body)
      const result = await fetch(root + '/api' + path, {
        method, headers: { cookie, 'content-type': upload ? 'image/png' : 'application/json' },
        body: upload ? body : JSON.stringify(body),
      })
      cookie = result.headers.get('set-cookie')?.split(';')[0] || cookie
      const text = await result.text()
      assert.equal(result.status, status, method + ' ' + path + ': ' + text)
      return result.headers.get('content-type').includes('json') ? JSON.parse(text) : text
    }
  }
}

const credentials = { username: 'studio', password: 'manmu-password' }
const data = { episodes: [{ id: 'A', shots: [{ id: 'shot', prompt: '城市' }] }], budget: 10 }

test('Project save validates storyboard and canvas links without blocking undoable removals', async t => {
  const client = await workspace(t)
  const owner = client()
  await owner('/register', credentials)
  const row = { scene: 'A', description: '城市', dialogue: '', speaker: '', duration: 3, framing: '远景', motion: '固定' }
  const link = { id: 'source', shotId: 'shot', mode: 'rules', row }
  const shotLinks = { text: { episodeId: 'A', shotId: 'shot', field: 'description', base: '城市' } }
  const episodes = [{ ...data.episodes[0], scriptLinks: [link] }]
  const project = await owner('/projects', { data: { episodes, shotLinks } })
  const path = '/projects/' + project.id
  for (const scriptLinks of [{}, [null], [link, link], [{ ...link, row: undefined }], [{ ...link, mode: 'unknown' }]]) {
    const edited = [{ ...episodes[0], scriptLinks }]
    await owner(path, { ...project, data: { episodes: edited } }, 400, 'PUT')
  }
  for (const invalid of [[], { text: null }, { text: { ...shotLinks.text, field: 'locked' } }]) {
    await owner(path, { ...project, data: { episodes, shotLinks: invalid } }, 400, 'PUT')
  }
  project.data.episodes[0].shots = []
  await owner(path, project, 200, 'PUT')
})

test('Snapshots preserve current reviews, permissions and budget; partial and full recovery are reversible', async t => {
  const client = await workspace(t)
  const owner = client(), editor = client(), outsider = client()
  await owner('/register', credentials)
  const { username } = await editor('/register', { ...credentials, username: 'editor' })
  const { id } = await owner('/projects', { data: {
    ...data, episodes: [{ id: 'A', script: '初稿', shots: [{ id: 'shot', description: '城市' }] },
      { id: 'B', shots: [{ id: 'other' }] }],
  } })
  const path = '/projects/' + id
  const list = path + '/snapshots'
  await owner(path + '/members', { username, role: 'editor' })
  const project = await owner(path)
  const { url } = await owner(path + '/files', Buffer.from('media'))
  project.data.episodes[0].shots[0].image = url
  let current = await owner(path, project, 200, 'PUT')
  current.data.reviews = { shot: { status: '已通过' } }
  current = await owner(path, current, 200, 'PUT')
  const named = await editor(list, { name: '初稿', revision: current.revision })
  const item = list + '/' + named.id
  const restore = item + '/restore'
  await outsider('/me')
  await outsider(item, undefined, 404)
  await editor(restore, { scope: 'project', revision: current.revision }, 403)
  await editor(item, undefined, 403, 'DELETE')
  const next = current.data
  next.budget = 300
  next.episodes[1].shots[0].description = '无关镜头'
  next.episodes[0].script = '终稿'
  next.episodes[0].shots[0] = { id: 'shot', description: '树林', locked: true }
  current = await owner(path, current, 200, 'PUT')
  assert.equal((await owner(list)).filter(s => s.kind === 'auto').length, 1)
  assert.equal(current.data.reviews.shot.status, '待复核')
  await owner(restore, { revision: current.revision, scope: 'project' }, 409)
  current.data.episodes[0].shots[0].locked = false
  current = await owner(path, current, 200, 'PUT')
  await owner(restore, { revision: named.revision, scope: 'project' }, 409)
  await editor(path + '/locks/shot', {}, 200, 'PUT')
  await owner(restore, { revision: current.revision, scope: 'episode', episodeId: 'A' }, 409)
  await editor(path + '/locks/shot', undefined, 200, 'DELETE')
  const restored = await owner(restore, { revision: current.revision, scope: 'shot', episodeId: 'A', shotId: 'shot' })
  assert.equal(restored.data.episodes[0].shots[0].image, url)
  assert.equal(await owner(url.slice(4)), 'media')
  assert.equal(restored.data.episodes[0].script, '终稿')
  assert.equal(restored.data.episodes[1].shots[0].description, '无关镜头')
  assert.equal(restored.data.reviews.shot.status, '待复核')
  const [backup] = await owner(list)
  assert.equal(backup.kind, 'backup')
  const episode = await owner(restore, { revision: restored.revision, scope: 'episode', episodeId: 'A' })
  assert.equal(episode.data.episodes[0].script, '初稿')
  assert.equal(episode.data.episodes[1].shots[0].description, '无关镜头')
  const full = await owner(restore, { revision: episode.revision, scope: 'project' })
  assert.equal(full.data.budget, 300)
  assert.equal(full.data.teamReview, true)
  assert.equal(full.data.reviews.shot.status, '待复核')
  assert.equal(full.data.episodes[1].shots[0].description, undefined)
  const recovered = await owner(list + '/' + backup.id + '/restore', { revision: full.revision, scope: 'project' })
  assert.deepEqual(recovered.data, current.data)
  await owner(item, undefined, 200, 'DELETE')
  await owner(item, undefined, 404)
})

test('Upgrading a guest keeps private projects and credits; roles, revision conflicts and locks are enforced', async t => {
  const client = await workspace(t)
  const a = client(), b = client()
  const guest = await a('/me')
  assert.equal(guest.guest, true)
  const project = await a('/projects', { data })
  const url = '/projects/' + project.id
  const owner = await a('/register', credentials)
  assert.equal(owner.id, guest.id)
  assert.equal(owner.credits, 300)
  assert.equal(owner.admin, true)
  const invited = await b('/register', { ...credentials, username: 'partner' })
  await b('/admin', undefined, 403)
  await b(url, undefined, 404)
  await a('/admin/credits', { userId: invited.id, amount: 10 })
  assert.equal((await b('/me')).credits, 310)
  await a(url + '/members', { username: invited.username, role: 'editor' })
  await a(url + '/locks/shot', {}, 200, 'PUT')
  await b(url + '/locks/shot', {}, 409, 'PUT')
  const edit = await b(url)
  edit.data.episodes[0].shots[0].prompt = '夜景'
  await b(url, edit, 409, 'PUT')
  await a(url + '/locks/shot', undefined, 200, 'DELETE')
  const saved = await b(url, edit, 200, 'PUT')
  assert.equal(saved.revision, 3)
  await a(url, project, 409, 'PUT')
  await a(url + '/members', { username: invited.username, role: 'reviewer' })
  await b(url, { data, revision: 3 }, 403, 'PUT')
  saved.data.reviews = { shot: { status: '已通过', comments: [] } }
  await b(url, saved, 200, 'PUT')
  await a(url + '/members/' + invited.id, undefined, 200, 'DELETE')
  await b(url, undefined, 404)
  assert.equal((await a('/logout', {})).guest, true)
  await a(url, undefined, 404)
  await a('/login', { ...credentials, password: 'invalid' }, 401)
  await a('/login', credentials)
  assert.equal((await a(url)).revision, 4)
})

async function finished(api, id) {
  for (let n = 0; n < 100; ++n) {
    const job = await api('/jobs/' + id)
    if (!['running', 'queued'].includes(job.status)) return job
    await delay(10)
  }
  assert.fail('task did not complete')
}

const canvasNode = (id, kind, prompt = '') => ({ id, kind, prompt, title: id, x: 0, y: 0, results: [] })

test('Canvas saves enforce membership, graph, all file references, copy remapping and shot locks', async t => {
  const client = await workspace(t)
  const owner = client(), member = client()
  await owner('/register', credentials)
  const { username } = await member('/register', { ...credentials, username: 'artist' })
  const project = await owner('/projects', { data })
  const path = '/projects/' + project.id
  const art = await owner(path + '/files', Buffer.from('drawing'))
  const otherProject = await owner('/projects', { data })
  const foreign = await owner('/projects/' + otherProject.id + '/files', Buffer.from('other'))
  const node = canvasNode('n', 'image')
  node.results = [{ id: 'r', at: 1, url: foreign.url }, { id: 's', at: 2, url: '/art/1.jpg' }]
  node.current = 's'
  const canvas = { version: 1, nodes: { n: node }, edges: {} }
  project.data.canvas = canvas
  await owner(path, project, 404, 'PUT')
  node.results[0].url = art.url
  await owner('/projects', { data: project.data }, 404)
  canvas.edges.bad = { id: 'bad', source: 'absent', target: 'n', order: 1 }
  await owner(path, project, 400, 'PUT')
  delete canvas.edges.bad
  const saved = await owner(path, project, 200, 'PUT')
  assert.deepEqual(saved.data.canvas, canvas)
  const copy = await owner('/projects', { data: saved.data, copyFrom: project.id })
  const copied = copy.data.canvas.nodes.n.results
  assert.notEqual(copied[0].url, art.url)
  assert.equal(await owner(copied[0].url.slice(4)), 'drawing')
  assert.equal(copied[1].url, '/art/1.jpg')
  await owner(path + '/members', { username, role: 'reviewer' })
  const edit = await member(path)
  edit.data.canvas.nodes.n.x = 100
  await member(path, edit, 403, 'PUT')
  await owner(path + '/members', { username, role: 'editor' })
  await owner(path + '/locks/shot', {}, 200, 'PUT')
  edit.data.episodes[0].shots[0].image = art.url
  await member(path, edit, 409, 'PUT')
  delete edit.data.episodes[0].shots[0].image
  await member(path, edit, 200, 'PUT')
})

test('Canvas tasks preserve input identity, recover as project history and never run for missing nodes', async t => {
  const calls = []
  const client = await workspace(t, {
    generate: async ({ payload }) => {
      calls.push(payload.prompt)
      if (calls.length === 1) throw Error('生成失败')
      return { text: payload.prompt }
    },
  })
  const owner = client(), member = client()
  await owner('/register', credentials)
  const { username } = await member('/register', { ...credentials, username: 'observer' })
  const canvas = {
    version: 1,
    nodes: { a: canvasNode('a', 'text', '场景'), b: canvasNode('b', 'copy', '山谷'), c: canvasNode('c', 'copy') },
    edges: { e: { id: 'e', source: 'a', target: 'b', order: 1 } },
  }
  const { id } = await owner('/projects', { data: { ...data, canvas } })
  const path = '/projects/' + id
  const jobs = path + '/canvas-jobs'
  const { input, signature } = canvasInput(canvas, 'b')
  const request = { projectId: id, id: 'copyjob', type: 'text', source: 'platform', batchId: 'batch',
    input: { ...input, episodeId: 'A' }, canvasNodeId: 'b', canvasSignature: signature }
  await owner('/jobs', { ...request, canvasNodeId: 'missing' }, 409)
  await owner('/jobs', { ...request, canvasNodeId: 'a' }, 400)
  await owner('/jobs', { ...request, type: 'image' }, 400)
  await owner('/jobs', { ...request, shotId: 'shot' }, 400)
  await owner('/jobs', { ...request, canvasSignature: 'stale' }, 409)
  await owner('/jobs', { ...request, input: { prompt: 'wrong' } }, 409)
  assert.equal((await owner('/me')).credits, 300)
  const job = await owner('/jobs', request)
  assert.equal(job.canvasNodeId, 'b')
  assert.equal(job.canvasSignature, signature)
  assert.equal(job.episodeId, null)
  assert.equal((await finished(owner, job.id)).status, 'failed')
  await owner('/jobs', { ...request, canvasNodeId: 'c' }, 409)
  await member(jobs, undefined, 404)
  await owner(path + '/members', { username, role: 'viewer' })
  await member('/jobs', { ...request, id: 'forbidden' }, 403)
  assert.deepEqual(await member(jobs + '?nodeId=c'), [])
  assert.equal((await member(jobs))[0].id, job.id)
  await member(jobs + '?nodeId=invalid!', undefined, 400)
  const edit = await owner(path)
  edit.data.canvas = { version: 1, nodes: {}, edges: {} }
  const cleared = await owner(path, edit, 200, 'PUT')
  await owner('/jobs/' + job.id + '/retry', {}, 409)
  await owner(path + '/tasks/retry-failed', { batchId: 'batch', requestId: 'r' }, 409)
  assert.equal((await owner('/me')).credits, 300)
  canvas.nodes.a.prompt = '改写'
  cleared.data.canvas = canvas
  await owner(path, cleared, 200, 'PUT')
  const retry = await owner(path + '/tasks/retry-failed', { batchId: 'batch', requestId: 'r' })
  assert.equal(retry.count, 1)
  assert.equal((await finished(owner, job.id)).status, 'success')
  assert.deepEqual(calls, [input.prompt, input.prompt])
  const [restored] = await member(jobs + '?nodeId=b')
  assert.equal(restored.canvasSignature, signature)
  assert.equal(restored.result.text, input.prompt)
  assert.equal(restored.input, undefined)
  assert.equal((await owner(path + '/tasks')).items[0].canvasNodeId, 'b')
})

test('Preflight checks project membership and reports inaccessible and corrupt artwork per shot', async t => {
  const client = await workspace(t)
  const owner = client(), other = client()
  await owner('/register', credentials)
  const member = await other('/register', { ...credentials, username: 'observer' })
  const { id } = await owner('/projects', { data })
  const path = '/projects/' + id
  const episode = path + '/episodes/A/preflight'
  await other(episode, undefined, 404)
  await owner(path + '/episodes/unknown/preflight', undefined, 404)
  await owner(episode + '?format=html', undefined, 400)
  await owner(episode + '?format=mp4&fps=0', undefined, 400)
  const src = await owner('/projects', { data })
  const inaccessible = await owner('/projects/' + src.id + '/files', Buffer.from('private'))
  const corrupt = await owner(path + '/files', Buffer.from('corrupt PNG'))
  const shots = [corrupt.url, inaccessible.url, ''].map((image, index) => ({
    id: 's' + index, duration: 1, image, dialogue: '对话',
  }))
  const update = await owner(path, {
    revision: 1, data: { episodes: [{ id: 'A', shots }] },
  }, 200, 'PUT')
  await owner(path + '/members', { username: member.username, role: 'viewer' })
  const report = await other(episode + '?format=mp4&fps=24')
  assert.equal(report.revision, update.revision)
  for (const [shotId, code] of [['s0', 'INVALID_VISUAL'], ['s1', 'INVALID_VISUAL'], ['s2', 'MISSING_VISUAL']]) {
    assert(report.issues.some(i => i.shotId === shotId && i.code === code && i.severity === 'error' && i.message))
  }
  assert(!JSON.stringify(report).includes(inaccessible.url))
  const srt = await other(episode + '?format=srt')
  assert(!srt.issues.some(i => i.severity === 'error'))
  await other('/jobs', {
    id: 'blocked', type: 'export', source: 'local', projectId: id, input: { episodeId: 'A' },
  }, 403)
  assert.deepEqual(await owner('/jobs'), [])
})

test('Only the reviewed revision can be queued; retries use the immutable snapshot', async t => {
  const client = await workspace(t)
  const a = client()
  await a('/me')
  const sample = line => ({
    name: '测试项目', ratio: '9:16',
    episodes: [{ id: 'A', shots: [{ id: 's', duration: 1, dialogue: line, image: '/art/1.jpg' }] }],
  })
  const { id } = await a('/projects', { data: sample('原稿') })
  const path = '/projects/' + id
  const check = path + '/episodes/A/preflight'
  const { revision } = await a(check + '?format=srt')
  const revised = await a(path, { revision, data: sample('定稿') }, 200, 'PUT')
  const input = { episodeId: 'A', format: 'srt', revision }
  const req = { id: 'subtitles', projectId: id, source: 'local', type: 'export', input }
  await a('/jobs', req, 409)
  assert.deepEqual(await a('/jobs'), [])
  const confirmed = await a(check + '?format=srt')
  input.revision = confirmed.revision
  await a('/jobs', req)
  await a(path, { revision: revised.revision, data: sample('新稿') }, 200, 'PUT')
  const result = await finished(a, req.id)
  assert.equal(result.status, 'success', result.error)
  const subtitle = await a(result.result.url.slice(4))
  assert.match(subtitle, /定稿/)
  assert.doesNotMatch(subtitle, /新稿/)
  assert.deepEqual(await a('/jobs', req), result)
  assert.equal((await a('/jobs')).length, 1)
})

test('Project copies rebase current and pinned file references without clearing stale warnings', async t => {
  const client = await workspace(t)
  const owner = client()
  await owner('/me')
  const project = await owner('/projects', { data })
  const path = '/projects/' + project.id
  const { url } = await owner(path + '/files', Buffer.from('portrait'))
  const character = { id: 'lead', name: '主角', type: '角色', character: { front: url } }
  const source = project.data
  source.assets = [character]
  const shots = source.episodes[0].shots = ['synced', 'pinned', 'stale', 'legacy'].map(id => ({
    id, assetIds: ['lead'], image: url, referenceImage: url,
  }))
  shots[1].bindings = { lead: pinAsset(character) }
  shots[2].imageReferenceKey = shotReferenceKey(source, shots[2])
  character.description = '新发型'
  for (const shot of shots.slice(0, 2)) shot.imageReferenceKey = shotReferenceKey(source, shot)
  const saved = await owner(path, project, 200, 'PUT')
  const { data: copy } = await owner('/projects', { copyFrom: project.id, data: saved.data })
  const copied = copy.episodes[0].shots
  assert.notEqual(copy.assets[0].character.front, url)
  assert.equal(copied[1].bindings.lead.character.front, copy.assets[0].character.front)
  assert.deepEqual(copied.map(shot => referenceChanged(copy, shot)), [false, false, true, false])
  assert.equal(copied[2].imageReferenceKey, shots[2].imageReferenceKey)
  assert.equal(copied[3].imageReferenceKey, undefined)
  copy.assets[0].description = '又换了发型'
  assert.equal(referenceChanged(copy, copied[0]), true)
  assert.equal(referenceChanged(copy, copied[1]), false)
})

test('Private files stay within the project, including duplicates and export results', async t => {
  const client = await workspace(t, {
    async render({ episode, project, resolveFile, outputDir }) {
      assert.equal(episode.id, 'A')
      const path = join(outputDir, 'output.mp4')
      await writeFile(path, await readFile(resolveFile(project.cover)))
      return { path }
    },
  })
  const a = client(), b = client()
  await a('/me')
  await b('/me')
  const project = await a('/projects', { data })
  const url = '/projects/' + project.id
  const file = await a(url + '/files', Buffer.from('content'))
  assert.equal(await a(file.url.slice(4)), 'content')
  await b(file.url.slice(4), undefined, 404)
  const copy = await a('/projects', { copyFrom: project.id, data: { ...data, cover: file.url } })
  assert.notEqual(copy.data.cover, file.url)
  const job = { id: 'clip', input: { episodeId: 'A', confirmUnreviewed: true }, projectId: copy.id, source: 'local', type: 'export' }
  await a('/jobs', job)
  const output = await finished(a, job.id)
  assert.equal(output.status, 'success', output.error)
  assert.equal(await a(output.result.url.slice(4)), 'content')
  await b(output.result.url.slice(4), undefined, 404)
  await a(url, { revision: 1, data: { ...data, cover: copy.data.cover } }, 200, 'PUT')
  await a('/jobs', { ...job, id: 'invalid', projectId: project.id })
  assert.equal((await finished(a, 'invalid')).status, 'failed')
})

test('Batch reservations, idempotency, refunds and project cap', async t => {
  let errors = 3
  const client = await workspace(t, {
    async generate({ apiKey, onProgress }) {
      assert.equal(apiKey, 'platform-openai')
      onProgress(25)
      if (errors-- > 0) throw new Error('生成失败')
      return { text: 'done' }
    },
  })
  const a = client()
  await a('/register', credentials)
  const { id } = await a('/projects', { data: { ...data, budget: 60 } })
  const job = { type: 'text', source: 'platform', projectId: id, input: {prompt:'测试'} }
  const batch = Array.from({ length: 30 }, (_, i) => ({ ...job, id: 'job' + i }))
  await Promise.all(batch.map(body => a('/jobs', body)))
  const states = await Promise.all(batch.map(row => finished(a, row.id)))
  const failed = states.filter(row => row.status === 'failed')
  assert.equal(failed.length, 3)
  assert.equal((await a('/me')).credits, 246)
  for (const row of failed) {
    await a('/jobs/' + row.id + '/retry', {})
    assert.equal((await finished(a, row.id)).status, 'success')
  }
  await a('/jobs', batch[0])
  assert.equal((await a('/me')).credits, 240)
  await a('/jobs', { ...job, id: 'extra' }, 402)
  assert.equal((await a('/ledger')).reduce((sum, entry) => sum + entry.amount, 0), 240)
  assert.equal((await a('/jobs')).length, 30)
})

test('BYOK credentials are isolated by provider, never returned or silently replaced', async t => {
  const used = []
  const client = await workspace(t, {
    async generate({ apiKey }) {
      used.push(apiKey)
      return { text: 'done' }
    },
  })
  const a = client()
  await a('/register', credentials)
  const { id } = await a('/projects', { data })
  const task = { id: 'v1', type: 'video', source: 'personal', projectId: id, input: {} }
  const me = await a('/key', { key: 'personal-openai' }, 200, 'PUT')
  assert(me.hasKey && !me.hasGeminiKey && !JSON.stringify(me).includes('personal-openai'))
  await a('/jobs', task, 400)
  await a('/key', { key: 'personal-gemini', provider: 'gemini' }, 200, 'PUT')
  await a('/jobs', task)
  await finished(a, task.id)
  await a('/jobs', { ...task, type: 'image', id: 'i1' })
  await finished(a, 'i1')
  await a('/key?provider=gemini', undefined, 200, 'DELETE')
  await a('/jobs', { ...task, id: 'v2' }, 400)
  assert.deepEqual(used, ['personal-gemini', 'personal-openai'])
  assert.equal((await a('/me')).credits, 300)
})

test('Project history, task filters, team access and channel usage are independent of the legacy 250 job window', async t => {
  const client = await workspace(t, {
    async generate() { return { text: 'done' } },
  })
  const a = client(), b = client()
  const owner = await a('/register', credentials)
  const partner = await b('/register', { ...credentials, username: 'member' })
  const { id } = await a('/projects', { data })
  const base = '/projects/' + id
  await b(base + '/production', undefined, 404)
  await b(base + '/tasks', undefined, 404)
  await a(base + '/members', { username: partner.username, role: 'editor' })
  await b('/key', { key: 'partner-secret' }, 200, 'PUT')
  const task = { type: 'text', projectId: id, source: 'personal', batchId: 'group', shotId: 'shot',
    input: { prompt: 'private-prompt', model: 'model-v1' } }
  await b('/jobs', { ...task, id: 'byok' })
  await finished(b, 'byok')
  const local = { type: 'local-speech', projectId: id, source: 'local', input: { episodeId: 'B' } }
  for (let n = 0; n < 251; n++) await a('/jobs', { ...local, id: 'local' + n })
  await finished(a, 'local250')
  const platform = await a('/jobs', { ...task, id: 'credit', source: 'platform' })
  assert.equal(platform.episodeId, 'A')
  assert.equal(platform.model, 'model-v1')
  assert.equal(platform.batchId, 'group')
  await finished(a, 'credit')
  await a(base, { revision: 2, data: { ...data, teamReview: true, episodes: [] } }, 200, 'PUT')
  const report = await b(base + '/production')
  assert.equal(report.budget, 10)
  assert.deepEqual(report.totals, {
    total: 253, success: 253, failed: 0, running: 0, queued: 0, canceled: 0,
    platform: 1, spent: 2, reserved: 0, personal: 1, local: 251,
  })
  assert.equal(report.members.find(user => user.userId === owner.id).total, 252)
  assert.equal(report.episodes.find(ep => ep.episodeId === 'A').success, 2)
  assert.equal(report.types.find(kind => kind.type === 'text').personal, 1)
  const filtered = await a(base + '/tasks?status=success&batchId=group&type=text&episodeId=A&limit=1&page=2')
  assert.equal(filtered.total, 2)
  assert.equal(filtered.items.length, 1)
  assert.equal(filtered.items[0].username, 'member')
  assert(!JSON.stringify(filtered).includes('private-prompt'))
  assert(!JSON.stringify(filtered).includes('partner-secret'))
  assert(!('input' in filtered.items[0] || 'snapshot' in filtered.items[0]))
  assert.equal((await b(base + '/tasks?mine=true')).total, 1)
  await b(base + '/tasks?limit=101', undefined, 400)
  await a(base + '/members/' + partner.id, undefined, 200, 'DELETE')
  await b(base + '/tasks?mine=1', undefined, 404)
})

test('Team batch retry selects only caller failures, rolls back on budget limits and deduplicates requests', async t => {
  let fail = true
  const client = await workspace(t, {
    async generate({ payload }) {
      if (fail && payload.fail) throw Error('无法生成')
      return { text: 'result' }
    },
  })
  const a = client(), b = client()
  await a('/register', credentials)
  const member = await b('/register', { ...credentials, username: 'colleague' })
  const project = await a('/projects', { data })
  const base = '/projects/' + project.id
  const retry = base + '/tasks/retry-failed'
  const body = { batchId: 'first', requestId: 'retry-one' }
  await b(retry, body, 404)
  await a(base + '/members', { username: member.username, role: 'editor' })
  const task = { batchId: 'first', projectId: project.id, type: 'text', source: 'platform', input: { fail: true } }
  for (const id of ['one', 'two', 'colleague', 'success', 'unrelated']) {
    const submitter = id === 'colleague' ? b : a
    await submitter('/jobs', { ...task, id, batchId: id === 'unrelated' ? 'second' : 'first',
      input: { fail: id !== 'success' } })
    await finished(submitter, id)
  }
  const page = await a(base + '/tasks?batchId=first&limit=1')
  assert.equal(page.failed, 3)
  assert.equal(page.items[0].batchFailed, 2)
  assert.equal(page.items[0].batchCost, 4)
  assert.equal((await b(base + '/tasks?mine=1')).items[0].batchFailed, 1)
  await a(base + '/members', { username: member.username, role: 'reviewer' })
  await b(retry, body, 403)
  await a(base, { data: { ...data, teamReview: true, budget: 4 }, revision: 2 }, 200, 'PUT')
  const ledger = await a('/ledger')
  await a(retry, body, 402)
  assert.deepEqual(await a('/ledger'), ledger)
  assert.equal((await a(base + '/tasks')).failed, 4)
  await a(base, { data: { ...data, teamReview: true }, revision: 3 }, 200, 'PUT')
  fail = false
  const response = await a(retry, body)
  assert.deepEqual(response, { count: 2, cost: 4, jobIds: ['one', 'two'] })
  for (const id of response.jobIds) assert.equal((await finished(a, id)).status, 'success')
  assert.deepEqual(await a(retry, body), response)
  await a(retry, { ...body, batchId: 'second' }, 409)
  assert.equal((await a('/me')).credits, 294)
  assert.equal((await a(base + '/tasks?status=failed')).total, 2)
})

test('Reserved credits and failed batch retries are atomic when user funds run out', async t => {
  const { promise, resolve } = Promise.withResolvers()
  const client = await workspace(t, {
    async generate({ payload }) {
      if (payload.fail) throw Error('失败')
      await promise
      return { text: 'ok' }
    },
  }, env => { env.MANMU_INITIAL_CREDITS = '4' })
  const a = client()
  await a('/register', credentials)
  const { id } = await a('/projects', { data })
  const job = { projectId: id, type: 'text', source: 'platform', batchId: 'group' }
  const base = '/projects/' + id
  for (const id of ['a', 'b']) {
    await a('/jobs', { ...job, id, input: {fail:true} })
    await finished(a, id)
  }
  try {
    await a('/jobs', { ...job, id: 'hold', input: {} })
    const report = await a(base + '/production')
    assert.equal(report.totals.reserved, 2)
    assert.equal(report.totals.spent, 0)
    await a(base + '/tasks/retry-failed', { batchId: 'group', requestId: 'r1' }, 402)
    assert.equal((await a(base + '/tasks?status=active')).total, 1)
    assert.equal((await a('/me')).credits, 2)
  } finally {
    resolve()
  }
  await finished(a, 'hold')
  assert.equal((await a(base + '/production')).totals.spent, 2)
})

test('Legacy jobs backfill once and retain original episode associations after a restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'manmu-migration-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const env = { MANMU_DATA: dir }
  let db = openStore(env)
  db.run('DROP INDEX batchJobs')
  db.run('DROP INDEX episodeJobs')
  db.run('DROP INDEX canvasJobs')
  for (const field of ['batchId', 'model', 'episodeId', 'canvasNodeId', 'canvasSignature']) db.run('ALTER TABLE jobs DROP COLUMN ' + field)
  db.run("INSERT INTO users (id,username) VALUES ('u','user')")
  db.run("INSERT INTO projects (id,data,updatedAt) VALUES ('p',?,0)", JSON.stringify(data))
  const insert = "INSERT INTO jobs(id,userId,projectId,shotId,input,status,cost) VALUES (?,'u','p','shot',?,'success',2)"
  db.run(insert, 'auto', JSON.stringify({ model: 'story-v1' }))
  db.run(insert, 'explicit', JSON.stringify({ episodeId: 'B' }))
  db.close()
  db = openStore(env)
  db.run("UPDATE projects SET data=? WHERE id='p'", JSON.stringify({ episodes: [] }))
  db.close()
  db = openStore(env)
  try {
    assert.equal(db.get('SELECT count(*) n FROM jobs WHERE canvasNodeId IS NULL AND canvasSignature IS NULL').n, 2)
    assert.deepEqual(db.all('SELECT episodeId,model,batchId,cost FROM jobs ORDER BY rowid').map(row => ({ ...row })), [
      { episodeId: 'A', model: 'story-v1', batchId: null, cost: 2 },
      { episodeId: 'B', model: null, batchId: null, cost: 2 },
    ])
  } finally {
    db.close()
  }
})

test('Approvals are server-authored, immutable, and scoped to one shot version', async t => {
  const client = await workspace(t)
  const owner = client(), editor = client(), reviewer = client()
  await owner('/register', credentials)
  const artist = await editor('/register', { ...credentials, username: 'artist' })
  const manager = await reviewer('/register', { ...credentials, username: 'director' })
  const { id } = await owner('/projects', { data })
  const path = '/projects/' + id
  await owner(path + '/members', { username: artist.username, role: 'editor' })
  await owner(path + '/members', { username: manager.username, role: 'reviewer' })
  const initial = await editor(path)
  assert.equal(initial.data.teamReview, true)
  for (const changes of [{ budget: 0 }, { archive: true }, { trash: true }, { teamReview: false }]) {
    await editor(path, { ...initial, data: { ...initial.data, ...changes } }, 403, 'PUT')
  }
  for (const status of ['已通过', '待修改']) {
    await editor(path, { ...initial, data: { ...initial.data, reviews: { shot: { status } } } }, 403, 'PUT')
  }
  const pending = { ...initial.data, reviews: { shot: { status: '已通过' } } }
  const dirty = structuredClone(pending)
  dirty.episodes[0].shots[0].dialogue = 'new'
  await owner(path, { revision: initial.revision, data: dirty }, 409, 'PUT')
  const accepted = await reviewer(path, { revision: initial.revision, data: pending }, 200, 'PUT')
  const verdict = accepted.data.reviews.shot
  assert.equal(verdict.approved.author, 'director')
  assert.equal(verdict.approved.revision, accepted.revision)
  assert.deepEqual(verdict.approved, verdict.history.at(-1))
  await reviewer(path, { revision: initial.revision, data: pending }, 409, 'PUT')
  const tamper = structuredClone(accepted)
  tamper.data.reviews.shot.approved.author = 'artist'
  await editor(path, tamper, 403, 'PUT')
  accepted.data.episodes[0].shots[0].locked = true
  accepted.data.episodes[0].shots[0].assignee = artist.id
  const locked = await editor(path, accepted, 200, 'PUT')
  assert.deepEqual(locked.data.reviews.shot, verdict)
  const comments = [{ id: 'c', text: '备注', author: 'fake', rev: initial.revision }]
  locked.data.reviews.shot.comments = comments
  const annotated = await reviewer(path, locked, 200, 'PUT')
  assert.deepEqual(annotated.data.reviews.shot.comments, [{ ...comments[0], author: 'director' }])
  const copy = await editor('/projects', { copyFrom: id, data: { ...annotated.data, teamReview: false } })
  assert.equal(copy.data.teamReview, true)
  assert.equal(copy.data.reviews.shot.status, '待复核')
  assert.equal(copy.data.reviews.shot.approved, undefined)
  annotated.data.episodes[0].shots[0].image = '/art/1.jpg'
  const changed = await owner(path, annotated, 200, 'PUT')
  const review = changed.data.reviews.shot
  assert.equal(review.status, '待复核')
  assert.equal(review.approved, undefined)
  assert.deepEqual(review.comments, annotated.data.reviews.shot.comments)
  assert.deepEqual(review.history.map(entry => entry.status), ['已通过', '待复核'])
  review.status = '已通过'
  const approvedAgain = await owner(path, changed, 200, 'PUT')
  const oldShot = approvedAgain.data.episodes[0].shots.pop()
  const deleted = await owner(path, approvedAgain, 200, 'PUT')
  deleted.data.episodes[0].shots.push(oldShot)
  const restored = await owner(path, deleted, 200, 'PUT')
  assert.equal(restored.data.reviews.shot.status, '待复核')
  assert.equal(restored.data.reviews.shot.approved, undefined)
})

test('Legacy team review is inferred on read and stays enabled after the final reviewer leaves', async t => {
  let env
  const client = await workspace(t, {}, settings => { env = settings })
  const owner = client(), reviewer = client()
  await owner('/register', credentials)
  const member = await reviewer('/register', { ...credentials, username: 'former' })
  const { id } = await owner('/projects', { data })
  const path = '/projects/' + id
  const legacy = { ...data, reviews: { shot: { status: '已通过', comments: [{ id: 'old', text: '存档' }] } } }
  const db = openStore(env)
  try {
    db.run('UPDATE projects SET data=? WHERE id=?', JSON.stringify(legacy), id)
    db.run("INSERT INTO members VALUES (?,?,'reviewer')", id, member.id)
    const before = await reviewer(path)
    assert.equal(before.data.teamReview, true)
    assert.equal(before.data.reviews.shot.status, '待复核')
    assert.equal(before.data.reviews.shot.history[0].status, '已通过')
    assert.deepEqual(before.data.reviews.shot.comments, legacy.reviews.shot.comments)
    assert.equal(db.get('SELECT data FROM projects WHERE id=?', id).data, JSON.stringify(legacy))
    await owner(path + '/members/' + member.id, undefined, 200, 'DELETE')
    const after = await owner(path)
    assert.equal(after.data.teamReview, true)
    assert.equal(after.data.reviews.shot.history.length, 1)
    await owner(path, { ...after, data: legacy }, 403, 'PUT')
    await owner(path, { ...after, data: { ...after.data, teamReview: false } }, 403, 'PUT')
  } finally {
    db.close()
  }
})

test('MP4 checks explicit personal confirmation and team approval on submission and retries, leaving SRT available', async t => {
  let renders = 0
  const client = await workspace(t, {
    async render() {
      renders++
      if (renders === 1) throw Error('模拟第一次导出失败')
      return { text: '完成' }
    },
  })
  const owner = client(), editor = client()
  await owner('/register', credentials)
  const { username } = await editor('/register', { ...credentials, username: 'animator' })
  const { id } = await owner('/projects', { data })
  const path = '/projects/' + id
  const movie = { id: 'movie', projectId: id, type: 'export', source: 'local', batchId: 'v1', input: { episodeId: 'A' } }
  await owner('/jobs', movie, 422)
  movie.input.confirmUnreviewed = true
  await owner('/jobs', movie)
  assert.equal((await finished(owner, 'movie')).status, 'failed')
  await owner(path + '/members', { username, role: 'editor' })
  await owner('/jobs/movie/retry', {}, 422)
  await owner(path + '/tasks/retry-failed', { batchId: 'v1', requestId: 'again' }, 422)
  assert.equal((await owner('/jobs/movie')).status, 'failed')
  await editor('/jobs', { ...movie, id: 'bypass' }, 422)
  await editor('/jobs', { ...movie, id: 'subtitle', input: { episodeId: 'A', format: 'srt' } })
  assert.equal((await finished(editor, 'subtitle')).status, 'success')
  const project = await owner(path)
  project.data.reviews = { shot: { status: '已通过' } }
  await owner(path, project, 200, 'PUT')
  await owner('/jobs/movie/retry', {}, 422)
  await editor('/jobs', { ...movie, id: 'approved', input: { episodeId: 'A', format: 'mp4' } })
  assert.equal((await finished(editor, 'approved')).status, 'success')
  assert.equal(renders, 3)
})

test('Team MP4 retries block a reordered or expanded episode even when every original shot stays approved', async t => {
  let renders = 0
  const client = await workspace(t, { async render() { renders++; throw Error('模拟失败') } })
  const owner = client()
  await owner('/register', credentials)
  const { id } = await owner('/projects', { data: {
    teamReview: true, episodes: [{ id: 'A', shots: [{ id: 'one' }, { id: 'two' }] }],
  } })
  const path = '/projects/' + id
  let project = await owner(path)
  project.data.reviews = { one: { status: '已通过' }, two: { status: '已通过' } }
  project = await owner(path, project, 200, 'PUT')
  await owner('/jobs', { id: 'film', type: 'export', projectId: id, source: 'local', input: { episodeId: 'A' } })
  assert.equal((await finished(owner, 'film')).status, 'failed')
  project.data.episodes[0].shots.reverse()
  project = await owner(path, project, 200, 'PUT')
  await owner('/jobs/film/retry', {}, 422)
  project.data.episodes[0].shots.reverse().push({ id: 'three' })
  await owner(path, project, 200, 'PUT')
  await owner('/jobs/film/retry', {}, 422)
  assert.equal(renders, 1)
})

test('Generated audio provenance is available to its creator only', async t => {
  const client = await workspace(t, {
    async generate({ outputDir }) {
      const path = join(outputDir, 'speech.mp3')
      await writeFile(path, 'speech')
      return { path }
    },
  })
  const owner = client(), guest = client()
  await owner('/register', credentials)
  const { username } = await guest('/register', { ...credentials, username: 'guest' })
  const { id } = await owner('/projects', { data })
  await owner('/projects/' + id + '/members', { username, role: 'viewer' })
  const input = { prompt: '旁白台词', voice: 'Tingting', speaker: '旁白', model: 'system', speed: 1.2 }
  await owner('/jobs', { id: 'speech', projectId: id, type: 'local-speech', source: 'local', input })
  const { result } = await finished(owner, 'speech')
  assert.equal(result.audioMeta.dialogue, input.prompt)
  assert.equal(result.audioMeta.speed, 1.2)
  assert.equal(result.audioMeta.speaker, input.speaker)
  assert.equal((await guest('/jobs?projectId=' + id))[0].result.audioMeta, undefined)
  assert.equal((await guest('/projects/' + id + '/tasks')).items[0].result.audioMeta, undefined)
})

test('Retrying a mixed batch rolls back earlier reservations if a previously approved snapshot is stale', async t => {
  let calls = 0
  const fail = async () => { calls++; throw Error('模拟失败') }
  const client = await workspace(t, { render: fail, generate: fail })
  const owner = client()
  await owner('/register', credentials)
  const project = await owner('/projects', { data: { ...data, teamReview: true } })
  const base = '/projects/' + project.id
  project.data.reviews = { shot: { status: '已通过' } }
  const reviewed = await owner(base, project, 200, 'PUT')
  const batch = { projectId: project.id, batchId: 'mixed' }
  await owner('/jobs', { ...batch, id: 'ai', source: 'platform', type: 'text', input: { prompt: '测试' } })
  await finished(owner, 'ai')
  await owner('/jobs', { ...batch, id: 'mp4', source: 'local', type: 'export', input: { episodeId: 'A' } })
  await finished(owner, 'mp4')
  assert.equal(calls, 2)
  reviewed.data.episodes[0].shots[0].dialogue = '变更版本'
  const changed = await owner(base, reviewed, 200, 'PUT')
  changed.data.reviews.shot.status = '已通过'
  await owner(base, changed, 200, 'PUT')
  const ledger = await owner('/ledger')
  await owner('/jobs/mp4/retry', {}, 422)
  await owner(base + '/tasks/retry-failed', { batchId: 'mixed', requestId: 'attempt' }, 422)
  assert.deepEqual(await owner('/ledger'), ledger)
  const queue = await owner(base + '/tasks')
  assert.equal(queue.failed, 2)
  assert.equal((await owner(base + '/production')).totals.reserved, 0)
  assert.equal(calls, 2)
})
