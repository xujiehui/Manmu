import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { ffmpeg } from './media-process.mjs'
import { render } from './render.mjs'
import { preflight } from './preflight.mjs'
import { confirmAudio, fitAudio, splitShot, trimAudio } from '@manmu/core/audio'

async function fixture(t) {
  const outputDir = await mkdtemp(join(tmpdir(), 'manmu-stems-'))
  t.after(() => rm(outputDir, { recursive: true, force: true }))
  const resolveFile = name => join(outputDir, name)
  // Two 100 ms DC levels distinguish front and back cuts without generating music.
  const samples = Buffer.alloc(200 * 48 * 4)
  for (let i = 0; i < samples.length; i += 2) samples.writeInt16LE(i < samples.length / 2 ? 400 : 800, i)
  await writeFile(resolveFile('source.pcm'), samples)
  await ffmpeg(['-f', 's16le', '-ac', '2', '-ar', '48000', '-i', resolveFile('source.pcm'), resolveFile('source.wav')])
  const project = { name: '分轨', attribution: 'Studio Attribution' }
  const episode = { name: '第一集', shots: [
    { id: 'one', duration: 0.345, image: 'unavailable.png', video: 'unavailable.mp4', speaker: '旁白', dialogue: '序章' },
    { id: 'two', duration: 0.32, speaker: '女主', dialogue: '第二句' },
  ] }
  return { project, episode, outputDir, resolveFile, format: 'stems', payload: { format: 'stems' } }
}

async function unzipTracks(env) {
  const { path } = await render(env)
  const zip = await JSZip.loadAsync(await readFile(path), { checkCRC32: true })
  const metadata = JSON.parse(await zip.file('tracks.json').async('text'))
  assert.equal(metadata.durationMs, 665)
  assert.match(await zip.file('episode.srt').async('text'), /00:00:00,345 --> 00:00:00,665/)
  assert.equal(await zip.file('CREDITS.txt').async('text'), env.project.attribution)
  const pcm = {}
  for (const track of ['dialogue', 'narration', 'music', 'mix']) {
    const file = await zip.file(track + '.wav').async('nodebuffer')
    assert.equal(file.toString('ascii', 8, 12), 'WAVE')
    assert.equal(file.readUInt16LE(20), 1)
    assert.equal(file.readUInt16LE(22), 2)
    assert.equal(file.readUInt32LE(24), 48000)
    assert.equal(file.readUInt16LE(34), 16)
    pcm[track] = file.subarray(file.indexOf('data') + 8)
    assert.equal(pcm[track].length, metadata.durationMs * 48 * 4)
  }
  return { pcm, metadata }
}

test('stems respect source ranges, exact edit points, speech roles, volumes and looping music', async t => {
  const env = await fixture(t)
  const { episode } = env
  episode.music = 'source.wav'
  episode.musicVolume = 0.25
  Object.assign(episode.shots[0], { audio: 'source.wav', audioRange: { url: 'source.wav', in: 0.1, out: 0.2 }, volume: 0.5 })
  episode.shots[1].audio = 'source.wav'
  assert.deepEqual((await preflight(env)).map(i => i.code), ['AUDIO_UNVERIFIED', 'AUDIO_UNVERIFIED'])
  for (const shot of episode.shots) Object.assign(shot, confirmAudio(shot))
  assert.deepEqual(await preflight(env), [])
  const { pcm, metadata } = await unzipTracks(env)
  assert.deepEqual(metadata.shots.map(item => item.track), ['narration', 'dialogue'])
  assert.equal(metadata.shots[0].sourceInMs, 100)
  const sample = (track, ms) => pcm[track].readInt16LE(ms * 48 * 4)
  assert.equal(sample('narration', 0), 400)
  assert.equal(sample('narration', 100), 0)
  assert.equal(sample('dialogue', 344), 0)
  assert.equal(sample('dialogue', 345), 400)
  assert.equal(sample('dialogue', 445), 800)
  assert.equal(sample('dialogue', 545), 0)
  assert.equal(sample('music', 40), 100)
  assert.equal(sample('music', 140), 200)
  assert.equal(sample('music', 640), 100)
  for (const ms of [20, 220, 350, 450, 664]) {
    assert.equal(sample('mix', ms), sample('narration', ms) + sample('dialogue', ms) + sample('music', ms))
  }
})

