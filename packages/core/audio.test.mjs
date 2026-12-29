import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  audioBounds, audioStatus, confirmAudio, fitAudio, projectVoice, selectAudio, splitBlocker, splitShot, trimAudio,
} from './audio.mjs'

const line = { id: 'a', speaker: '角色', dialogue: '你好', voice: 'nova', speed: 1, duration: 4 }
const take = { source: 'generated', speaker: '角色', dialogue: '你好', voice: 'nova', speed: 1,
  model: 'model', at: 42, prompt: '你好' }

test('4-second shot with a 6-second line needs a deliberate trim or extension before splitting', () => {
  const shot = { ...line, audio: '/speech' }
  assert.match(splitBlocker(shot, null), /尚未读取/)
  assert.match(splitBlocker(shot, 6), /超过/)
  for (const action of [fitAudio, trimAudio]) {
    const resolved = { ...shot, ...action(shot, 6) }
    assert.equal(splitBlocker(resolved, 6), '')
    const [left, right] = splitShot(resolved, 1.5, 'b')
    assert.deepEqual(audioBounds(left, 6), { from: 0, to: 1.5, duration: 1.5 })
    assert.equal(audioBounds(right, 6).from, 1.5)
    assert.equal(audioBounds(right, 6).to, action === fitAudio ? 6 : 4)
    assert.equal(left.duration + right.duration, resolved.duration)
  }
  const [, remaining] = splitShot(shot, 2, 'b')
  assert.equal(audioBounds(remaining, 6).to, 6)
  assert.match(splitBlocker(remaining, 6), /超过/)
})

test('repeated splits keep trimmed ranges contiguous without duplicating a finished clip', () => {
  const shot = { ...line, audio: 'file', audioRange: { url: 'file', in: 3, out: 6 } }
  const [a, rest] = splitShot(shot, 1, 'b')
  const [b, c] = splitShot(rest, 2.5, 'c')
  assert.deepEqual([a, b, c].map(s => audioBounds(s, 9)), [
    { from: 3, to: 4, duration: 1 }, { from: 4, to: 6, duration: 2 }, { from: 6, to: 6, duration: 0 },
  ])
})

test('audio history stores the original evidence and range, never today’s dialogue or voice', () => {
  const shot = { ...line, ...selectAudio(line, '/original', take) }
  assert.equal(audioStatus(shot), 'matched')
  for (const change of [{ voice: 'alloy' }, { speed: 1.1 }, { dialogue: '改了' }, { speaker: '旁白' }]) {
    assert.equal(audioStatus({ ...shot, ...change }), 'stale')
  }
  Object.assign(shot, trimAudio(shot, 6))
  Object.assign(shot, selectAudio(shot, '/new', { source: 'upload' }))
  assert.equal(audioStatus(shot), 'unverified')
  assert.equal(shot.audioRange, null)
  shot.dialogue = '最新台词'
  Object.assign(shot, selectAudio(shot, '/original'))
  assert.equal(audioStatus(shot), 'stale')
  assert.equal(shot.audioRange.out, 4)
  Object.assign(shot, confirmAudio(shot, 'nova', 6))
  assert.equal(audioStatus(shot), 'matched')
  assert.equal(shot.audioMeta['/original'].dialogue, take.dialogue)
  assert.equal(shot.audioMeta['/original'].model, take.model)
  assert.equal(shot.audioMeta['/original'].prompt, take.prompt)
  assert.equal(shot.audioMeta['/original'].at, take.at)
})

test('unverified legacy takes require confirmation, and pinned character voices are respected', () => {
  const shot = { ...line, voice: '', audio: 'old', spoken: line.dialogue, assetIds: ['actor'] }
  const project = { assets: [{ id: 'actor', type: '角色', name: '角色', voice: 'nova' }] }
  assert.equal(audioStatus(shot, projectVoice(project, shot)), 'unverified')
  Object.assign(shot, confirmAudio(shot, projectVoice(project, shot)))
  project.assets[0].voice = 'alloy'
  assert.equal(audioStatus(shot, projectVoice(project, shot)), 'stale')
  shot.bindings = { actor: { voice: 'nova' } }
  assert.equal(audioStatus(shot, projectVoice(project, shot)), 'matched')
})
