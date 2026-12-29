import { test } from 'node:test'
import assert from 'node:assert/strict'
import { traceProject, applyDecision, referencesFor } from './continuity.mjs'

function fixture() {
  const hero = {
    id: 'a',
    type: '角色',
    name: '晓',
    url: 'a1',
    voice: 'coral',
    versions: [{ url: 'a0', name: '旧版' }],
  }
  const line = { speaker: '晓', dialogue: '到了吗？', image: 'img', audio: 'snd' }
  const project = {
    assets: [hero, { id: 'b', type: '场景', name: '港口' }, { id: 'd', type: '道具', name: '伞' }],
    episodes: [
      {
        id: 'e1',
        shots: [
          { ...line, id: 'one', assetIds: ['a', 'b', 'd'], bindings: { a: { url: 'a0', voice: 'onyx' } } },
        ],
      },
      {
        id: 'e2',
        shots: [
          { ...line, id: 'two', assetIds: ['b'] },
          { id: 'three', speaker: '旁白', dialogue: '晓的船到了。' },
        ],
      },
    ],
  }
  return { project, remoteLock: () => null }
}
const select = { trackId: 'a', keys: ['e2:two'], action: 'pin', version: 0 }

test('跨集收集角色台词、场景及道具，区分造型与音色偏差，不猜测旁白', () => {
  const [hero, scene, prop] = traceProject(fixture().project)
  assert.equal(hero.pending, 2)
  assert.deepEqual(hero.rows[0].reasons, ['造型不同', '音色不同'])
  assert.deepEqual(hero.rows[1].reasons, ['角色未绑定'])
  assert.equal(scene.rows.length, 2)
  assert.equal(prop.rows.length, 1)
  assert.equal(referencesFor(hero).find((v) => v.label === '旧版').ref.url, 'a0')
})

test('批量绑定限定选中范围，保留已生成的画面和录音', () => {
  const studio = fixture()
  const next = applyDecision(studio, select)
  const shot = next.episodes[1].shots[0]
  assert.deepEqual(shot.assetIds, ['b', 'a'])
  assert.equal(shot.voice, 'coral')
  assert.equal(shot.bindings.a.url, 'a1')
  assert.equal(shot.image, 'img')
  assert.equal(shot.audio, 'snd')
  assert.equal(next.episodes[0].shots[0], studio.project.episodes[0].shots[0])
  assert.equal(traceProject(next)[0].pending, 1)
})

test('旧造型可确认，显式忽略和恢复仅对当前差异有效', () => {
  const studio = fixture()
  studio.project = applyDecision(studio, { ...select, version: 1 })
  assert.equal(traceProject(studio.project)[0].rows[1].status, '已确认')
  const scope = { ...select, keys: ['e1:one'] }
  studio.project = applyDecision(studio, { ...scope, action: 'ignore' })
  assert.equal(traceProject(studio.project)[0].pending, 0)
  const restored = applyDecision(studio, { ...scope, action: 'reset' })
  assert.equal(traceProject(restored)[0].pending, 1)
  studio.project.assets[0].url = 'a2'
  assert.equal(traceProject(studio.project)[0].pending, 2)
})

test('只读、审片通过、上锁、成员占用或失效的选择阻断整批修改', () => {
  const studio = fixture()
  const args = { ...select, keys: ['e1:one', 'e2:two'] }
  assert.throws(() => applyDecision({ ...studio, readOnly: true }, args))
  assert.throws(() => applyDecision({ ...studio, remoteLock: (id) => id === 'one' }, args))
  assert.throws(() => applyDecision(studio, { ...args, keys: ['deleted'] }))
  studio.project.reviews = { one: { status: '已通过' } }
  assert.throws(() => applyDecision(studio, args))
  studio.project.reviews = {}
  studio.project.episodes[0].shots[0].locked = true
  assert.throws(() => applyDecision(studio, args))
  assert.equal(traceProject(studio.project)[0].pending, 2)
})

test('无角色时明确新建，同名多个角色时必须选择', () => {
  const studio = fixture()
  studio.project.episodes[1].shots[0].speaker = '晨'
  const request = { ...select, trackId: 'speaker:晨' }
  const next = applyDecision(studio, request)
  assert.equal(next.assets.at(-1).name, '晨')
  assert.equal(next.episodes[1].shots[0].assetIds.at(-1), next.assets.at(-1).id)
  studio.project.assets.push({ id: 'x', name: '晨', type: '角色' }, { id: 'y', name: '晨', type: '角色' })
  assert.throws(() => applyDecision(studio, request), /同名/)
  const resolved = applyDecision(studio, { ...request, candidateId: 'y' })
  assert.deepEqual(resolved.episodes[1].shots[0].assetIds, ['b', 'y'])
})
