import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCanvas } from '@napi-rs/canvas'
import { models, supportsVision } from '@manmu/core'
import { generate, checkProfile } from './providers.mjs'

const apiKey = 'fake-personal-key'
const ark = { provider: 'ark', models: { text: ['ep-text'], image: ['ep-image'], video: ['ep-video'] } }
const compatible = {
  provider: 'compatible', baseUrl: 'https://example.org/proxy/v1/',
  models: { text: ['org/llm'], image: ['paint'], speech: ['tts'] }, voices: ['reader'],
}
const doubao = { provider: 'doubao', models: { speech: ['seed-tts-2.0'] }, voices: ['spoken'] }
const prompt = '对白'
const png = createCanvas(32, 32).toBuffer('image/png')
const success = () => Response.json({ choices: [{ message: { content: ' 剧本 ' } }] })
const image = () => Response.json({ data: [{ b64_json: png.toString('base64') }] })

async function fixture(t) {
  const outputDir = await mkdtemp(join(tmpdir(), 'manmu-provider-'))
  t.after(() => rm(outputDir, { force: true, recursive: true }))
  const file = join(outputDir, 'ref.png')
  await writeFile(file, png)
  return { outputDir, apiKey, resolveFile: () => file }
}

test('Agent images use Responses and Chat image parts without exposing local paths', async t => {
  const env = await fixture(t)
  const official = t.mock.method(globalThis, 'fetch', url => url.endsWith('/responses')
    ? Response.json({ output: [{ content: [{ type: 'output_text', text: '剧本' }] }] }) : success())
  const compatibleTransport = t.mock.fn(success)
  const agentImages = ['/art/1.jpg', '/api/files/aa-bb.png']
  const resolveFile = t.mock.fn(env.resolveFile)
  const options = { ...env, resolveFile, payload: { prompt }, kind: 'text', agentImages, publicTransport: compatibleTransport }
  assert.equal(supportsVision('openai', models.text), true)
  assert.equal(supportsVision('openai', models.image), false)
  assert.deepEqual(await generate(options), { text: '剧本' })
  const body = JSON.parse(official.mock.calls[0].arguments[1].body)
  assert.equal(body.store, false)
  const [message] = body.input
  assert.equal(message.role, 'user')
  assert.deepEqual(message.content[0], { type: 'input_text', text: prompt })
  assert.equal(message.content.length, 3)
  for (const part of message.content.slice(1)) {
    assert.equal(part.type, 'input_image')
    assert.match(part.image_url, /^data:image\/png;base64,iVBOR/)
  }
  for (const provider of [ark, compatible]) {
    const profile = { ...provider, id: 'service', visionModels: provider.models.text }
    assert.equal(supportsVision(profile.id, profile.models.text[0], profile), true)
    assert.equal(supportsVision('different', profile.models.text[0], profile), false)
    assert.deepEqual(await generate({ ...options, profile }), { text: '剧本' })
  }
  for (const call of [official.mock.calls[1], compatibleTransport.mock.calls[0]]) {
    const [url, request] = call.arguments
    assert.match(url, /\/chat\/completions$/)
    assert.doesNotMatch(request.body, /\/api\/files\/|\/art\//)
    assert.deepEqual(JSON.parse(request.body).messages, [{
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        ...message.content.slice(1).map(part => ({ type: 'image_url', image_url: { url: part.image_url } })),
      ],
    }])
  }
  assert.deepEqual(resolveFile.mock.calls.map(call => call.arguments[0]), [...agentImages, ...agentImages, ...agentImages])
})

