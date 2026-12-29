import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { models, voiceKey } from '@manmu/core'
import { createApp } from './index.mjs'

async function setup(t, generate) {
  const dir = await mkdtemp(join(tmpdir(), 'manmu-model-settings-'))
  const app = await createApp({ env: { MANMU_DATA: dir }, generate })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const db = new DatabaseSync(join(dir, 'studio.sqlite'), { readOnly: true })
  t.after(async () => {
    db.close()
    server.close()
    await once(server, 'close')
    await app.locals.close()
    await rm(dir, { force: true, recursive: true })
  })
  const local = fetch
  const outgoing = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    outgoing.push({ url: String(url), ...options })
    return Response.json({ data: [{ id: 'team/model:1' }, { id: 'sk-invalid' }, { id: 'catalog-secret' }] })
  })
  let cookie = ''
  const request = async (path, body, status = 200, method = body ? 'POST' : 'GET') => {
    const response = await local('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      headers: { cookie, 'content-type': 'application/json' }, method, body: JSON.stringify(body),
    })
    cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
    const result = await response.json()
    assert.equal(response.status, status, path + ': ' + JSON.stringify(result))
    return result
  }
  async function settled(id, status) {
    for (let i = 0; i < 100; i++) {
      const job = await request('jobs/' + id)
      if (!['queued', 'running'].includes(job.status)) {
        assert.equal(job.status, status, job.error || id)
        return job
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail('Job did not finish: ' + id)
  }
  return { db, request, outgoing, settled }
}

const ark = { name: '方舟', provider: 'ark', key: 'my-ark-key', models: { text: ['ep-text'], video: ['ep-video'] } }
const doubao = {
  name: '语音', provider: 'doubao', key: 'my-speech-key',
  models: { speech: ['seed-tts-2.0'] }, voices: ['zh_female_shuangkuaisisi_uranus_bigtts'],
}
const custom = {
  name: '兼容服务', provider: 'compatible', key: 'catalog-secret',
  models: { text: ['team/model:1'] }, baseUrl: 'https://1.1.1.1/v1',
}
const owner = { username: 'owner', password: 'password' }

test('saved profiles and defaults stay private, versioned and unavailable after removal', async t => {
  const { db, request, outgoing } = await setup(t)
  await request('me')
  await request('model-profiles', ark, 403)
  await request('model-defaults', {}, 403, 'PUT')
  await request('models/test', ark, 403)
  await request('register', owner)
  assert.equal(await request('model-defaults'), null)
  const first = await request('model-profiles', ark)
  const second = await request('model-profiles', doubao)
  const route = { profileId: first.id, model: 'ep-text', source: 'personal' }
  const image = { profileId: 'openai', model: models.image, source: 'personal' }
  await request('model-defaults', { text: route }, 200, 'PUT')
  assert.deepEqual(await request('model-defaults', { image }, 200, 'PUT'), { text: route, image })
  await request('model-defaults', { text: { ...route, source: 'platform' } }, 400, 'PUT')
  await request('model-defaults', { image: route }, 400, 'PUT')
  await request('model-defaults', { video: { ...image, model: models.video } }, 400, 'PUT')
  const caps = await request('capabilities')
  assert.deepEqual(caps.profiles, [first, second])
  assert.deepEqual(caps.defaults, { text: route, image })
  assert.doesNotMatch(JSON.stringify([caps, db.prepare('SELECT * FROM modelProfiles').all()]),
    /my-ark-key|my-speech-key/)
  const path = 'model-profiles/' + first.id
  await request('logout', {})
  await request('register', { ...owner, username: 'second' })
  assert.deepEqual(await request('model-profiles'), [])
  assert.equal(await request('model-defaults'), null)
  await request(path, { version: 1, enabled: false }, 404, 'PUT')
  await request(path, undefined, 404, 'DELETE')
  await request('models/test', { profileId: first.id }, 404)
  await request('model-defaults', { text: route }, 404, 'PUT')
  await request('login', owner)
  await request(path, { version: 1, provider: 'compatible', baseUrl: custom.baseUrl }, 400, 'PUT')
  const disabled = await request(path, { version: 1, enabled: false }, 200, 'PUT')
  assert.equal(disabled.version, 2)
  assert.equal(disabled.enabled, false)
  await request(path, { version: 1, enabled: true }, 409, 'PUT')
  await request('models/test', { profileId: first.id }, 409)
  await request('model-defaults', { text: route }, 409, 'PUT')
  await request(path, { version: 2 }, 200, 'DELETE')
  assert.deepEqual(await request('model-defaults'), { text: route, image })
  assert.deepEqual(await request('model-profiles'), [second])
  assert.deepEqual(outgoing, [])
})

test('catalog checks are metadata-only, and changing endpoints cannot reuse saved secrets', async t => {
  const { request, outgoing } = await setup(t)
  await request('register', owner)
  const startingLedger = await request('ledger')
  for (const baseUrl of ['http://1.1.1.1', 'https://127.0.0.1', 'https://[::1]/v1', 'https://1.1.1.1/v1?key=ss']) {
    await request('model-profiles', { ...custom, baseUrl }, 400)
  }
  await request('model-profiles', { ...custom, models: { video: ['unsupported'] } }, 400)
  await request('model-profiles', { ...custom, models: { text: ['https://1.1.1.1'] } }, 400)
  await request('model-profiles', { ...ark, models: { speech: ['unsupported'] } }, 400)
  await request('model-profiles', { ...doubao, voices: [] }, 400)
  await request('model-profiles', { ...doubao, models: { speech: ['wrong'] } }, 400)
  await request('model-profiles', { ...ark, key: '' }, 400)
  const expected = { ok: true, ids: ['team/model:1'], verified: true }
  assert.deepEqual(await request('models/test', custom), expected)
  assert.deepEqual(await request('model-profiles'), [])
  const saved = await request('model-profiles', custom)
  assert.equal(saved.baseUrl, custom.baseUrl + '/')
  const path = 'model-profiles/' + saved.id
  const baseUrl = 'https://8.8.8.8/v1/'
  await request(path, { version: 1, baseUrl }, 400, 'PUT')
  await request(path, { version: 1, name: '新名称' }, 200, 'PUT')
  await request('models/test', { profileId: saved.id, profileVersion: 1 }, 409)
  assert.deepEqual(await request('models/test', { profileId: saved.id, baseUrl }), expected)
  await request(path, { version: 2, baseUrl, key: 'replacement-key' }, 200, 'PUT')
  await request('models/test', { profileId: saved.id })
  const voice = await request('model-profiles', doubao)
  assert.equal((await request('models/test', { profileId: voice.id })).verified, false)
  assert.deepEqual(outgoing.map(({ method, url, headers }) => [method, url, headers.Authorization]), [
    ['GET', saved.baseUrl + 'models', 'Bearer catalog-secret'],
    ['GET', saved.baseUrl + 'models', 'Bearer catalog-secret'],
    ['GET', baseUrl + 'models', 'Bearer replacement-key'],
  ])
  assert.deepEqual(await request('jobs'), [])
  assert.deepEqual(await request('ledger'), startingLedger)
})

const project = { data: { episodes: [{ id: 'ep', shots: [] }] } }
function job(projectId, profile, id, type, batchId = null) {
  return {
    id, type, projectId, batchId, profileId: profile.id, profileVersion: profile.version, source: 'personal',
    input: { model: profile.models[type][0], prompt: id },
  }
}

test('personal jobs freeze the selected profile, credentials and upstream video ID across retries', async t => {
  const calls = []
  const { request, settled, outgoing } = await setup(t, async options => {
    const { profile, apiKey, kind, payload, upstreamId, onUpstreamId } = options
    calls.push([profile.id, apiKey, kind, payload.model, upstreamId, payload.voice])
    if (kind === 'video' && !upstreamId) {
      onUpstreamId('pending-video')
      throw Error('interrupted')
    }
    return { text: 'ok' }
  })
  await request('register', owner)
  const { id: projectId } = await request('projects', project)
  const first = await request('model-profiles', ark)
  const second = await request('model-profiles', custom)
  const voice = await request('model-profiles', doubao)
  const video = job(projectId, first, 'clip', 'video')
  await request('jobs', { ...video, source: 'platform' }, 400)
  await request('jobs', { ...video, profileVersion: 9 }, 409)
  await request('jobs', { ...video, profileId: second.id }, 400)
  await request('jobs', video)
  const failed = await settled('clip', 'failed')
  assert.equal(failed.provider, 'ark')
  assert.equal(failed.profileVersion, first.version)
  assert.equal(failed.cost, 0)
  await request('model-defaults', {
    video: { profileId: 'gemini', model: models.video, source: 'platform' },
    text: { profileId: second.id, model: 'team/model:1', source: 'personal' },
  }, 200, 'PUT')
  await request('jobs/clip/retry', {})
  await settled('clip', 'success')
  const text = job(projectId, second, 'script', 'text')
  await request('jobs', text)
  await settled('script', 'success')
  await request('jobs', { ...text, profileId: first.id }, 409)
  const speech = job(projectId, voice, 'line', 'speech')
  await request('jobs', speech, 400)
  speech.input.voice = voiceKey(voice.provider, voice.voices[0])
  await request('jobs', speech)
  await settled('line', 'success')
  const list = await request('projects/' + projectId + '/tasks')
  assert.doesNotMatch(JSON.stringify(list), /pending-video|my-ark-key|catalog-secret|1\.1\.1\.1|profileId/)
  assert.deepEqual(calls, [
    [first.id, ark.key, 'video', 'ep-video', null, undefined],
    [first.id, ark.key, 'video', 'ep-video', 'pending-video', undefined],
    [second.id, custom.key, 'text', 'team/model:1', null, undefined],
    [voice.id, doubao.key, 'speech', 'seed-tts-2.0', null, voice.voices[0]],
  ])
  assert.ok((await request('ledger')).filter(row => row.jobId).every(row => row.amount === 0))
  assert.deepEqual(outgoing, [])
  await request('logout', {})
  await request('register', { ...owner, username: 'second' })
  const otherProject = await request('projects', project)
  await request('jobs', { ...text, id: 'private', projectId: otherProject.id }, 404)
  assert.equal(calls.length, 4)
})

test('batch retries keep each original route and roll back if any profile changed or was disabled', async t => {
  const calls = []
  const { request, settled } = await setup(t, async ({ apiKey, payload }) => {
    calls.push([apiKey, payload.model])
    throw Error('failed')
  })
  await request('register', owner)
  const { id: projectId } = await request('projects', project)
  const first = await request('model-profiles', ark)
  const second = await request('model-profiles', custom)
  const batchId = 'texts'
  const retry = 'projects/' + projectId + '/tasks/retry-failed'
  await request('jobs', job(projectId, first, 'a', 'text', batchId))
  await settled('a', 'failed')
  await request('jobs', job(projectId, second, 'b', 'text', batchId))
  await settled('b', 'failed')
  await request('model-defaults', { text: { profileId: 'openai', model: models.text, source: 'platform' } }, 200, 'PUT')
  const receipt = await request(retry, { batchId, requestId: 'both' })
  assert.deepEqual(receipt, { count: 2, cost: 0, jobIds: ['a', 'b'] })
  await settled('a', 'failed')
  await settled('b', 'failed')
  assert.deepEqual(calls.slice(2).sort(), [[ark.key, 'ep-text'], [custom.key, 'team/model:1']].sort())
  const path = 'model-profiles/' + second.id
  await request(path, { version: second.version, key: 'new-profile-key' }, 200, 'PUT')
  const ledger = await request('ledger')
  await request(retry, { batchId, requestId: 'stale' }, 409)
  await request('jobs/b/retry', {}, 409)
  await request(path, { version: 2, enabled: false }, 200, 'PUT')
  await request(retry, { batchId, requestId: 'disabled' }, 409)
  await request('jobs/b/retry', {}, 409)
  await request(path, undefined, 200, 'DELETE')
  await request('jobs/b/retry', {}, 404)
  assert.deepEqual(await request('ledger'), ledger)
  assert.deepEqual((await request('jobs')).map(row => row.status), ['failed', 'failed'])
  assert.equal(calls.length, 4)
})
