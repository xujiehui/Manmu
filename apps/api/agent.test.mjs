import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { costs, models } from '@manmu/core'
import { canvasInput } from '@manmu/core/canvas'
import { createApp } from './index.mjs'

const create = { tool: 'create_nodes', nodes: [{ id: 'idea', kind: 'text', prompt: '山谷的早晨' }] }
const frame = {
  id: 'frame', kind: 'image', x: 0, y: 0, title: '画面', prompt: '海港',
  results: [{ id: 'r', at: 1, url: '/art/1.jpg' }], current: 'r',
}

async function setup(t, ...outputs) {
  const dir = await mkdtemp(join(tmpdir(), 'manmu-agent-'))
  const calls = []
  const app = await createApp({
    env: { MANMU_DATA: dir, OPENAI_API_KEY: 'mock-platform-key' },
    generate: async options => {
      calls.push(options)
      const actions = outputs.shift()
      return { text: Array.isArray(actions) ? JSON.stringify({ reply: 'private-reply', actions }) : actions }
    },
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    await once(server, 'close')
    await app.locals.close()
    await rm(dir, { recursive: true, force: true })
  })
  async function client(username) {
    let cookie = ''
    const request = async (path, body, status = 200, method = body ? 'POST' : 'GET') => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      const value = await response.json()
      assert.equal(response.status, status, method + ' ' + path + ': ' + JSON.stringify(value))
      return value
    }
    await request('register', { username, password: 'manmu-test' })
    return request
  }
  const owner = await client('owner')
  const project = await owner('projects', { data: {
    name: '画布', episodes: [{ id: 'A', shots: [] }],
    canvas: { version: 1, nodes: { frame }, edges: {} },
  } })
  const path = 'projects/' + project.id
  const sessions = path + '/agent/sessions'
  const session = await owner(sessions, { title: '构思' })
  const chat = 'agent/sessions/' + session.id
  const messages = chat + '/messages'
  const request = {
    id: 'turn-one', message: 'private-message', revision: project.revision,
    model: models.text, source: 'platform', profileId: 'openai', nodeIds: [], imageIds: [],
  }
  const action = 'agent/actions/' + request.id
  async function settled(id = request.id) {
    for (let i = 0; i < 100; i++) {
      const turn = (await owner(chat)).turns.find(row => row.id === id)
      if (turn && !['queued', 'running'].includes(turn.status)) return turn
      await delay(10)
    }
    assert.fail('Agent did not settle: ' + id)
  }
  return { owner, client, path, project, sessions, chat, messages, request, action, calls, settled }
}

test('Agent messages and proposals are private and idempotent; only confirmation mutates the project', async t => {
  const { owner, client, project, path, sessions, chat, messages, request, action, calls, settled } = await setup(t, [create])
  const teammate = await client('artist')
  await owner(path + '/members', { username: 'artist', role: 'editor' })
  const before = await owner(path)
  request.revision = before.revision
  const credits = (await owner('me')).credits
  assert.equal((await owner(messages, request)).id, request.id)
  const pending = await settled()
  assert.equal(pending.status, 'ready')
  assert.equal(pending.reply, 'private-reply')
  assert.equal(pending.changes.length, 1)
  assert.equal((await owner(messages, request)).id, request.id)
  await owner(messages, { ...request, message: 'another request' }, 409)
  assert.equal(calls.length, 1)
  assert.equal((await owner('me')).credits, credits - costs.text)
  assert.equal((await owner(path + '/production')).totals.spent, costs.text)
  assert.equal((await owner(chat)).turns.length, 1)
  assert.equal((await owner(path)).revision, before.revision)
  assert.deepEqual(await teammate(sessions), [])
  await teammate(chat, undefined, 404)
  await teammate(action + '/confirm', {}, 404)
  await teammate(chat, undefined, 404, 'DELETE')
  assert.deepEqual(await owner('jobs'), [])
  assert.deepEqual(await teammate('jobs?projectId=' + project.id), [])
  assert.equal((await teammate(path + '/tasks')).total, 0)
  assert.deepEqual(await teammate(path + '/canvas-jobs'), [])
  await owner('jobs/' + request.id, undefined, 404)
  await owner('jobs/' + request.id + '/retry', {}, 404)
  const confirmed = await owner(action + '/confirm', {})
  assert.equal(confirmed.status, 'applied')
  assert.equal((await owner(action + '/confirm', {})).status, 'applied')
  assert.equal(confirmed.project.revision, before.revision + 1)
  assert.equal(confirmed.project.data.canvas.nodes[pending.nodeIds[0]].prompt, '山谷的早晨')
  const shared = await teammate(path)
  assert.equal(shared.revision, before.revision + 1)
  assert.doesNotMatch(JSON.stringify(shared), /private-message|private-reply/)
  assert.deepEqual(Object.keys(shared.data.canvas.nodes), ['frame', pending.nodeIds[0]])
  await owner(chat, undefined, 200, 'DELETE')
  assert.deepEqual(await owner(sessions), [])
  await owner(chat, undefined, 404)
  assert.deepEqual(await owner('jobs'), [])
})

