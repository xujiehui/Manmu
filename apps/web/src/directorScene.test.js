import test from 'node:test'
import assert from 'node:assert/strict'
import { directorScenes, directorPrompt, parseDirector, directorChanges } from './directorScene.js'

const episode = {
  id: 'ep', shots: [
    { id: 'a', scene: '清晨', description: '镜头一', image: 'keep.jpg', dialogue: '原台词' },
    { id: 'b', scene: '清晨', description: '锁定一', locked: true },
    { id: 'c', scene: '清晨', description: '锁定二' },
    { id: 'd', scene: '清晨', description: '镜头四' },
    { id: 'e', scene: '夜晚', description: '不同场景' },
  ],
}
const project = { episodes: [episode] }
const [scene] = directorScenes(episode, id => id === 'c')
const response = () => ({ proposals: ['连贯', '张力'].map(name => ({
  name, shots: [4, 1].map(number => ({ number, description: name + number, framing: '近景',
    motion: '固定', duration: 2, id: 'fake', image: 'bad.png', checked: true, dialogue: '覆盖' })),
})) })

test('Only selected scene text is sent, excluding local and remote locks, files and unrelated shots', () => {
  const prompt = directorPrompt(scene, '项目记忆', '导演意见')
  assert.match(prompt, /项目记忆/)
  assert.match(prompt, /导演意见/)
  assert.doesNotMatch(prompt, /锁定|不同场景|keep.jpg/)
  assert.throws(() => directorPrompt(directorScenes(episode, () => true)[0]), /没有可调整/)
})

test('Suggestions are bound by original number, start unchecked and apply only allowed fields', () => {
  const [first, second] = parseDirector(JSON.stringify(response()), scene)
  assert.equal(first.edits[0].values.description, '连贯1')
  assert.equal(second.edits[0].values.description, '张力1')
  assert.ok(first.edits.every(edit => !edit.checked))
  second.edits[0].checked = true
  second.edits[0].values.description = '手动修订'
  const [changed] = directorChanges(project, 'ep', second.edits, () => false)
  assert.deepEqual(changed.shots[0], {
    ...episode.shots[0], description: '手动修订', framing: '近景', motion: '固定', duration: 2,
  })
  assert.deepEqual(changed.shots.slice(1), episode.shots.slice(1))
  assert.equal(episode.shots[0].description, '镜头一')
})

test('Malformed, duplicate or out-of-scene proposals fail closed', () => {
  for (const modify of [
    p => p.pop(),
    p => { p[1] = p[0] },
    p => { p[1].shots[0].number = 1 },
    p => { p[1].shots[0].number = 2 },
    p => { p[1].shots[0].duration = -1 },
    p => { p[1].shots[0].motion = '任意' },
  ]) {
    const input = response()
    modify(input.proposals)
    assert.throws(() => parseDirector(JSON.stringify(input), scene))
  }
})

test('Edits are blocked if shots change or acquire a lock after generation', () => {
  const [{ edits }] = parseDirector(JSON.stringify(response()), scene)
  for (const row of edits) row.checked = true
  const latest = structuredClone(project)
  latest.episodes[0].shots[1].locked = false
  latest.episodes[0].shots[3].description = '已更新'
  assert.throws(() => directorChanges(latest, 'ep', edits, () => false), /失效/)
  assert.throws(() => directorChanges(project, 'ep', edits, id => id === 'd'), /锁定/)
})
