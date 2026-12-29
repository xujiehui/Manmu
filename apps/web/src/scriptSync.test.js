import test from 'node:test'
import assert from 'node:assert/strict'
import { parseScript, readBoard } from '@manmu/core/script'
import { applySync, copyEpisode, previewSync } from './scriptSync.js'
import { sample } from './data.js'

function draft(script) {
  return { assets: [], episodes: [{ id: 'episode', script, shots: [] }] }
}

function sync(project, choices = {}) {
  const [episode] = project.episodes
  const plan = previewSync(episode, parseScript(episode.script))
  return { ...project, ...applySync(project, episode, plan, choices) }
}

test('A long script sync preserves shot ids, rows and media on repeated imports and local edits', () => {
  const lines = Array.from({ length: 260 }, (_, i) =>
    '角色：第' + i + '个故事。夜色渐深，篝火在河岸上摇曳，远处高山闪着一丝微光，风过时带来松香。')
  const p = sync(draft(lines.join('\n')))
  const [episode] = p.episodes
  assert.ok(episode.script.length > 10000)
  assert.equal(episode.shots.length, 260)
  assert.equal(p.assets.length, 1)
  assert.deepEqual(sync(p), p)
  Object.assign(episode.shots[12], { motion: '推近', image: '/art/3.jpg', imageVersions: ['/art/5.jpg'] })
  episode.script = episode.script.replace('第12个故事', '第12次旅行').replace('第91个故事', '第91次旅行')
  const [next] = sync(p).episodes
  assert.deepEqual(next.shots.map(s => s.id), episode.shots.map(s => s.id))
  assert.deepEqual(next.shots.map((s, i) => s === episode.shots[i] ? null : i).filter(i => i != null), [12, 91])
  assert.match(next.shots[12].dialogue, /次旅行/)
  assert.equal(next.shots[12].motion, '推近')
  assert.equal(next.shots[12].image, '/art/3.jpg')
  assert.deepEqual(next.shots[12].imageVersions, ['/art/5.jpg'])
  assert.deepEqual(next.scriptLinks.map(l => l.id), episode.scriptLinks.map(l => l.id))
})

test('Copied episodes keep independent source anchors, including when every line changes', () => {
  const project = sync(draft('甲：早安。\n乙：再见。'))
  const [original] = project.episodes
  const copy = copyEpisode(original)
  assert.notEqual(copy.id, original.id)
  copy.scriptLinks.forEach((link, i) => {
    assert.notEqual(link.id, original.scriptLinks[i].id)
    assert.notEqual(link.shotId, original.shots[i].id)
    assert.equal(link.shotId, copy.shots[i].id)
  })
  copy.script = '甲：你好。\n乙：晚安。'
  const [updated] = sync({ ...project, episodes: [copy] }).episodes
  assert.deepEqual(updated.shots.map(s => s.id), copy.shots.map(s => s.id))
  assert.deepEqual(updated.shots.map(s => s.dialogue), ['你好。', '晚安。'])
  assert.deepEqual(original.shots.map(s => s.dialogue), ['早安。', '再见。'])
})

test('Changed manual and locked shots are held unless explicitly resolved and unlocked', () => {
  const project = sync(draft('甲：你好。\n乙：你从哪里来？\n甲：北方。'))
  const [ep] = project.episodes
  ep.shots[0].dialogue = '手动对白'
  ep.shots[1].locked = true
  ep.script = '甲：你好啊！\n乙：你叫什么名字？\n甲：南方。'
  const plan = previewSync(ep, parseScript(ep.script), 'rules', id => id === ep.shots[2].id)
  assert.deepEqual(plan.entries.map(e => e.status), ['手改冲突', '已锁定', '已锁定'])
  assert.throws(() => applySync(project, ep, plan, { 2: 'update' }), /锁定/)
  const p = applySync(project, structuredClone(ep), plan, { 0: 'update' })
  assert.deepEqual(p.episodes[0].shots.map(s => s.dialogue), ['你好啊！', '你从哪里来？', '北方。'])
})

test('Source insertions land before their next anchor; removals require explicit deletion', () => {
  const project = sync(draft('△开场\n△收场'))
  project.episodes[0].script = '△开场\n△白天\n△夜晚\n△收场'
  const next = sync(project)
  assert.deepEqual(next.episodes[0].shots.map(s => s.description), ['开场','白天','夜晚','收场'])
  next.episodes[0].script = '△开场\n△收场'
  assert.equal(sync(next).episodes[0].shots.length, 4)
  assert.deepEqual(sync(next, { 2: 'delete', 3: 'delete' }).episodes[0].shots, project.episodes[0].shots)
})

test('Legacy paired action and dialogue link without modifying existing sample shots', () => {
  const project = sample()
  const prev = project.episodes[0].shots
  const linked = sync(project)
  assert.deepEqual(linked.episodes[0].shots, prev)
  assert.equal(linked.episodes[0].scriptLinks.length, prev.length)
  assert.deepEqual(sync(linked), linked)
})

test('Unmatched legacy or AI results can be explicitly mapped, but never mapped twice', () => {
  const p = draft('新的描述')
  const [ep] = p.episodes
  ep.shots = [{ id: 's', description: '手动' }]
  const rows = readBoard('[{"description":"夜景"},{"description":"白天"}]')
  const plan = previewSync(ep, rows, 'ai')
  assert.deepEqual(plan.entries.map(e => e.action), ['keep','keep'])
  assert.throws(() => applySync(p, ep, plan, { 0: 'map:s', 1: 'map:s' }), /关联/)
  const linked = applySync(p, ep, plan, { 0: 'map:s', 1: 'add' })
  assert.equal(linked.episodes[0].shots[0].description, '手动')
  assert.equal(linked.episodes[0].shots.length, 2)
  assert.deepEqual(previewSync(linked.episodes[0], rows, 'ai').entries.map(e => e.action), ['keep','keep'])
})
