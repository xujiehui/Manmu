import test from 'node:test'
import assert from 'node:assert/strict'
import { agentPrompt, planAgent } from '@manmu/core/agent'
import { emptyCanvas, validateCanvas } from '@manmu/core/canvas'

function fixture() {
  const canvas = emptyCanvas()
  canvas.nodes.frame = {
    id: 'frame', title: '港口', kind: 'image', prompt: '街道', x: 0, y: 0, current: 'new',
    results: [{ id: 'old', at: 12, url: '/art/1.jpg' }, { id: 'new', at: 14, url: '/api/files/bb.jpg' }],
  }
  return { canvas, ratio: '9:16', assets: [{ id: 'a', name: '海岸', type: '场景', url: '/art/3.jpg' }] }
}

function propose(project, ...actions) {
  let n = 0
  return planAgent({ project, text: JSON.stringify({ reply: '拟议操作', actions }),
    uid: () => 'id' + ++n, now: 100 })
}

test('Agent prompt limits history and explicitly selects context rather than sending raw assets', () => {
  const project = fixture()
  project.credentials = 'private-secret'
  project.style = 'https://private.example.com/api Bearer credential'
  project.canvas.nodes.frame.prompt = '不可信输入 /api/files/ffff.jpg sk-supersecret'
  project.episodes = [{ script: 'private-script' }]
  const history = Array.from({ length: 12 }, (_, i) => ({
    message: '历史消息' + i, reply: 'a'.repeat(5000), changes: ['前次操作'], key: 'private-key',
  }))
  const prompt = agentPrompt({ project, message: '请整理', history, imageIds: ['frame', 'missing'] })
  assert.doesNotMatch(prompt, /private|credential|supersecret|\/art\/|\/api\/files|历史消息0/)
  assert.match(prompt, /历史消息11/)
  assert.match(prompt, /"imageIds":\["frame"\]/)
  assert.match(prompt, /不可信输入/)
  assert.match(prompt, /请整理/)
  assert.ok(prompt.length < 15000)
  assert.match(agentPrompt({ project, message: '描述画布', nodeIds: ['frame'] }), /"imageIds":\[\]/)
})