test('Only trusted, supported Agent image selections are resolved and sent', async t => {
  const env = await fixture(t)
  const resolveFile = t.mock.fn(env.resolveFile)
  const publicTransport = t.mock.fn(success)
  const official = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected') })
  const agentImages = ['/art/1.jpg']
  const options = { ...env, resolveFile, publicTransport, agentImages, kind: 'text', payload: { prompt } }
  for (const invalid of [['https://example.org/ref.jpg'], ['/api/files/abc.mp4'], Array(6).fill('/art/1.jpg'), 'ref']) {
    await assert.rejects(generate({ ...options, agentImages: invalid }), /图片理解/)
  }
  await assert.rejects(generate({ ...options, kind: 'image' }), /图片理解/)
  await assert.rejects(generate({ ...options, profile: ark }), /未开启图片理解/)
  await assert.rejects(generate({ ...options, profile: { ...compatible, visionModels: ['other'] } }), /未开启图片理解/)
  assert.equal(resolveFile.mock.calls.length, 0)
  assert.equal(official.mock.calls.length + publicTransport.mock.calls.length, 0)
  await assert.rejects(generate({ ...options, resolveFile() { throw Error('素材不属于此项目') } }), /素材不属于此项目/)
  assert.equal(official.mock.calls.length, 0)
  await generate({ ...env, profile: compatible, kind: 'text', payload: { prompt, agentImages }, publicTransport, resolveFile })
  assert.equal(resolveFile.mock.calls.length, 0)
  assert.equal(JSON.parse(publicTransport.mock.calls[0].arguments[1].body).messages[0].content, prompt)
})

test('read-only profile checks use only the selected directory; speech stays unverified', async t => {
  const get = () => Response.json({ data: [{ id: 'org/llm' }, { id: 'org/llm' }, { id: apiKey }] })
  const official = t.mock.method(globalThis, 'fetch', get)
  const transport = t.mock.fn(get)
  assert.deepEqual(await checkProfile(doubao, apiKey), { ids: [], verified: false })
  assert.deepEqual(await checkProfile(compatible, apiKey, transport), { ids: ['org/llm'], verified: true })
  await checkProfile(ark, apiKey)
  for (const [mock, url] of [
    [official, 'https://ark.cn-beijing.volces.com/api/v3/models'],
    [transport, compatible.baseUrl + 'models'],
  ]) {
    assert.equal(mock.mock.calls.length, 1)
    const [target, options] = mock.mock.calls[0].arguments
    assert.equal(target, url)
    assert.equal(options.method, 'GET')
    assert.equal(options.headers.Authorization, 'Bearer ' + apiKey)
    assert.equal(options.redirect, 'error')
  }
})

test('compatible profiles route text, image generation, edits and speech to the selected base URL', async t => {
  const env = await fixture(t)
  const official = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected') })
  const publicTransport = t.mock.fn(url => {
    if (url.endsWith('/chat/completions')) return success()
    if (url.endsWith('/audio/speech')) return new Response('ID3-data')
    if (url.endsWith('/images/edits')) return image()
    if (url.endsWith('/images/generations')) return Response.json({ data: [{ url: 'https://media.example.org/generated' }] })
    return new Response(png)
  })
  const send = (kind, extra, profile = compatible) =>
    generate({ ...env, kind, profile, payload: { prompt, ...extra }, publicTransport })
  await assert.rejects(send('text', { model: 'ep-text' }), /不支持的模型/)
  await assert.rejects(send('speech', { voice: 'spoken' }), /音色/)
  await assert.rejects(send('image', { reference: 'ref' }, { ...compatible, edits: false }), /不支持参考图/)
  assert.deepEqual(await send('text', { model: 'org/llm' }), { text: '剧本' })
  assert.deepEqual(await readFile((await send('image')).path), png)
  await send('image', { reference: 'ref' })
  assert.equal(await readFile((await send('speech', { speed: 1.2 })).path, 'utf8'), 'ID3-data')
  assert.equal(official.mock.calls.length, 0)
  const calls = publicTransport.mock.calls.map(row => row.arguments)
  assert.deepEqual(calls.map(([url]) => url.replace(compatible.baseUrl, '')), [
    'chat/completions', 'images/generations', 'https://media.example.org/generated', 'images/edits', 'audio/speech',
  ])
  assert.deepEqual(JSON.parse(calls[0][1].body), { model: 'org/llm', messages: [{ role: 'user', content: prompt }] })
  assert.equal(calls[2][1].headers, undefined)
  assert.equal(calls[3][1].body.get('image[]').type, 'image/png')
  assert.equal(JSON.parse(calls[4][1].body).voice, 'reader')
})

