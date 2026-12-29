import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reviewSnapshot, isApproved, reviewStatus } from './review.mjs'

test('旧审片记录不替代版本证据，修改交付内容需复核，管理字段和已固定音色不影响审批', () => {
  const project = {
    assets: [{ id: 'a', name: '甲', type: '角色', voice: 'nova' }],
    reviews: { s: { status: '已通过' } },
  }
  const episode = { id: 'e' }
  const shot = {
    id: 's',
    speaker: '甲',
    assetIds: ['a'],
    bindings: { a: { voice: 'coral' } },
    dialogue: '你好',
    duration: 2,
    audio: 'a',
  }
  assert.equal(reviewStatus(project, episode, shot), '待复核')
  project.reviews.s.approved = {
    snapshot: JSON.parse(JSON.stringify(reviewSnapshot(project, episode, shot))),
  }
  project.assets[0].voice = 'onyx'
  assert.ok(isApproved(project, episode, { ...shot, locked: true, assignee: 'u' }))
  for (const diff of [
    { duration: 3 },
    { audioRange: { url: 'a', in: 1 } },
    { speaker: '乙' },
    { voice: 'nova' },
    { dialogue: '' },
    { image: 'i' },
    { video: 'v' },
    { motion: '左移' },
    { volume: 0 },
  ])
    assert.equal(isApproved(project, episode, { ...shot, ...diff }), false)
  assert.equal(isApproved(project, { ...episode, music: 'sound' }, shot), false)
})

test('旧审片快照兼容默认字幕和混音，实际交付变更触发复核', () => {
  const shot = { id: 's', dialogue: '对白', audio: 'voice' }
  const episode = { id: 'e', music: 'track' }
  const snapshot = reviewSnapshot({}, episode, shot)
  delete snapshot.captionStyle
  delete snapshot.musicDuck
  const project = { reviews: { s: { status: '已通过', approved: { snapshot } } } }
  assert.equal(isApproved(project, episode, shot), true)
  assert.equal(isApproved(project, { ...episode, musicDuck: true }, shot), false)
  assert.equal(isApproved(project, { ...episode, captionStyle: 'boxed' }, shot), false)
})
