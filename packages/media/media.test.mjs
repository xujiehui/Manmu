import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCanvas } from '@napi-rs/canvas'
import { render } from './render.mjs'
import { generate } from './providers.mjs'
import { ffmpeg, inspectMedia } from './media-process.mjs'
import { preflight } from './preflight.mjs'
import { reviewSnapshot } from '@manmu/core/review'

async function fixture(t) {
  const outputDir = await mkdtemp(join(tmpdir(), 'manmu-media-'))
  t.after(() => rm(outputDir, { force: true, recursive: true }))
  const image = createCanvas(240, 320)
  const ctx = image.getContext('2d')
  ctx.fillStyle = 'red'
  ctx.fillRect(40, 40, 160, 200)
  await writeFile(join(outputDir, 'test.png'), await image.encode('png'))
  return {
    outputDir, resolveFile: name => join(outputDir, name),
    project: { ratio: '9:16', attribution: 'Studio Attribution' },
    episode: { name: '短片', shots: [
      { id: 'shot-1', duration: 0.6, image: 'test.png', motion: '推近', dialogue: '序章' },
      { id: 'shot-2', duration: 1, image: 'test.png', transition: '淡入淡出', dialogue: '远方的风' }
    ] }
  }
}

test('MP4 produces aligned H.264 and AAC tracks with captions and credits', async t => {
  const env = await fixture(t)
  const payload = { format: 'mp4', height: 720, fps: 25 }
  const { path } = await render({ ...env, payload })
  const info = await inspectMedia(path)
  assert.equal(info.streams.length, 2)
  assert.equal(info.streams[0].width, 720)
  assert.equal(info.streams[0].height, 1280)
  for (const stream of info.streams) assert.ok(Math.abs(+stream.duration - 1.6) < 0.045)
  const bytes = await readFile(path)
  for (const token of ['Studio Attribution', 'avc1', 'mp4a']) assert.ok(bytes.includes(token))
  await writeFile(env.resolveFile('take.mp4'), bytes)
  const episode = { shots: [{ duration: 2, video: 'take.mp4', trim: 0.5 }] }
  const result = await render({ ...env, episode, payload })
  assert.ok(Math.abs(+(await inspectMedia(result.path)).streams[0].duration - 2) < 0.045)
})

test('camera keyframes move from the left half of a still to the right half in MP4', async t => {
  const env = await fixture(t)
  const canvas = createCanvas(320, 320)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = 'red'
  ctx.fillRect(0, 0, 160, 320)
  ctx.fillStyle = 'blue'
  ctx.fillRect(160, 0, 160, 320)
  await writeFile(env.resolveFile('test.png'), await canvas.encode('png'))
  const episode = { shots: [{ duration: 1, image: 'test.png', motion: '关键帧',
    camera: [{ zoom: 2, x: 0, y: 0.5 }, { zoom: 2, x: 1, y: 0.5 }] }] }
  const { path } = await render({ ...env, episode, payload: { format: 'mp4', height: 540, fps: 24 } })
  const out = env.resolveFile('frames.rgb')
  await ffmpeg(['-i', path, '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', out])
  const frames = await readFile(out)
  assert.equal(frames.length, 24 * 3)
  assert.ok(frames[0] > 220 && frames[2] < 35)
  assert.ok(frames.at(-1) > 220 && frames.at(-3) < 35)
})

test('MP4 adds an embedded cover without extending video, with captions and ducked audio', async t => {
  const env = await fixture(t)
  const payload = { format: 'mp4', height: 540, fps: 25, bitrate: 3, coverShotId: 'shot-2' }
  await writeFile(env.resolveFile('audio.pcm'), Buffer.alloc(48000 * 2))
  await ffmpeg(['-f', 's16le', '-ac', '2', '-ar', '48000', '-i', env.resolveFile('audio.pcm'), env.resolveFile('audio.wav')])
  Object.assign(env.episode, { music: 'audio.wav', captionStyle: 'boxed', musicDuck: true })
  env.episode.shots[0].audio = 'audio.wav'
  const { path } = await render({ ...env, payload })
  const { streams } = await inspectMedia(path)
  assert.deepEqual(streams.map(stream => stream.codec_name), ['h264', 'aac', 'mjpeg'])
  assert.equal(streams[0].width, 540)
  assert.equal(streams[0].height, 960)
  assert.ok(Math.abs(+streams[0].duration - 1.6) < 0.045)
  assert.ok((await readFile(path)).includes('covr'))
  payload.coverShotId = 'unrelated'
  await assert.rejects(render({ ...env, payload }), /封面镜头不在本集/)
})