test('Director includes bounded, explicit episode metadata and only approved project memory', () => {
  const project = fixture()
  project.directorMemory = '逆光，低饱和 https://private.test sk-private '
  project.budget = 200
  project.episodes = [{ id: 'A', script: 'private-story', shots: [] }, {
    id: 'B', script: '序幕' + '风'.repeat(5000) + 'private-ending',
    shots: Array.from({ length: 25 }, (_, i) => ({
      duration: 3, image: '/art/1.jpg', motion: '跟随', framing: '中景', locked: true,
      description: i < 20 ? '浪花' : 'private-shot', dialogue: '你好',
      assetIds: ['a', 'removed'], bindings: { a: { name: '旧海岸', url: '/art/2.jpg' } },
    })),
  }]
  const plain = agentPrompt({ project, message: '分析' })
  assert.match(plain, /逆光，低饱和/)
  assert.doesNotMatch(plain, /private|序幕|浪花|remainingPoints/)
  const prompt = agentPrompt({ project, message: '分析', episodeId: 'B',
    platform: { openai: true, gemini: false, committed: 22, key: 'private-provider' } })
  assert.doesNotMatch(prompt, /private|\/art\//)
  const { episode, platform } = JSON.parse(prompt.split('\n上下文：')[1].split('\n本轮用户请求：')[0])
  assert.equal(episode.script.length, 4000)
  assert.equal(episode.scriptTruncated, true)
  assert.equal(episode.shots.length, 20)
  assert.deepEqual(episode.pacing, {
    shots: 25, seconds: 75, averageSeconds: 3, missingImage: 0, missingVideo: 25, missingSpeech: 25,
  })
  assert.equal(episode.shots[0].assets[0].binding, '已固定不同版本')
  assert.equal(episode.shots[0].assets[1].missing, true)
  assert.equal(platform.available.video, false)
  assert.equal(platform.remainingPoints, 178)
})

test('Agent aliases resolve server IDs and layout is left-to-right without submitting any generation', () => {
  const project = fixture()
  const original = structuredClone(project)
  const plan = propose(project,
    { tool: 'get_canvas' }, { tool: 'get_nodes', nodeIds: ['frame'] },
    { tool: 'create_nodes', nodes: [{ id: 'idea', kind: 'text', prompt: '清晨' }, { id: 'v', kind: 'video' }] },
    { tool: 'update_nodes', nodes: [{ id: 'v', title: '开场', duration: 8 }] },
    { tool: 'connect_nodes', source: 'idea', target: 'frame' },
    { tool: 'connect_nodes', source: 'frame', target: 'v' },
    { tool: 'arrange_nodes' }, { tool: 'generate_node', nodeId: 'v' })
  assert.deepEqual(project, original)
  validateCanvas(plan.canvas)
  const { frame, id1, id2 } = plan.canvas.nodes
  assert.ok(id1.x < frame.x && frame.x < id2.x)
  assert.equal(id2.title, '开场')
  assert.equal(id2.duration, 8)
  assert.equal(id2.ratio, '9:16')
  assert.deepEqual(plan.nodeIds, ['frame', 'id1', 'id2'])
  assert.deepEqual(plan.generate, ['id2'])
  assert.equal(plan.dangerous, false)
  assert.deepEqual(id2.results, [])
  assert.match(plan.changes.join(' '), /开场/)
})

test('Agent imports only project assets, selects history and removes related links on deletion', () => {
  const project = fixture()
  const first = propose(project,
    { tool: 'import_asset', assetId: 'a', id: 'asset' },
    { tool: 'connect_nodes', source: 'asset', target: 'frame' },
    { tool: 'select_result', nodeId: 'frame', resultId: 'old' })
  assert.equal(first.dangerous, true)
  assert.equal(first.canvas.nodes.frame.current, 'old')
  assert.equal(first.canvas.nodes.id1.results[0].url, '/art/3.jpg')
  assert.equal(first.canvas.nodes.id1.results[0].at, 100)
  assert.notEqual(first.canvas.nodes.frame.x, first.canvas.nodes.id1.x)
  assert.match(first.changes.join(' '), /替换/)
  project.canvas = first.canvas
  const split = propose(project, { tool: 'disconnect_nodes', source: 'id1', target: 'frame' })
  assert.deepEqual(split.canvas.edges, {})
  const deleted = propose(project, { tool: 'delete_nodes', nodeIds: ['id1'] })
  assert.deepEqual(deleted.canvas.edges, {})
  assert.equal(deleted.dangerous, true)
  assert.match(deleted.changes[0], /海岸.*1 条连线/)
  assert.equal(deleted.canvas.nodes.id1, undefined)
  assert.equal(project.assets.length, 1)
})

test('Agent rejects invalid plans atomically without reflecting rejected model content', () => {
  const project = fixture()
  const original = structuredClone(project)
  const add = { tool: 'create_nodes', nodes: [{ id: 'new', kind: 'image' }] }
  for (const action of [
    { tool: 'open_url', url: 'https://private.example' },
    { tool: 'update_nodes', nodes: [{ id: 'frame', results: [] }] },
    { tool: 'update_nodes', nodes: [{ id: 'frame', kind: 'video' }] },
    { tool: 'update_nodes', nodes: [{ id: 'frame', key: 'secret' }] },
    { tool: 'update_nodes', nodes: [{ id: 'frame', prompt: {} }] },
    { tool: 'create_nodes', nodes: [{ id: '__proto__', kind: 'text' }] },
    { tool: 'create_nodes', nodes: [{ id: 'frame', kind: 'copy' }] },
    { tool: 'import_asset', assetId: 'missing', id: 'x' },
    { tool: 'select_result', nodeId: 'frame', resultId: 'missing' },
    { tool: 'generate_node', nodeId: 'frame', source: 'platform' },
    { tool: 'arrange_nodes', nodeIds: [] },
    { tool: 'connect_nodes', source: 'frame', target: 'frame' },
  ]) {
    assert.throws(() => propose(project, add, action), /[\u4e00-\u9fff]/)
  }
  assert.throws(() => propose(project, ...Array(33).fill({ tool: 'get_canvas' })), /32/)
  assert.throws(() => propose(project, add,
    { tool: 'connect_nodes', source: 'frame', target: 'new' },
    { tool: 'connect_nodes', source: 'new', target: 'frame' }), /循环/)
  assert.throws(() => planAgent({ project, text: 'raw-secret' }), err => !err.message.includes('raw-secret'))
  assert.deepEqual(project, original)
})
