import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignedVoice } from '@manmu/core/review'
import { referencesFor, traceProject } from './continuity.mjs'
import {
  boundAsset, characterVersion, inspectChange, pinAsset, promptDescription, referenceChanged, referenceImages,
  shotReferenceKey, updateAsset,
} from './character.mjs'

const asset = {
  id: 'a', type: '角色', name: '甲', description: '蓝眼', url: 'default.jpg',
  character: {
    age: '23', personality: '沉稳', front: 'front.jpg', side: 'side.jpg', back: 'back.jpg',
    expressions: [{ id: 'x', name: '轻笑', url: 'smile.jpg' }, { id: 'y', name: '惊讶', url: 'surprise.jpg' }],
    expressionId: 'x', outfits: [{ id: 'shirt', name: '黑衬衣', url: 'shirt.jpg' }], outfitId: 'shirt',
  },
}

test('Only active expressions and outfits enter prompts and reference images', () => {
  assert.equal(promptDescription(asset), '蓝眼，年龄：23，性格：沉稳，表情：轻笑，服装：黑衬衣')
  assert.deepEqual(referenceImages([asset]), ['default.jpg', 'smile.jpg', 'shirt.jpg', 'front.jpg', 'side.jpg'])
  assert.deepEqual(referenceImages([asset, { url: 'scene.jpg' }]),
    ['default.jpg', 'scene.jpg', 'smile.jpg', 'shirt.jpg', 'front.jpg'])
  assert.equal(pinAsset(asset).character.expressions.length, 1)
})

test('Impact changes only following references across episodes, retaining old images and voice decisions', () => {
  const line = { assetIds: ['a'], speaker: '甲', dialogue: '你好', image: 'result.png' }
  const project = {
    assets: [asset],
    episodes: Array.from({ length: 3 }, (_, i) => ({ id: String(i), name: '第' + i + '集', shots: [
      { ...line, id: i + '-live' },
      { ...line, id: i + '-fixed', bindings: { a: pinAsset(asset) } },
      { ...line, id: i + '-old', bindings: { a: { name: asset.name, url: 'old.jpg', description: '旧版' } } },
      { ...line, id: i + '-locked', locked: true },
      { ...line, id: i + '-voice', voice: 'coral' },
    ] })),
  }
  const next = { ...characterVersion(asset), voice: 'nova', character: { ...asset.character, expressionId: 'y' } }
  const rows = inspectChange(project, asset, next)
  assert.equal(rows.filter(r => r.image).length, 9)
  assert.equal(rows.filter(r => r.audio).length, 6)
  assert.equal(rows.filter(r => r.pinned).length, 6)
  const updated = updateAsset({ project, remoteLock: () => false }, asset, next, asset.name)
  for (const episode of updated.episodes) {
    const [live, fixed, legacy, locked, manual] = episode.shots
    assert.equal(referenceChanged(updated, live), true)
    assert.equal(referenceChanged(updated, fixed), false)
    assert.equal(live.image, line.image)
    assert.equal(shotReferenceKey(project, fixed), shotReferenceKey(updated, fixed))
    assert.equal(assignedVoice(updated, live), 'nova')
    assert.equal(assignedVoice(updated, fixed), '')
    assert.equal(assignedVoice(updated, legacy), '')
    assert.equal(assignedVoice(updated, manual), 'coral')
    assert.equal(locked.imageReferenceKey, undefined)
    assert.equal(promptDescription(boundAsset(updated.assets[0], legacy)), '旧版')
  }
  const track = traceProject(updated)[0]
  assert.ok(track.rows[1].reasons.includes('造型设定不同'))
  assert.ok(referencesFor(track).some(v => v.ref.character?.expressionId === 'x'))
  const previous = updated.assets[0].characterVersions[0].data
  assert.deepEqual(previous, characterVersion(asset))
  const restored = updateAsset({ project: updated, remoteLock: () => false }, updated.assets[0], previous, '恢复')
  assert.equal(referenceChanged(restored, restored.episodes[0].shots[0]), false)
})