test('SRT uses cumulative timecodes, ZIP includes shots and credits, MP4 checks missing artwork', async t => {
  const env = await fixture(t)
  const subtitles = await render({ ...env, payload: { format: 'srt' } })
  const text = await readFile(subtitles.path, 'utf8')
  assert.match(text, /00:00:00,600 --> 00:00:01,600\r\n远方的风/)
  const bundle = await render({ ...env, payload: { format: 'zip' } })
  const bytes = await readFile(bundle.path)
  for (const token of ['CREDITS.txt', 'shots/001/image.png', 'episode.json', 'episode.srt']) {
    assert.ok(bytes.includes(token))
  }
  env.episode.shots[1].image = ''
  await assert.rejects(render({ ...env, payload: { format: 'mp4' } }), /缺少画面：2/)
})

test('preflight checks required media per format and hides file paths', async t => {
  const env = await fixture(t)
  await writeFile(env.resolveFile('broken.png'), 'bad image')
  env.episode.shots[0].image = 'broken.png'
  env.episode.shots[1].image = 'private.png'
  env.episode.shots.push({ id: 'draft', duration: 2 })
  const resolveFile = url => {
    if (url === 'private.png') throw Error('private data')
    return env.resolveFile(url)
  }
  for (const format of ['mp4', 'zip']) {
    const issues = await preflight({ ...env, resolveFile, format })
    assert.ok(!JSON.stringify(issues).includes('private'))
    const errors = issues.filter(i => i.severity === 'error')
    const invalid = errors.filter(i => i.code === 'INVALID_VISUAL')
    assert.deepEqual(invalid.map(i => i.shotId), ['shot-1', 'shot-2'])
    assert.equal(errors.some(i => i.shotId === 'draft' && i.code === 'MISSING_VISUAL'), format === 'mp4')
    await assert.rejects(render({ ...env, resolveFile, payload: { format } }), /第 1 镜：图片不可用/)
  }
  const touched = t.mock.fn()
  assert.deepEqual(await preflight({ ...env, resolveFile: touched, format: 'srt' }), [])
  assert.equal(touched.mock.calls.length, 0)
})