test('Unsafe or malformed Agent output fails without a charge or change to the canvas', async t => {
  const { owner, path, project, messages, request, settled } = await setup(t, 'not JSON', [{ tool: 'run_command' }])
  const credits = (await owner('me')).credits
  for (const id of ['malformed', 'unknown']) {
    await owner(messages, { ...request, id })
    assert.equal((await settled(id)).status, 'failed')
    assert.equal((await owner('me')).credits, credits)
    assert.deepEqual((await owner(path)).data.canvas, project.data.canvas)
  }
  const { totals } = await owner(path + '/production')
  assert.equal(totals.spent, 0)
  assert.equal(totals.reserved, 0)
})

test('Canceling a deletion leaves the project intact and concurrent edits invalidate a proposal', async t => {
  const remove = { tool: 'delete_nodes', nodeIds: ['frame'] }
  const { owner, project, path, messages, request, action, settled } = await setup(t, [remove], [create])
  await owner(messages, request)
  assert.equal((await settled()).status, 'pending')
  assert.equal((await owner(action + '/cancel', {})).status, 'canceled')
  assert.deepEqual((await owner(path)).data.canvas, project.data.canvas)
  await owner(messages, { ...request, id: 'update' })
  assert.equal((await settled('update')).status, 'ready')
  project.data.canvas.nodes.frame.x = 210
  const saved = await owner(path, project, 200, 'PUT')
  assert.equal((await owner('agent/actions/update/confirm', {})).status, 'stale')
  assert.equal((await settled('update')).status, 'stale')
  assert.deepEqual(await owner(path), saved)
})

test('Director scopes episodes, reserves platform budget and enforces advice-only requests', async t => {
  const { owner, project, path, request, calls, messages, settled } = await setup(t, [], [], [create])
  project.data.episodes[0].script = '示例剧本'
  project.data.directorMemory = '偏爱广角'
  project.data.budget = 100
  const saved = await owner(path, project, 200, 'PUT')
  request.revision = saved.revision
  await owner(messages, { ...request, episodeId: 'missing' }, 400)
  await owner(messages, request)
  assert.equal((await settled()).status, 'applied')
  assert.doesNotMatch(calls[0].payload.prompt, /示例剧本/)
  const body = { ...request, id: 'director', episodeId: 'A', adviceOnly: true }
  await owner(messages, body)
  const turn = await settled('director')
  assert.equal(turn.episodeId, 'A')
  assert.equal(turn.adviceOnly, true)
  assert.match(calls[1].payload.prompt, /示例剧本/)
  assert.match(calls[1].payload.prompt, /偏爱广角/)
  assert.match(calls[1].payload.prompt, /"remainingPoints":96/)
  assert.doesNotMatch(calls[1].payload.prompt, /mock-platform-key/)
  await owner(messages, { ...body, adviceOnly: false }, 409)
  const credits = (await owner('me')).credits
  await owner(messages, { ...body, id: 'unwanted-write' })
  assert.equal((await settled('unwanted-write')).status, 'failed')
  assert.equal((await owner('me')).credits, credits)
  assert.deepEqual((await owner(path)).data, saved.data)
})