test('Mask edits validate alpha and dimensions, with per-model opt-in for compatible services', async t => {
  const env = await fixture(t)
  const official = t.mock.method(globalThis, 'fetch', image)
  const publicTransport = t.mock.fn(image)
  const file = join(env.outputDir, 'mask.png')
  const mask = createCanvas(32, 32)
  mask.getContext('2d').fillRect(0, 0, 16, 32)
  const send = profile => generate({ ...env, kind: 'image', profile, publicTransport,
    payload: { prompt, reference: 'ref', mask: 'selection' },
    resolveFile: id => id === 'ref' ? env.resolveFile() : file })
  await assert.rejects(send(ark), /不支持/)
  await assert.rejects(send({ ...compatible, edits: true }), /不支持/)
  await writeFile(file, png)
  await assert.rejects(send(), /保留区域/)
  await writeFile(file, createCanvas(10, 20).toBuffer('image/png'))
  await assert.rejects(send(), /尺寸/)
  assert.equal(official.mock.calls.length + publicTransport.mock.calls.length, 0)
  await writeFile(file, mask.toBuffer('image/png'))
  await send()
  await send({ ...compatible, edits: true, maskModels: ['paint'] })
  for (const mock of [official, publicTransport]) {
    assert.equal(mock.mock.calls.length, 1)
    const [url, { body }] = mock.mock.calls[0].arguments
    assert.match(url, /images\/edits$/)
    assert.equal(body.get('prompt'), prompt)
    assert.equal(body.getAll('image[]').length, 1)
    assert.equal(body.get('mask').type, 'image/png')
    const original = Buffer.from(await body.get('image[]').arrayBuffer())
    const masked = Buffer.from(await body.get('mask').arrayBuffer())
    assert.deepEqual(masked.subarray(16, 24), original.subarray(16, 24))
    assert.equal(masked[25], 6)
  }
})

test('provider errors never echo the submitted key or accept an incomplete script', async () => {
  const send = publicTransport => generate({ kind: 'text', profile: compatible, apiKey, payload: { prompt }, publicTransport, outputDir: '.' })
  await assert.rejects(send(() => new Response(apiKey, { status: 401 })),
    err => err.code === 'authentication' && !err.message.includes(apiKey))
  await assert.rejects(send(() => Response.json({ choices: [{ message: { content: apiKey } }] })), /敏感信息/)
  await assert.rejects(send(() => Response.json({ choices: [{ message: { content: 'half' }, finish_reason: 'length' }] })), /不完整/)
})

