import { costs } from '@manmu/core'
import { canvasInput, canvasJobTypes, currentResult, supportsLastFrame } from '@manmu/core/canvas'

export function quoteWorkflow(graph, selection, getRoute, jobs = {}) {
  const tasks = new Set(selection.filter(id => canvasJobTypes[graph.nodes[id]?.kind]))
  if (!tasks.size) throw Error('请先选择可生成的文案、图片或视频节点')
  const links = new Map([...tasks].map(id => [id, { inputs: 0, outputs: [] }]))
  for (const { source, target } of Object.values(graph.edges)) {
    if (!tasks.has(source) || !tasks.has(target)) continue
    links.get(source).outputs.push(target)
    links.get(target).inputs++
  }
  const ordered = [...tasks].filter(id => links.get(id).inputs === 0)
  for (const id of ordered) {
    for (const target of links.get(id).outputs) if (--links.get(target).inputs === 0) ordered.push(target)
  }
  if (ordered.length !== tasks.size) throw Error('无法确定节点执行顺序')
  // Preview downstream inputs with placeholders only. Actual submissions recompile from saved results.
  const preview = { ...graph, nodes: { ...graph.nodes } }
  const items = ordered.map(id => {
    const node = graph.nodes[id]
    const type = canvasJobTypes[node.kind]
    const { route, available, provider, profile } = getRoute(id, type)
    const { input, error } = canvasInput(preview, id)
    let problem = error
    if (['queued', 'running'].includes(jobs[id]?.status)) problem = '已有任务进行中'
    if (!available) problem = '模型服务不可用'
    if (node.kind === 'image' && input.reference && profile?.edits === false)
      problem = '所选服务不支持参考图'
    if (node.twoFrames && !supportsLastFrame(profile?.provider, route.model))
      problem = '所选服务不支持首尾帧'
    if (node.kind === 'video' && route.profileId === 'gemini' && node.ratio === '1:1')
      problem = 'Gemini 视频不支持方形画幅'
    const result = node.kind === 'copy' ? { text: '待生成文案' } : { url: '待生成图片' }
    preview.nodes[id] = { ...node, current: 'pending', results: [{ ...result, id: 'pending' }] }
    return {
      id, type, route: { ...route }, title: node.title || node.kind, problem,
      provider: provider + (profile?.baseUrl ? ' · ' + new URL(profile.baseUrl).host : ''),
      points: route.source === 'platform' ? costs[type] : 0,
    }
  })
  return { graph, items, points: items.reduce((sum, item) => sum + item.points, 0),
    personal: items.filter(item => item.route.source === 'personal').length }
}

export async function executeWorkflow(plan, { submit, read, publish, signal, onStep }) {
  let expected = plan.graph
  if (plan.items.some(item => item.problem)) throw Error('请先处理节点问题')
  const selected = new Set(plan.items.map(item => item.id))
  // Check all approved tasks and direct references, without treating a layout edit as input drift.
  function snapshot(graph) {
    const edges = Object.values(graph.edges).filter(edge => selected.has(edge.target))
      .map(edge => [edge.id, edge.source, edge.target, edge.order]).sort()
    const nodes = plan.items.map(({ id }) => {
      const n = graph.nodes[id]
      return n && [n.kind, n.prompt, n.ratio, n.duration, n.twoFrames, n.current]
    })
    const refs = edges.map(([, id]) => {
      const n = graph.nodes[id]
      const result = currentResult(n)
      return n?.kind === 'text' ? n.prompt : [n?.kind, result?.id, result?.url, result?.text]
    })
    return JSON.stringify([nodes, edges, refs])
  }
  function verify(id) {
    signal.throwIfAborted()
    const current = read()
    if (!current || current !== expected && snapshot(current) !== snapshot(expected)) {
      throw Error('画布输入或选用结果已变化，工作流已停止')
    }
    const original = canvasInput(expected, id)
    if (original.error) throw Error(original.error)
    return original
  }
  for (const [index, item] of plan.items.entries()) {
    onStep(index)
    const { input, signature } = verify(item.id)
    const result = await submit({
      type: item.type, input, canvasNodeId: item.id, canvasSignature: signature, label: '工作流 · ' + item.title,
    }, item.route)
    verify(item.id)
    const updated = await publish(item.id, result)
    expected = { ...expected, nodes: { ...expected.nodes, [item.id]: updated } }
    onStep(index + 1)
  }
}
