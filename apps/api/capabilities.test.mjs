import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { models } from '@manmu/core'
import { createApp } from './index.mjs'

test('capability and catalog checks use the chosen saved key, never submit generation or charge', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'manmu-capabilities-'))
  const app = await createApp({ env: { MANMU_DATA: dir, OPENAI_API_KEY: 'platform-test-key' } })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    await once(server, 'close')
    await app.locals.close()
    await rm(dir, { force: true, recursive: true })
  })
  const local = fetch
  let cookie = ''
  const api = async (path, body, status = 200, method = body ? 'POST' : 'GET') => {
    const response = await local('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
    assert.equal(response.status, status)
    return response.json()
  }
  const outgoing = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    outgoing.push({ url, opts })
    if (opts.method === 'POST') return Response.json({ message: 'secret-test-key' }, { status: 401 })
    if (url.includes('googleapis.com')) return Response.json({ models: [{ name: 'models/' + models.video }] })
    return Response.json({ data: [{ id: models.image }, { id: models.text }, { id: 'unknown-private-id' }] })
  })
  await api('capabilities', undefined, 401)
  await api('me')
  const info = await api('capabilities')
  assert.equal(info.platform, process.platform)
  assert.equal(info.localSpeech.available, !!info.localSpeech.voices.length)
  assert.ok(info.cloudVoices.includes('alloy'))
  assert.ok(info.modelOptions.image.includes(models.image))
  const personal = { source: 'personal', provider: 'gemini', models }
  assert.equal((await api('models/test', personal)).code, 'unconfigured')
  await api('models/test', { ...personal, source: 'other' }, 400)
  await api('models/test', { ...personal, provider: 'other' }, 400)
  await api('models/test', { ...personal, models: { image: 'https://example.invalid' } }, 400)
  assert.equal(outgoing.length, 0)
  await api('key', { provider: 'gemini', key: 'personal-test-key' }, 200, 'PUT')
  const gemini = await api('models/test', personal)
  const openai = await api('models/test', {
    source: 'platform',
    provider: 'openai',
    url: 'https://example.invalid',
  })
  assert.equal(gemini.ok, true)
  assert.deepEqual(gemini.available.video, [models.video])
  assert.deepEqual(openai.missing, ['speech'])
  assert.doesNotMatch(JSON.stringify([info, gemini, openai]), /test-key|unknown-private-id/)
  assert.equal(outgoing.length, 2)
  assert.equal(outgoing[0].opts.headers['x-goog-api-key'], 'personal-test-key')
  assert.equal(outgoing[1].opts.headers.Authorization, 'Bearer platform-test-key')
  assert.equal(outgoing[1].url, 'https://api.openai.com/v1/models')
  for (const { opts } of outgoing) {
    assert.equal(opts.method, 'GET')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.body, undefined)
  }
  assert.deepEqual(await api('ledger'), [])
  assert.deepEqual(await api('jobs'), [])
  const { id: projectId } = await api('projects', { data: { episodes: [{ id: 'ep', shots: [] }] } })
  await api(
    'jobs',
    {
      projectId,
      id: 'badvoice',
      source: 'local',
      type: 'local-speech',
      input: {
        prompt: '检查',
        voice: 'no-such-voice',
      },
    },
    400,
  )
  assert.deepEqual(await api('jobs'), [])
  await api('key', { provider: 'openai', key: 'invalid-test-key' }, 200, 'PUT')
  await api('jobs', {
    projectId,
    id: 'invalidkey',
    source: 'personal',
    type: 'text',
    input: { prompt: '检查' },
  })
  let job
  for (let i = 0; i < 30; i++) {
    job = await api('jobs/invalidkey')
    if (job.status === 'failed') break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.match(job.error, /401.*密钥无效/)
  assert.doesNotMatch(job.error, /secret-test-key/)
})
