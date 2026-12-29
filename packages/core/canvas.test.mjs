import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canvasInput, connectionError, currentResult, emptyCanvas, staleNodes, validateCanvas,
} from './canvas.mjs'

function add(canvas, id, kind, prompt = '') {
  return canvas.nodes[id] = { id, kind, prompt, title: kind, x: 0, y: 1, results: [] }
}

function link(canvas, id, source, target, order = 0) {
  canvas.edges[id] = { id, source, target, order }
}

function select(node, value) {
  const id = 'r' + node.results.length
  node.results.push({ id, at: 1, ...value })
  node.current = id
}

test('Canvas rejects invalid data and private provider configuration', () => {
  const graph = emptyCanvas()
  const image = add(graph, 'a', 'image')
  select(image, { url: '/api/files/1234-abc.png', provider: 'ark', model: 'seedream' })
  validateCanvas(graph)
  for (const change of [
    { id: 'wrong' }, { kind: ['copy'] }, { x: NaN }, { y: Infinity }, { duration: -1 }, { ratio: '3:1' },
    { current: 'missing' }, { profileId: 'private' }, { key: 'private' },
    { results: [...image.results, ...image.results] },
  ]) {
    assert.throws(() => validateCanvas({ ...graph, nodes: { a: { ...image, ...change } } }))
  }
  for (const url of ['https://external/media.jpg', 'data:image/png;base64,x', '/art/../1.jpg', '/api/files/8.mp4']) {
    currentResult(image).url = url
    assert.throws(() => validateCanvas(graph), /项目内/)
  }
  assert.throws(() => validateCanvas({ ...emptyCanvas(), nodes: JSON.parse('{"__proto__":{}}') }))
})

test('Canvas connections reject cycles, duplicates, dangling inputs and excess references', () => {
  const graph = emptyCanvas()
  add(graph, 'a', 'text')
  add(graph, 'b', 'copy')
  add(graph, 'c', 'copy')
  add(graph, 'v', 'video')
  add(graph, 'i', 'image')
  link(graph, 'e', 'a', 'b')
  link(graph, 'f', 'b', 'c')
  assert.match(connectionError(graph, 'a', 'b'), /已有/)
  assert.match(connectionError(graph, 'c', 'b'), /循环/)
  assert.match(connectionError(graph, 'c', 'a'), /不接受/)
  assert.match(connectionError(graph, 'v', 'i'), /不能/)
  assert.match(connectionError(graph, 'i', 'c'), /仅接受/)
  assert.match(connectionError(graph, 'a', 'unknown'), /不存在/)
  for (let n = 1; n <= 6; n++) {
    add(graph, 'ref' + n, 'image')
    if (n <= 5) link(graph, 'link' + n, 'ref' + n, 'i')
  }
  assert.match(connectionError(graph, 'ref6', 'i'), /5 张/)
  link(graph, 'first', 'i', 'v')
  assert.match(connectionError(graph, 'ref6', 'v'), /1 张/)
  validateCanvas(graph)
  link(graph, 'reverse', 'c', 'b')
  assert.throws(() => validateCanvas(graph), /循环/)
})

test('Two-frame video requires both endpoints and assigns them in connection order', () => {
  const graph = emptyCanvas()
  const video = add(graph, 'v', 'video', '推近')
  video.twoFrames = true
  for (const id of ['a', 'b', 'c']) select(add(graph, id, 'image'), { url: '/art/' + id + '.jpg' })
  link(graph, 'tail', 'b', 'v', 5)
  assert.match(canvasInput(graph, 'v').error, /首帧和尾帧/)
  link(graph, 'start', 'a', 'v', 3)
  validateCanvas(graph)
  assert.deepEqual(canvasInput(graph, 'v').input, {
    prompt: '推近', reference: '/art/a.jpg', lastFrame: '/art/b.jpg',
  })
  assert.match(connectionError(graph, 'c', 'v'), /2 张/)
  video.twoFrames = false
  assert.throws(() => validateCanvas(graph), /1 张/)
})

test('Canvas resolves selected outputs in connection order, then local prompt, without running dependencies', () => {
  const graph = emptyCanvas()
  add(graph, 'a', 'text', ' 水彩 ')
  const b = add(graph, 'b', 'copy')
  const c = add(graph, 'c', 'image')
  add(graph, 'target', 'image', '逆光').ratio = '16:9'
  link(graph, 'second', 'a', 'target', 10)
  link(graph, 'first', 'b', 'target', 10)
  link(graph, 'third', 'c', 'target', 12)
  const get = () => canvasInput(graph, 'target')
  assert.match(get().error, /上游文案/)
  select(b, { text: '旧文案' })
  select(b, { text: '落日' })
  assert.match(get().error, /上游图片/)
  select(c, { url: '/art/1.jpg' })
  assert.equal(get().error, '')
  assert.deepEqual(get().input, {
    prompt: '落日\n水彩\n逆光', ratio: '16:9', reference: '/art/1.jpg', references: ['/art/1.jpg'],
  })
  graph.edges.second.order = 1
  assert.equal(get().input.prompt, '水彩\n落日\n逆光')
  b.current = 'r0'
  assert.equal(get().input.prompt, '水彩\n旧文案\n逆光')
  graph.nodes.a.prompt = 'a'.repeat(16000)
  assert.match(get().error, /过长/)
})

test('Staleness follows generated chains and leaves selected results and imported media intact', () => {
  const graph = emptyCanvas()
  const text = add(graph, 'a', 'text', '落日')
  const copy = add(graph, 'b', 'copy')
  const image = add(graph, 'i', 'image')
  const video = add(graph, 'v', 'video', '推近')
  link(graph, 'ab', 'a', 'b')
  link(graph, 'bi', 'b', 'i')
  link(graph, 'iv', 'i', 'v')
  select(copy, { text: '日落海岸', signature: canvasInput(graph, 'b').signature })
  select(image, { url: '/art/1.jpg', signature: canvasInput(graph, 'i').signature })
  assert.deepEqual(canvasInput(graph, 'v').input, { prompt: '推近', reference: '/art/1.jpg' })
  select(video, { url: '/api/files/a.mp4', signature: canvasInput(graph, 'v').signature })
  image.x = 10
  text.title = '重命名'
  validateCanvas(graph)
  assert.deepEqual(staleNodes(graph), new Set())
  text.prompt = '日出'
  assert.deepEqual(staleNodes(graph), new Set(['b', 'i', 'v']))
  assert.equal(currentResult(image).url, '/art/1.jpg')
  select(image, { url: '/art/2.jpg' })
  assert.deepEqual(staleNodes(graph), new Set(['b', 'v']))
  image.current = 'r0'
  text.prompt = '落日'
  video.duration = 8
  assert.deepEqual(staleNodes(graph), new Set(['v']))
})

test('A 100-node canvas with 150 connections survives a JSON round trip', () => {
  const graph = emptyCanvas()
  for (let i = 0; i < 100; i++) add(graph, 'n' + i, 'copy', '内容')
  for (let i = 0; i < 150; i++) link(graph, 'e' + i, 'n' + (i % 50), 'n' + (50 + Math.floor(i / 3)), i)
  const saved = JSON.parse(JSON.stringify(graph))
  validateCanvas(saved)
  assert.deepEqual(staleNodes(saved), new Set())
  assert.equal(Object.keys(saved.edges).length, 150)
})
