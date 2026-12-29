import test from 'node:test'
import assert from 'node:assert/strict'
import { request, visualInputChanged } from './shotRequest.js'

test('Queued image and video responses cannot replace a shot with changed visual inputs', () => {
  const asset = { id: 'a', type: '角色', name: '角色', url: '/art/1.jpg', character: { side: '/art/2.jpg' } }
  const project = { assets: [asset], ratio: '9:16', style: '水彩' }
  const shot = { id: 's', description: '湖边', assetIds: ['a'], image: '/art/3.jpg', duration: 5 }
  for (const type of ['image', 'video']) {
    const queued = request(project, shot, 0, type)
    const changed = (p = {}, s = {}) => visualInputChanged({ ...project, ...p }, { ...shot, ...s }, queued)
    assert.equal(changed({}, { assignee: 'editor' }), false)
    assert.equal(changed({ ratio: '16:9' }), true)
    assert.equal(changed({ style: '钢笔' }), true)
    assert.equal(changed({}, { framing: '远景' }), true)
    assert.equal(changed({ assets: [{ ...asset, character: { side: '/art/4.jpg' } }] }), type === 'image')
    assert.equal(changed({}, { videoMotion: '环绕' }), type === 'video')
    assert.equal(changed({}, { image: '/art/5.jpg' }), type === 'video')
  }
})
