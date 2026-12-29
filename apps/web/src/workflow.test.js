import test from 'node:test'
import assert from 'node:assert/strict'
import { sample } from './data.js'
import { workflowTemplate, insertTemplate, workflowView } from './workflow.js'

test('Workflow clones only internal connections, selected references and editable material', () => {
  const graph = sample().canvas
  graph.nodes.frame.results[0].model = 'test-model'
  const saved = workflowTemplate(graph, ['character', 'frame','scene'], '画面组')
  const { canvas, ids } = insertTemplate(graph, saved, '港口', '森林')
  assert.equal(saved.edges.length, 2)
  assert.equal(ids.length, 3)
  assert.equal(Object.keys(canvas.edges).length, Object.keys(graph.edges).length + 2)
  assert.equal(canvas.nodes[ids[0]].results[0].url, graph.nodes.character.results[0].url)
  assert.match(canvas.nodes[ids[1]].title, /森林/)
  assert.deepEqual(canvas.nodes[ids[1]].results, [])
  assert.ok(!ids.some(id => graph.nodes[id]))
  assert.ok(Object.values(canvas.edges).some(e => e.source === ids[0] && e.target === ids[1]))
  assert.equal(graph.nodes.frame.results.length, 1)
})

test('A folded group shows its first remaining member without mutating the original nodes', () => {
  const graph = sample().canvas
  const groups = [{ id: 'a', name: '主线', folded: true, nodeIds: ['deleted', 'idea', 'frame'] }]
  const info = workflowView(groups, graph)
  assert.equal(info.get('idea').hidden, false)
  assert.equal(info.get('frame').hidden, true)
  assert.equal(info.get('deleted'), undefined)
  assert.equal(graph.nodes.frame.hidden, undefined)
  assert.throws(() => insertTemplate(graph, { nodes: [graph.nodes.frame], edges: [graph.edges.a] }))
})
