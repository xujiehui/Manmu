import assert from 'node:assert/strict'
import test from 'node:test'
import { costs } from '@manmu/core'
import { reviewSnapshot } from '@manmu/core/review'
import { confirmAudio } from '@manmu/core/audio'
import { pinAsset, shotReferenceKey } from './character.mjs'
import { episodeSummary, productionCost, productionPlan } from './production.js'

function approve(project, episode, shot) {
  project.reviews[shot.id] = { status: '已通过', approved: { snapshot: reviewSnapshot(project, episode, shot) } }
}

test('A long episode stays below 100% while review or script sync is pending', () => {
  const project = { assets: [], reviews: {} }
  const episode = { id: 'e', shots: [], script: '雨夜', syncedScript: '雨夜' }
  assert.equal(productionPlan(project, episode).percent, 0)
  for (let i = 0; i < 150; i++) {
    const shot = { id: 's' + i, image: '/art/1.jpg' }
    episode.shots.push(shot)
    approve(project, episode, shot)
  }
  assert.equal(productionPlan(project, episode).percent, 100)
  episode.script += '，街上空无一人'
  const changed = productionPlan(project, episode)
  assert.equal(changed.percent, 99)
  assert.deepEqual(changed.issues.map(item => item.label), ['剧本有改动'])
  episode.script = episode.syncedScript
  episode.shots[0].image = '/art/2.jpg'
  const pending = productionPlan(project, episode)
  assert.equal(pending.percent, 99)
  assert.deepEqual(pending.issues.map(item => item.label), ['待复核'])
})

test('Changing a character invalidates only following references and voices', () => {
  const character = { id: 'role', type: '角色', name: '星', voice: 'alloy', url: '/art/1.jpg' }
  const project = { assets: [character], reviews: {} }
  const shot = { id: 'a', assetIds: ['role'], speaker: '星', dialogue: '雨停了', audio: 'take',
    image: '/art/3.jpg', referenceImage: '/art/3.jpg', duration: 3 }
  Object.assign(shot, confirmAudio(shot, character.voice), { imageReferenceKey: shotReferenceKey(project, shot) })
  const pinned = { ...shot, id: 'b', bindings: { role: pinAsset(character) } }
  const episode = { id: 'e', script: '雨停了', shots: [shot, pinned] }
  for (const s of episode.shots) approve(project, episode, s)
  character.url = '/art/2.jpg'
  character.voice = 'nova'
  const plan = productionPlan(project, episode)
  assert.deepEqual(plan.issues.map(item => item.label), ['参考已变化', '配音已过期', '待复核'])
  assert.ok(plan.issues.every(item => item.shot.id === 'a'))
  assert.equal(plan.points, costs.image + costs.speech)
  assert.deepEqual(episodeSummary(project, episode).sections.map(section => section.done), [1, 1, 1])
})

test('Costs distinguish default routes, video targets, locked shots and unverified uploads', () => {
  const episode = { id: 'e', script: '开场', shots: [
    { id: 'a', needsVideo: true, dialogue: '台词', voice: 'alloy' },
    { id: 'b', video: '/clip.mp4', dialogue: '旁白' },
    { id: 'c', image: '/art/1.jpg', dialogue: '待核对', audio: '/take.wav' },
    { id: 'd', locked: true, needsVideo: true },
    { id: 'e', needsVideo: true },
  ] }
  const plan = productionPlan({}, episode, { speech: { source: 'personal' } }, [], { remoteLock: id => id === 'e' })
  assert.equal(plan.points, costs.image + costs.video)
  assert.equal(plan.personal, 1)
  assert.equal(plan.local, 1)
  assert.deepEqual(productionCost(plan.issues.filter(item => item.type === 'video')),
    { points: costs.video, personal: 0, local: 0 })
  assert.equal(plan.issues.find(item => item.label === '配音待核对').type, null)
  assert.deepEqual(plan.stages.视频, [false, true, false, false])
})

test('Active tasks suppress repeat quotes across voice changes and take priority over terminal tasks', () => {
  const episode = { id: 'e', script: '开场', shots: [{ id: 's', dialogue: '台词', voice: 'alloy', needsVideo: true }] }
  const job = { episodeId: 'e', shotId: 's', createdAt: 1, type: 'image' }
  const plan = productionPlan({}, episode, {}, [
    { ...job, type: 'speech', status: 'failed', createdAt: 2 },
    { ...job, type: 'local-speech', status: 'queued' },
    { ...job, type: 'video', status: 'running' },
    { ...job, episodeId: 'other', status: 'queued' },
    { ...job, status: 'success' },
    { ...job, status: 'failed', createdAt: 2 },
  ])
  assert.equal(plan.points, costs.image)
  assert.deepEqual(plan.issues.filter(i => i.active).map(i => i.type), ['video', 'speech'])
  assert.deepEqual(plan.issues.filter(i => i.failed).map(i => i.type), ['image'])
})

test('Unavailable voices are actionable but never quoted as a paid fallback', () => {
  const episode = { id: 'e', script: '开场', shots: [
    { id: 'a', image: 'frame', dialogue: '甲', voice: 'Tingting' },
    { id: 'b', image: 'frame', dialogue: '乙', voice: 'cloud:doubao:test' },
  ] }
  const capabilities = { localSpeech: { available: false } }
  const plan = productionPlan({}, episode, {}, [], { capabilities })
  assert.equal(plan.issues.filter(i => i.problem).length, 2)
  assert.deepEqual(productionCost(plan.issues), { points: 0, personal: 0, local: 0 })
})
