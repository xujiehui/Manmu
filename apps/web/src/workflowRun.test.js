import test from 'node:test'
import assert from 'node:assert/strict'
import { costs } from '@manmu/core'
import { sample } from './data.js'
import { quoteWorkflow, executeWorkflow } from './workflowRun.js'

function service(id, type) {
  const video = type === 'video'
  return {
    route: { source: video ? 'personal' : 'platform', profileId: video ? 'gemini' : 'openai', model: type + '-model' },
    provider: video ? 'Gemini' : 'OpenAI', available: true,
  }
}

function runner(plan) {
  const controller = new AbortController()
  const requests = []
  const published = []
  const harness = {
    controller, signal: controller.signal, requests, published, graph: structuredClone(plan.graph),
    read: () => harness.graph,
    onStep: step => { harness.step = step },
    async submit(request, route) {
      requests.push({ ...request, route })
      if (request.type === 'text') return { id: 'copy', text: '雨后的巷子' }
      return { id: request.type, url: request.type === 'video' ? '/api/files/f.mp4' : '/art/new.jpg' }
    },
    async publish(id, result) {
      published.push(id)
      const node = harness.graph.nodes[id]
      return harness.graph.nodes[id] = { ...node, current: result.id, results: [result, ...node.results] }
    },
  }
  return harness
}

test('Quote freezes billing and runs only the selected dependencies in order using real results', async () => {
  const graph = sample().canvas
  graph.nodes.idea.kind = 'copy'
  graph.nodes.frame.current = null
  const video = service('scene', 'video')
  const plan = quoteWorkflow(graph, ['scene', 'frame', 'idea', 'frame'],
    (id, type) => type === 'video' ? video : service(id, type))
  video.route.model = 'replaced-after-approval'
  assert.equal(plan.points, costs.image + costs.text)
  assert.equal(plan.personal, 1)
  assert.deepEqual(plan.items.map(item => item.id), ['idea', 'frame', 'scene'])
  const run = runner(plan)
  run.graph.nodes.frame.x += 20
  await executeWorkflow(plan, run)
  assert.deepEqual(run.published, ['idea', 'frame', 'scene'])
  assert.equal(run.requests.length, 3)
  assert.match(run.requests[1].input.prompt, /^雨后的巷子/)
  assert.equal(run.requests[1].input.reference, graph.nodes.character.results[0].url)
  assert.equal(run.requests[2].input.reference, '/art/new.jpg')
  assert.equal(run.requests[2].route.model, 'video-model')
  assert.equal(run.step, 3)
})

test('Invalid graph inputs, pending jobs and unavailable or incompatible models block the whole run', async () => {
  const graph = sample().canvas
  assert.throws(() => quoteWorkflow(graph, ['idea'], service), /请先选择/)
  graph.nodes.frame.current = null
  const plan = quoteWorkflow(graph, ['scene'], service)
  const run = runner(plan)
  assert.match(plan.items[0].problem, /上游图片/)
  await assert.rejects(executeWorkflow(plan, run), /节点问题/)
  assert.equal(run.requests.length, 0)
  const problem = (getRoute, jobs) => quoteWorkflow(graph, ['frame'], getRoute, jobs).items[0].problem
  assert.match(problem(service, { frame: { status: 'running' } }), /已有任务/)
  assert.match(problem(() => ({ ...service('frame', 'image'), available: false })), /服务不可用/)
  assert.match(problem(() => ({ ...service('frame', 'image'), profile: { edits: false } })), /参考图/)
})

test('Two-frame workflows require a compatible profile and preserve the order of frames', async () => {
  const graph = sample().canvas
  graph.nodes.scene.twoFrames = true
  graph.edges.d = { id: 'd', source: 'character', target: 'scene', order: 4 }
  assert.match(quoteWorkflow(graph, ['scene'], service).items[0].problem, /不支持首尾帧/)
  const plan = quoteWorkflow(graph, ['scene'], () => ({
    available: true, provider: 'Seedance', profile: { provider: 'ark' },
    route: { source: 'personal', profileId: 'test', model: 'doubao-seedance-2-0-test' },
  }))
  const run = runner(plan)
  await executeWorkflow(plan, run)
  assert.equal(run.requests[0].input.reference, graph.nodes.frame.results[0].url)
  assert.equal(run.requests[0].input.lastFrame, graph.nodes.character.results[0].url)
})

test('Abort, submission failure, changed prompts or changed selection never trigger another job', async () => {
  const plan = quoteWorkflow(sample().canvas, ['frame', 'scene'], service)
  for (const stop of [
    run => run.controller.abort(),
    () => { throw Error('任务失败') },
    run => { run.graph.nodes.idea.prompt = 'changed' },
    run => { run.graph.nodes.scene.prompt = 'changed' },
    run => { run.graph.nodes.frame.current = null },
    run => { run.graph = null },
  ]) {
    const run = runner(plan)
    const submit = run.submit
    run.submit = async (...args) => {
      const result = await submit(...args)
      stop(run)
      return result
    }
    await assert.rejects(executeWorkflow(plan, run), /abort|任务失败|已变化/i)
    assert.equal(run.requests.length, 1)
    assert.deepEqual(run.published, [])
  }
})
