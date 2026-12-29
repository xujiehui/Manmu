import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseScript,
  splitEpisodes,
  createShots,
  shotCast,
  readBoard,
  assetUsage,
  versionHistory,
} from './libraryLogic.mjs'

test('保留章节标题、原文和换行符', () => {
  const text = '\r\n第一章 海边\r\n夜色。\r\n\r\n## 第二章\r\n新的篇章。'
  const parts = splitEpisodes(text, true)
  assert.equal(parts.length, 2)
  assert.equal(parts.map((p) => p.script).join(''), text)
  assert.equal(parts[1].name, '第二章')
})

test('长句拆分不中断代理对，时长随目标变化', () => {
  const text = '𠀁'.repeat(256) + '。海边。\n第二天。'
  const short = splitEpisodes(text, false, 60)
  assert.equal(short.map((p) => p.script).join(''), text)
  assert.ok(short.every((p) => p.script.isWellFormed()))
  assert.ok(splitEpisodes(text, false, 180).length < short.length)
})

test('场景和角色绑定；保留动作与台词区分', () => {
  const rows = parseScript('【钟楼】\n△ 钟摆缓缓摇动。\n林辰（低声）：再等一分钟。\n旁白：时间到了。')
  assert.deepEqual(shotCast(rows), ['林辰'])
  assert.equal(rows[0].dialogue, '')
  assert.equal(rows[1].dialogue, '再等一分钟。')
  assert.equal(rows[2].scene, '【钟楼】')
  const shots = createShots(rows, [
    { name: '林辰', type: '角色', id: 'alice' },
    { name: '钟楼', type: '场景', id: 'hall' },
  ])
  assert.deepEqual(shots[1].assetIds, ['alice', 'hall'])
  assert.equal(new Set(shots.map((shot) => shot.id)).size, 3)
})

test('AI 结果限制可写字段和镜头时长，拒绝不完整分镜', () => {
  const [shot] = readBoard('[{"id":"bad","image":"bad","description":"走廊。","duration":999}]')
  assert.equal(shot.id, undefined)
  assert.equal(shot.image, undefined)
  assert.ok(shot.duration <= 30)
  assert.throws(() => readBoard('[{}]'))
  assert.throws(() => readBoard('[]'))
})

test('历史版本保留十条，忽略重复快照', () => {
  const ep = { scriptHistory: [] }
  for (let i = 0; i < 15; i++) {
    ep.script = String(i)
    ep.scriptHistory = versionHistory(ep, '原稿')
  }
  assert.equal(ep.scriptHistory.length, 10)
  assert.equal(versionHistory(ep, '再次保存'), ep.scriptHistory)
})

test('跨剧集追踪素材 ID、候选版本和配乐引用', () => {
  const project = {
    episodes: [
      { name: 'E1', shots: [{ image: 'b' }, { imageVersions: ['a'] }, { assetIds: ['ref'] }] },
      { name: 'E2', shots: [], music: 'a' },
      { name: 'E3', shots: [{ image: 'none' }] },
    ],
  }
  assert.deepEqual(assetUsage(project, { id: 'ref', url: 'b', versions: [{ url: 'a' }] }), [
    { name: 'E1', uses: 3, track: false },
    { name: 'E2', uses: 0, track: true },
  ])
})