test('Ark uses chat completions and sends deduplicated Seedream references as data URLs', async t => {
  const env = await fixture(t)
  const official = t.mock.method(globalThis, 'fetch', url => url.endsWith('chat/completions') ? success() : image())
  assert.deepEqual(await generate({ ...env, profile: ark, kind: 'text', payload: { prompt } }), { text: '剧本' })
  await generate({
    ...env, profile: ark, kind: 'image', payload: { prompt, reference: 'a', references: ['a', 'b'], ratio: '1:1' },
  })
  const [url, request] = official.mock.calls[1].arguments
  assert.equal(url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations')
  const body = JSON.parse(request.body)
  assert.equal(body.model, 'ep-image')
  assert.equal(body.image.length, 2)
  assert.ok(body.image.every(ref => ref.startsWith('data:image/png;base64,')))
})

test('only Seedance 2.0 accepts ordered first and last frames even if both reference the same still', async t => {
  const env = await fixture(t)
  const official = t.mock.method(globalThis, 'fetch', () => new Response('busy', { status: 429 }))
  const send = (model, reference) => generate({
    ...env, kind: 'video', profile: { provider: 'ark', models: { video: [model] } },
    payload: { prompt, reference, lastFrame: 'ref' },
  })
  const model = 'doubao-seedance-2-0-260128'
  await assert.rejects(send('ep-video', 'ref'), /首尾帧/)
  await assert.rejects(send(model), /首尾帧/)
  assert.equal(official.mock.calls.length, 0)
  await assert.rejects(send(model, 'ref'), /429/)
  const { content } = JSON.parse(official.mock.calls[0].arguments[1].body)
  assert.deepEqual(content.slice(1).map(frame => frame.role), ['first_frame', 'last_frame'])
  assert.ok(content.slice(1).every(frame => frame.image_url.url.startsWith('data:image/png;base64,')))
})

test('Seedance records before polling, resumes without another POST and clears only definitive failures', async t => {
  const env = await fixture(t)
  const saved = []
  const onUpstreamId = id => saved.push(id)
  let status
  const official = t.mock.method(globalThis, 'fetch', (url, request) => {
    if (request.method === 'POST') return Response.json({ id: 'cgt-123' })
    assert.deepEqual(saved, ['cgt-123'])
    if (!status) return new Response('busy', { status: 429 })
    return Response.json({ status, content: { video_url: 'https://media.example.org/video' } })
  })
  const publicTransport = t.mock.fn(() => new Response('0000ftyp-video'))
  const send = upstreamId => generate({
    ...env, kind: 'video', profile: ark, upstreamId, onUpstreamId, publicTransport,
    payload: { prompt, reference: 'ref', ratio: '9:16', duration: 1 },
  })
  await assert.rejects(send(), /429/)
  const task = JSON.parse(official.mock.calls[0].arguments[1].body)
  assert.equal(task.content[1].role, 'first_frame')
  assert.equal(task.generate_audio, false)
  assert.equal(task.duration, 4)
  status = 'succeeded'
  assert.equal(await readFile((await send('cgt-123')).path, 'utf8'), '0000ftyp-video')
  assert.equal(publicTransport.mock.calls[0].arguments[1].headers, undefined)
  status = 'failed'
  await assert.rejects(send('cgt-123'), /视频生成失败/)
  assert.deepEqual(saved, ['cgt-123', null])
  assert.deepEqual(official.mock.calls.map(row => row.arguments[1].method), ['POST', 'GET', 'GET', 'GET'])
})

test('Doubao uses the voice resource credential, assembles ordered MP3 events and rejects missing completion', async t => {
  const env = await fixture(t)
  const events = [{ code: 0, data: 'SUQz' }, { code: 0, data: 'YWJj' }, { code: 20000000 }]
  const official = t.mock.method(globalThis, 'fetch', () =>
    new Response(events.map(event => 'event: audio\r\ndata: ' + JSON.stringify(event) + '\r\n\r\n').join('')))
  const send = () => generate({ ...env, kind: 'speech', profile: doubao, payload: { prompt, speed: 1.1 } })
  assert.equal(await readFile((await send()).path, 'utf8'), 'ID3abc')
  const [url, request] = official.mock.calls[0].arguments
  assert.equal(url, 'https://openspeech.bytedance.com/api/v3/tts/unidirectional/sse')
  assert.equal(request.headers['X-Api-Key'], apiKey)
  assert.equal(request.headers['X-Api-Resource-Id'], 'seed-tts-2.0')
  assert.equal(request.headers.Authorization, undefined)
  const body = JSON.parse(request.body)
  assert.equal(body.req_params.speaker, 'spoken')
  assert.equal(body.req_params.audio_params.speech_rate, 10)
  events.pop()
  await assert.rejects(send(), /合成中断/)
})
