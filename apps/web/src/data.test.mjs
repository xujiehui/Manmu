import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sample, reconcile, snapshotAssets, linkedAssets } from './data.js'

test('independent concurrent shot edits survive a save conflict', () => {
  const base = sample(),
    mine = structuredClone(base),
    other = structuredClone(base)
  mine.episodes[0].shots[0].description = '港口清晨'
  other.episodes[0].shots[1].motion = '左移'
  const [a, b] = reconcile(base, mine, other).episodes[0].shots
  assert.equal(a.description, '港口清晨')
  assert.equal(b.motion, '左移')
  other.episodes[0].shots[0].description = '港口夜晚'
  assert.throws(() => reconcile(base, mine, other), /同|字段/)
})
test('moving a shot preserves a simultaneous edit to its contents', () => {
  const base = sample(),
    mine = structuredClone(base),
    other = structuredClone(base)
  mine.episodes[0].shots.reverse()
  other.episodes[0].shots[0].duration = 10
  assert.equal(reconcile(base, mine, other).episodes[0].shots.at(-1).duration, 10)
})
test('a pinned shot retains both the reference image and voice across episode updates', () => {
  const p = sample(),
    s = p.episodes[0].shots[1],
    a = p.assets[0]
  a.voice = 'coral'
  const original = a.url
  s.bindings = snapshotAssets(p, s)
  a.url = '/art/9.jpg'
  a.voice = 'onyx'
  const before = linkedAssets(p, s)[0]
  assert.equal(before.voice, 'coral')
  assert.equal(before.url, original)
  assert.equal(linkedAssets(p, { ...s, bindings: {} })[0].voice, 'onyx')
})