test('ducks only the selected voice interval, leaving silent gaps and muted lines intact', async t => {
  const env = await fixture(t)
  Object.assign(env.episode, { music: 'source.wav', musicVolume: 0.25, musicDuck: true })
  Object.assign(env.episode.shots[0], { audio: 'source.wav', volume: 0 })
  Object.assign(env.episode.shots[1], { audio: 'source.wav', audioRange: { url: 'source.wav', in: 0.1, out: 0.2 } })
  const { pcm, metadata } = await unzipTracks(env)
  assert.equal(metadata.music.duck, true)
  const sample = (track, ms) => pcm[track].readInt16LE(ms * 48 * 4)
  assert.equal(sample('music', 40), 100)
  assert.equal(sample('music', 320), 200)
  assert.equal(sample('music', 370), 60)
  assert.equal(sample('mix', 370), 860)
  assert.equal(sample('music', 430), 30)
  assert.equal(sample('music', 460), 100)
})

test('two splits preserve every sample of a 6s take unless explicitly trimmed to 4s', async t => {
  const env = await fixture(t)
  const samples = Buffer.alloc(6 * 48000 * 4)
  for (let i = 0; i < samples.length; i += 2) samples.writeInt16LE(i % 31007, i)
  await writeFile(env.resolveFile('long.pcm'), samples)
  await ffmpeg(['-f', 's16le', '-ac', '2', '-ar', '48000', '-i', env.resolveFile('long.pcm'), env.resolveFile('long.wav')])
  const shot = { id: 'one', duration: 4, audio: 'long.wav', speaker: '甲', volume: 1 }
  env.episode.shots = [shot]
  for (const format of ['mp4', 'stems']) {
    const issues = await preflight({ ...env, format })
    assert.ok(issues.some(i => i.code === 'AUDIO_LONG' && i.severity === 'error'))
  }
  for (const action of [fitAudio, trimAudio]) {
    const adjusted = { ...shot, ...action(shot, 6) }
    const [a, rest] = splitShot(adjusted, 2, 'two')
    const [b, c] = splitShot(rest, action === fitAudio ? 2 : 1, 'three')
    env.episode.shots = [a, b, c]
    const { path } = await render(env)
    const zip = await JSZip.loadAsync(await readFile(path))
    const wav = await zip.file('dialogue.wav').async('nodebuffer')
    assert.ok(wav.subarray(wav.indexOf('data') + 8).equals(samples.subarray(0, adjusted.duration * 48000 * 4)))
    await rm(path)
  }
})

test('stems do not access artwork, and absent audio warns and yields aligned silence', async t => {
  const env = await fixture(t)
  env.resolveFile = t.mock.fn()
  const issues = await preflight(env)
  assert.ok(issues.some(i => i.code === 'SILENT' && i.severity === 'warning'))
  const { pcm } = await unzipTracks(env)
  assert.equal(env.resolveFile.mock.calls.length, 0)
  for (const bytes of Object.values(pcm)) assert.ok(bytes.every(b => !b))
})

test('stems never silently truncate an oversized line, even inside codec padding tolerance', async t => {
  const env = await fixture(t)
  const shot = env.episode.shots[1]
  Object.assign(shot, { duration: 0.1, audio: 'source.wav' })
  const issues = await preflight(env)
  assert.ok(issues.some(i => i.code === 'AUDIO_LONG' && i.severity === 'error' && i.shotId === shot.id))
  await assert.rejects(render(env), /第 2 镜：配音时长/)
  shot.duration = 0.19
  await assert.rejects(render(env), /第 2 镜：配音时长/)
  shot.duration = 0.18
  const mp4 = await preflight({ ...env, format: 'mp4', fps: 30 })
  assert.ok(mp4.some(i => i.code === 'AUDIO_LONG' && i.shotId === shot.id))
})