test('Only explicitly selected images reach the model, and vision must be enabled per text model', async t => {
  const { owner, calls, messages, request, settled } = await setup(t, [], [], [])
  const body = { ...request, nodeIds: ['frame'] }
  await owner(messages, body)
  assert.equal((await settled()).status, 'applied')
  assert.deepEqual(calls[0].agentImages || [], [])
  assert.doesNotMatch(calls[0].payload.prompt, /\/art\/1.jpg/)
  const withImage = { ...body, id: 'picture', imageIds: ['frame'] }
  await owner(messages, withImage)
  assert.equal((await settled('picture')).status, 'applied')
  assert.deepEqual(calls[1].agentImages, ['/art/1.jpg'])
  const profile = await owner('model-profiles', {
    name: '方舟', key: 'mock-personal-key', provider: 'ark', models: { text: ['ep-text', 'ep-other'] },
  })
  assert.deepEqual(profile.visionModels, [])
  const personal = {
    ...withImage, id: 'personal', profileId: profile.id, source: 'personal', model: 'ep-text', profileVersion: 1,
  }
  const credits = (await owner('me')).credits
  await owner(messages, personal, 400)
  const endpoint = 'model-profiles/' + profile.id
  await owner(endpoint, { version: 1, visionModels: ['ep-missing'] }, 400, 'PUT')
  const enabled = await owner(endpoint, { version: 1, visionModels: ['ep-text'] }, 200, 'PUT')
  await owner(messages, { ...personal, model: 'ep-other', profileVersion: enabled.version }, 400)
  await owner(messages, { ...personal, profileVersion: enabled.version })
  assert.equal((await settled('personal')).status, 'applied')
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[2].agentImages, ['/art/1.jpg'])
  assert.equal(calls[2].apiKey, 'mock-personal-key')
  assert.equal((await owner('me')).credits, credits)
})

test('Revoked editing privileges block existing sessions and pending confirmations', async t => {
  const { owner, client, path, sessions, request, action } = await setup(t, [create])
  const editor = await client('artist')
  const membership = path + '/members'
  await owner(membership, { username: 'artist', role: 'editor' })
  const project = await editor(path)
  const session = await editor(sessions, {})
  const chat = 'agent/sessions/' + session.id
  await editor(chat + '/messages', { ...request, revision: project.revision })
  for (let i = 0; i < 100; i++) {
    if ((await editor(chat)).turns[0]?.status === 'ready') break
    await delay(10)
  }
  assert.equal((await editor(chat)).turns[0].status, 'ready')
  await owner(membership, { username: 'artist', role: 'reviewer' })
  await editor(chat, undefined, 403)
  await editor(action + '/confirm', {}, 403)
  await editor(sessions, {}, 403)
  await owner(membership, { username: 'artist', role: 'viewer' })
  await editor(sessions, undefined, 403)
  await editor(chat + '/messages', request, 403)
  assert.deepEqual((await owner(path)).data.canvas, project.data.canvas)
})

test('Suggested generation is separately billed, atomic on budget rejection and single-use', async t => {
  const actions = [
    { tool: 'create_nodes', nodes: [{ id: 'writing', kind: 'copy', prompt: '写旁白' }] },
    { tool: 'generate_node', nodeId: 'writing' },
  ]
  const { owner, path, messages, request, action, settled, calls } = await setup(t, actions, '旁白')
  const credits = (await owner('me')).credits
  await owner(messages, request)
  const turn = await settled()
  const { project } = await owner(action + '/confirm', {})
  assert.equal(calls.length, 1)
  const [canvasNodeId] = turn.generate
  const { input, signature } = canvasInput(project.data.canvas, canvasNodeId)
  const job = {
    id: 'write', projectId: project.id, agentActionId: turn.id, canvasNodeId, canvasSignature: signature,
    type: 'text', source: 'platform', input: { ...input, model: models.text },
  }
  project.data.budget = costs.text
  const limited = await owner(path, project, 200, 'PUT')
  await owner('jobs', job, 402)
  assert.equal((await owner('me')).credits, credits - costs.text)
  assert.deepEqual((await settled()).generate, [canvasNodeId])
  limited.data.budget = costs.text * 2
  await owner(path, limited, 200, 'PUT')
  await owner('jobs', job)
  assert.equal((await owner('jobs', job)).id, job.id)
  await owner('jobs', { ...job, id: 'duplicate' }, 409)
  assert.deepEqual((await settled()).generate, [])
  assert.equal((await owner('me')).credits, credits - costs.text * 2)
  assert.equal(calls.length, 2)
})
