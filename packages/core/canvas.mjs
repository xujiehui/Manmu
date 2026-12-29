export const canvasJobTypes = { copy: 'text', image: 'image', video: 'video' }
export const emptyCanvas = () => ({ version: 1, nodes: {}, edges: {} })
export const currentResult = node => node?.results?.find(result => result.id === node.current) ?? null
export const supportsLastFrame = (provider, model) =>
  provider === 'ark' && /^doubao-seedance-2-0(?:-|$)/.test(model)

const validId = id => typeof id === 'string' && /^[\w-]{1,100}$/.test(id) && !Object.hasOwn(Object.prototype, id)
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value)
const onlyKeys = (value, keys) => isRecord(value) && Object.keys(value).every(key => keys.includes(key))
const bounded = (text, length) => typeof text === 'string' && text.length <= length
const position = n => Number.isFinite(n) && Math.abs(n) <= 1e7
const imageUrl = /^\/(?:art\/[a-z\d_-]+|api\/files\/[a-f\d-]+)\.(?:png|jpg|webp|gif)$/i
const videoUrl = /^\/api\/files\/[a-f\d-]+\.(?:mp4|mov|webm)$/i

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function validateResult(kind, result, seen) {
  check(onlyKeys(result, ['id', 'at', 'text', 'url', 'model', 'provider', 'signature']) &&
    validId(result.id) && !seen.has(result.id) && Number.isFinite(result.at) && result.at >= 0,
    '画布结果编号或时间无效')
  seen.add(result.id)
  if (kind === 'copy') {
    check(result.url == null && bounded(result.text, 100000) && result.text.trim(), '画布文案结果无效')
  } else {
    const pattern = kind === 'image' ? imageUrl : videoUrl
    check(kind !== 'text' && result.text == null && bounded(result.url, 200) && pattern.test(result.url),
      '请使用项目内的画布素材')
  }
  if (result.model != null) {
    check(bounded(result.model, 150) && /^[\w./:-]+$/.test(result.model) &&
      !/^(sk-|AIza)|:\/\//.test(result.model), '画布结果模型无效')
  }
  if (result.provider != null) check(validId(result.provider), '画布结果服务无效')
  if (result.signature != null) check(validId(result.signature), '画布输入标记无效')
}

function validateNode(id, node) {
  check(onlyKeys(node, ['id', 'kind', 'x', 'y', 'title', 'prompt', 'ratio', 'duration', 'twoFrames', 'results', 'current']) &&
    validId(id) && node.id === id && typeof node.kind === 'string' &&
    (node.kind === 'text' || Object.hasOwn(canvasJobTypes, node.kind)),
    '画布节点编号或类型无效')
  check(position(node.x) && position(node.y), '画布节点位置超出范围')
  check(bounded(node.title, 120) && bounded(node.prompt, 100000), '画布标题或正文过长')
  if (node.ratio != null) check(['1:1', '9:16', '16:9'].includes(node.ratio), '画布比例无效')
  if (node.twoFrames !== undefined)
    check(node.kind === 'video' && typeof node.twoFrames === 'boolean', '画布首尾帧模式无效')
  if (node.duration != null) {
    check(Number.isFinite(node.duration) && node.duration >= 0.5 && node.duration <= 300, '画布视频时长无效')
  }
  check(Array.isArray(node.results) && node.results.length <= 100, '单节点最多保留 100 个结果')
  const seen = new Set()
  for (const result of node.results) validateResult(node.kind, result, seen)
  check(node.current == null || seen.has(node.current), '画布当前结果不存在')
}

// A saved project and a single proposed connection must obey the same graph rules.
function graphError(nodes, edges) {
  if (edges.length > 2000) return '每张画布最多 2000 条连线'
  const links = new Map(Object.keys(nodes).map(id => [id, { outgoing: new Set(), inputs: 0, images: 0 }]))
  for (const { source, target } of edges) {
    if (!links.has(source) || !links.has(target)) return '连线节点不存在'
    if (source === target) return '不能连接节点自身'
    if (links.get(source).outgoing.has(target)) return '节点之间已有连线'
    const from = nodes[source].kind, to = nodes[target].kind
    if (to === 'text') return '文本节点不接受输入'
    if (from === 'video') return '视频不能作为节点输入'
    const dest = links.get(target)
    if (from === 'image') {
      if (to === 'copy') return '文案节点仅接受文本'
      dest.images++
      if (to === 'video' && dest.images > 1) {
        if (!nodes[target].twoFrames) return '视频最多连接 1 张首帧图'
        if (dest.images > 2) return '首尾帧模式最多连接 2 张图片'
      }
      if (dest.images > 5) return '图片最多连接 5 张参考图'
    }
    dest.inputs++
    links.get(source).outgoing.add(target)
  }
  // Topological traversal also catches cycles introduced by concurrent edits.
  const ready = [...links.keys()].filter(id => links.get(id).inputs === 0)
  for (const id of ready) {
    for (const target of links.get(id).outgoing) {
      if (--links.get(target).inputs === 0) ready.push(target)
    }
  }
  return ready.length === links.size ? '' : '不能创建循环连线'
}

export function connectionError(canvas, source, target) {
  return graphError(canvas.nodes, [...Object.values(canvas.edges), { source, target }])
}

export function validateCanvas(canvas) {
  check(onlyKeys(canvas, ['version', 'nodes', 'edges']) && canvas.version === 1 &&
    isRecord(canvas.nodes) && isRecord(canvas.edges), '画布结构无效')
  const nodes = Object.entries(canvas.nodes)
  check(nodes.length <= 500, '每张画布最多 500 个节点')
  for (const [id, node] of nodes) validateNode(id, node)
  for (const [id, edge] of Object.entries(canvas.edges)) {
    check(onlyKeys(edge, ['id', 'source', 'target', 'order']) && validId(id) && edge.id === id &&
      Number.isFinite(edge.order) && edge.order >= 0, '画布连线无效')
  }
  const error = graphError(canvas.nodes, Object.values(canvas.edges))
  check(!error, error)
}

// Small, deterministic change detector, never used for identity or authorization.
function fingerprint(parts) {
  const value = JSON.stringify(parts)
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(36) + '-' + value.length.toString(36)
}

function compile(nodes, node, incoming) {
  if (!node) return { input: { prompt: '' }, signature: '', error: '画布节点不存在' }
  const prompts = [], images = [], selections = []
  let error = ''
  incoming.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1))
  for (const edge of incoming) {
    const source = nodes[edge.source]
    const selected = currentResult(source)
    // Result IDs survive project copies even when file URLs are remapped.
    selections.push([edge.source, selected?.id])
    if (source?.kind === 'image') {
      if (selected?.url) images.push(selected.url)
      else error ||= '上游图片尚无结果'
    } else {
      const text = source?.kind === 'text' ? source.prompt : selected?.text
      if (text?.trim()) prompts.push(text.trim())
      else error ||= source?.kind === 'text' ? '上游文本为空' : '上游文案尚无结果'
    }
  }
  if (node.prompt.trim()) prompts.push(node.prompt.trim())
  const prompt = prompts.join('\n')
  const input = { prompt }
  if (images.length) {
    input.reference = images[0]
    if (node.kind === 'image') input.references = images
  }
  const media = node.kind === 'image' || node.kind === 'video'
  if (media && node.ratio) input.ratio = node.ratio
  if (node.kind === 'video' && node.duration) input.duration = node.duration
  if (node.twoFrames) {
    if (images.length === 2) input.lastFrame = images[1]
    else error ||= '请连接首帧和尾帧两张图片'
  }
  if (!prompt) error ||= '请填写提示词或连接文本'
  if (prompt.length > (media ? 16000 : 100000)) error ||= '合并后的提示词过长，请缩短输入'
  const signature = fingerprint([node.kind, prompt, input.ratio, input.duration, selections])
  return { input, signature, error }
}

export function canvasInput(canvas, nodeId) {
  const incoming = Object.values(canvas.edges).filter(edge => edge.target === nodeId)
  return compile(canvas.nodes, canvas.nodes[nodeId], incoming)
}

export function staleNodes(canvas) {
  const stale = new Set()
  const incoming = new Map(), outgoing = new Map()
  for (const edge of Object.values(canvas.edges)) {
    if (!incoming.has(edge.target)) incoming.set(edge.target, [])
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, [])
    incoming.get(edge.target).push(edge)
    outgoing.get(edge.source).push(edge.target)
  }
  for (const node of Object.values(canvas.nodes)) {
    const saved = currentResult(node)?.signature
    if (!saved) continue
    const { error, signature } = compile(canvas.nodes, node, incoming.get(node.id) || [])
    if (error || saved !== signature) stale.add(node.id)
  }
  for (const id of stale) {
    for (const next of outgoing.get(id) || []) {
      if (currentResult(canvas.nodes[next])?.signature) stale.add(next)
    }
  }
  return stale
}