test('preflight deduplicates files within a check, distinguishes media tracks and supports cancellation', async t => {
  const env = await fixture(t)
  const resolveFile = t.mock.fn(env.resolveFile)
  const format = 'mp4'
  env.episode.music = 'test.png'
  env.episode.shots[0].audio = 'test.png'
  env.episode.shots[0].spoken = '旧台词'
  env.project.reviews = { 'shot-1': { status: '已通过', approved: {
    snapshot: reviewSnapshot(env.project, env.episode, env.episode.shots[0]),
  } } }
  const issues = await preflight({ ...env, resolveFile, format })
  assert.equal(resolveFile.mock.calls.length, 1)
  assert.deepEqual(issues.filter(i => i.severity === 'error').map(i => i.code), ['MUSIC_INVALID', 'AUDIO_INVALID'])
  assert.deepEqual(issues.filter(i => i.code === 'REVIEW_PENDING').map(i => i.shotId), ['shot-2'])
  assert.ok(issues.some(i => i.code === 'AUDIO_STALE' && i.shotId === 'shot-1'))
  assert.ok(issues.some(i => i.code === 'SILENT'))
  await assert.rejects(preflight({ ...env, resolveFile, format, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(resolveFile.mock.calls.length, 1)
})

test('MP4 checks the exact reviewed revision for team projects; personal and non-movie exports remain usable', async t => {
  const env = await fixture(t)
  const { project, episode } = env
  const check = format => preflight({ ...env, format })
  project.reviews = { 'shot-1': { status: '已通过' } }
  assert.equal((await check('mp4')).filter(i => i.code === 'REVIEW_PENDING' && i.severity === 'warning').length, 2)
  project.teamReview = true
  await assert.rejects(render({ ...env, payload: { format: 'mp4' } }), /尚未通过审片/)
  for (const format of ['zip', 'srt', 'stems']) assert.ok(!(await check(format)).some(i => i.code === 'REVIEW_PENDING'))
  for (const shot of episode.shots) {
    project.reviews[shot.id] = { status: '已通过', approved: { snapshot: reviewSnapshot(project, episode, shot) } }
  }
  assert.ok(!(await check('mp4')).some(i => i.severity === 'error'))
  episode.shots[1].dialogue += '！'
  assert.deepEqual((await check('mp4')).filter(i => i.severity === 'error').map(i => i.shotId), ['shot-2'])
})

test('preflight respects active video, trimmed audio and silent clip settings', async t => {
  const env = await fixture(t)
  const format = 'mp4'
  await render({ ...env, payload: { format, height: 720 } })
  const shot = env.episode.shots[0]
  Object.assign(shot, { image: 'absent.png', video: 'episode.mp4', trim: 1.8, audio: 'episode.mp4' })
  let issues = await preflight({ ...env, format })
  assert.deepEqual(issues.filter(i => i.severity === 'error').map(i => i.code), ['TRIM_INVALID', 'AUDIO_LONG'])
  Object.assign(shot, { trim: 1.4, audioRange: { url: shot.audio, in: 1.1, out: 1.6 }, volume: 0 })
  issues = await preflight({ ...env, format })
  assert.ok(issues.every(i => i.severity === 'warning'))
  assert.ok(issues.some(i => i.code === 'VIDEO_SHORT'))
  assert.ok(issues.some(i => i.code === 'AUDIO_MUTED'))
  const zip = await preflight({ ...env, format: 'zip' })
  assert.ok(zip.some(i => i.code === 'INVALID_VISUAL' && i.shotId === shot.id))
})

test('macOS local speech produces audio and oversize dialogue is not cut', { skip: process.platform !== 'darwin' }, async t => {
  const env = await fixture(t)
  const { path } = await generate({ ...env, kind: 'local-speech', payload: { prompt: '这里是漫幕，欢迎回来。' } })
  const info = await inspectMedia(path)
  assert.equal(info.streams[0].codec_type, 'audio')
  assert.ok(+info.format.duration > 0.6)
  env.episode.shots[0].audio = 'speech.mp3'
  await assert.rejects(render({ ...env, payload: { format: 'mp4' } }), /配音时长/)
})

test('provider requests keep keys separate and reject unconfigured or unrecognized models', async t => {
  const env = await fixture(t)
  const payload = { prompt: '旁白' }
  const apiKey = 'not-a-real-key'
  const send = (kind, overrides) => generate({ ...env, kind, apiKey, payload: { ...payload, ...overrides } })
  const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('generativelanguage.googleapis.com')) {
      assert.equal(options.headers['x-goog-api-key'], apiKey)
      assert.equal(options.headers.Authorization, undefined)
      assert.equal(JSON.parse(options.body).input[0].type, 'image')
      return Response.json({ steps: [{ type: 'model_output', content: [{ type: 'video', data: 'eA==' }] }] })
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + apiKey)
    if (url.endsWith('/responses')) {
      return Response.json({ output: [{ content: [{ type: 'output_text', text: '剧本' }] }] })
    }
    if (url.endsWith('/images/edits')) {
      assert.equal(options.body.get('image[]').type, 'image/png')
      return Response.json({ data: [{ b64_json: 'eA==' }] })
    }
    return Response.json({ error: { message: apiKey } }, { status: 401 })
  })
  await assert.rejects(generate({ ...env, kind: 'text', payload }), /配置模型密钥/)
  await assert.rejects(send('image', { model: 'unknown' }), /不支持的模型/)
  assert.equal(mock.mock.calls.length, 0)
  assert.equal((await send('text')).text, '剧本')
  assert.match((await send('image', { reference: 'test.png' })).path, /art\.png$/)
  assert.match((await send('video', { reference: 'test.png' })).path, /clip\.mp4$/)
  await assert.rejects(send('speech'), err => err.message.includes('401') && !err.message.includes(apiKey))
})
