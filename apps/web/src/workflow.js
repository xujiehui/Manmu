import { currentResult, validateCanvas } from '@manmu/core/canvas'

export const colors = ['#62e6bd', '#85b8ff', '#efae65', '#fa8d9d', '#c3a5ff']
const uid = () => crypto.randomUUID()

export function liveGroups(groups, graph) {
  if (!Array.isArray(groups)) return []
  const seen = new Set()
  return groups.flatMap(group => {
    if (typeof group?.id !== 'string' || typeof group.name !== 'string' || !Array.isArray(group.nodeIds)) return []
    const nodeIds = group.nodeIds.filter(id => {
      if (!Object.hasOwn(graph.nodes, id) || seen.has(id)) return false
      seen.add(id)
      return true
    })
    return nodeIds.length ? [{ ...group, nodeIds, color: colors.includes(group.color) ? group.color : colors[0] }] : []
  })
}

export function workflowView(groups, graph) {
  const info = new Map()
  for (const group of liveGroups(groups, graph)) {
    group.nodeIds.forEach((id, i) => {
      info.set(id, {
        group, hidden: !!group.folded && i > 0,
        style: { '--workflow-color': group.color },
        className: 'cw-member' + (group.folded ? ' cw-folded' : ''),
      })
    })
  }
  return info
}

export function workflowTemplate(graph, ids, name) {
  const selected = new Set(ids)
  const nodes = ids.map(id => {
    const node = graph.nodes[id]
    const { kind, x, y, title, prompt, ratio, duration } = node
    const current = currentResult(node)
    const retain = current && !current.signature && !current.model && kind === 'image'
    // Keep explicit reference images, never previous model outputs, task ids, or private routes.
    return { id, kind, x, y, title, prompt, ratio, duration, ...(node.twoFrames ? { twoFrames: true } : {}),
      results: retain ? [current] : [],
      current: retain ? current.id : null }
  })
  const edges = Object.values(graph.edges).filter(e => selected.has(e.source) && selected.has(e.target))
  if (!nodes.length || nodes.length > 100) throw Error('每个模板需包含 1 至 100 个节点')
  return { id: uid(), name, nodes, edges }
}

export function insertTemplate(graph, template, find = '', replace = '') {
  const { nodes: originals, edges: wires } = template
  if (!Array.isArray(originals) || !originals.length || !Array.isArray(wires)) throw Error('模板格式无效')
  const nodes = { ...graph.nodes }, edges = { ...graph.edges }
  const map = new Map(originals.map(n => [n.id, uid()]))
  const origin = Math.min(...originals.map(n => n.x))
  const shift = Object.keys(nodes).length ? Math.max(...Object.values(nodes).map(n => n.x)) + 365 - origin : 0
  const rewrite = value => find ? value.replaceAll(find, () => replace) : value
  for (const item of originals) {
    const id = map.get(item.id)
    const result = currentResult(item)
    const reference = item.kind === 'image' && result?.url ? { id: uid(), url: result.url, at: Date.now() } : null
    nodes[id] = { ...item, id, title: rewrite(item.title), prompt: rewrite(item.prompt), x: item.x + shift,
      current: reference?.id || null, results: reference ? [reference] : [] }
  }
  for (const edge of wires) {
    const id = uid()
    edges[id] = { id, order: edge.order, source: map.get(edge.source), target: map.get(edge.target) }
  }
  const canvas = { ...graph, nodes, edges }
  validateCanvas(canvas)
  return { canvas, ids: [...map.values()] }
}
