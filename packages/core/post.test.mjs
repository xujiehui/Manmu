import assert from 'node:assert/strict'
import test from 'node:test'
import { cameraAt, cameraPath } from './post.mjs'
import { splitShot } from './audio.mjs'
import { isApproved, reviewSnapshot } from './review.mjs'

test('splitting a custom camera path preserves crop position and zoom at the cut', () => {
  const shot = { id: 'first', duration: 4, motion: '关键帧',
    camera: [{ zoom: 1, x: 0, y: 1 }, { zoom: 3, x: 1, y: 0 }] }
  const [left, right] = splitShot(shot, 1, 'next')
  assert.deepEqual(cameraAt(cameraPath(left), 1), { zoom: 1.5, x: 0.25, y: 0.75 })
  assert.deepEqual(cameraAt(cameraPath(right), 0), cameraAt(cameraPath(shot), 0.25))
  assert.deepEqual(cameraAt(cameraPath(right), 1), shot.camera[1])
  assert.equal(cameraPath({ ...shot, video: 'video.mp4' }), null)
})

test('camera changes require a new review and malformed coordinates never reach render expressions', () => {
  const shot = { id: 'a', motion: '关键帧', camera: [{ zoom: 'invalid', x: 2, y: -1 }] }
  assert.deepEqual(cameraPath(shot)[0], { zoom: 1, x: 1, y: 0 })
  const snapshot = reviewSnapshot({}, {}, shot)
  const project = { reviews: { a: { status: '已通过', approved: { snapshot } } } }
  assert.equal(isApproved(project, {}, shot), true)
  shot.camera[0].x = 0.25
  assert.equal(isApproved(project, {}, shot), false)
})
