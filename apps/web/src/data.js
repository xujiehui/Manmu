import { emptyCanvas, validateCanvas } from '@manmu/core/canvas'
export const uid = () => crypto.randomUUID()
export const pad = (n, d = 2) => String(n).padStart(d, '0')
export const clock = (t) => pad(Math.floor(t / 60)) + ':' + pad(Math.floor(t % 60))
export const stamp = (t) => {
  const ticks = Math.round(t * 10)
  return clock(ticks / 10) + '.' + (ticks % 10)
}
export const seconds = (shots) => shots.reduce((t, s) => t + Number(s.duration), 0)
export { models, costs, kinds } from '@manmu/core'
export const blankShot = () => ({
  id: uid(),
  description: '',
  framing: '中景',
  duration: 4,
  scene: '场景 1',
  dialogue: '',
  speaker: '旁白',
  motion: '固定',
  assetIds: [],
})
export const blankEpisode = (n = 1) => ({ id: uid(), name: '第 ' + pad(n) + ' 集', script: '', shots: [] })
export const projectData = (name, ratio = '9:16') => ({
  name,
  ratio,
  style: '日系漫画',
  assets: [],
  episodes: [blankEpisode()],
  budget: 0,
  reviews: {},
})
export function sample() {
  const p = projectData('凤凰之泪', '16:9')
  p.style = '手绘奇幻水彩，明亮的日光和细腻的笔触'
  p.attribution =
    '改编、裁切自 Pepper & Carrot, episode 37: The Tears of the Phoenix, © David Revoy, www.peppercarrot.com, CC BY 4.0 https://creativecommons.org/licenses/by/4.0/'
  const art = (i) => '/art/' + i + '.jpg'
  p.assets = [
    ['佩珀', '角色', 13, '年轻的旅行者，褐色长发，身穿白色上衣和红褐长袍。'],
    ['萝卜', '角色', 14, '橘黄色的小伙伴，喜欢藏在背篓里。'],
    ['火山港', '场景', 1, '海湾中的小镇，四季如夏，远方是冒烟的火山。'],
    ['港口集市', '场景', 16, '阳光穿过遮阳棚，街道两侧排列着各色小摊。'],
    ['火凤凰', '角色', 15, '火焰化成的双翼，金色眼眸。'],
    ['火山口', '场景', 8, '漆黑的岩壁间闪动着炽热的金色光芒。'],
  ].map(([name, type, i, description]) => ({ id: uid(), name, type, description, url: art(i) }))
  const data = [
    [
      '远景',
      '推近',
      5,
      '蔚蓝的海湾，木帆船缓缓驶入港口。远处的火山升起一缕浓烟，海鸥掠过晴朗的天空。',
      '穿过南海，我们终于抵达了火山岛。',
      [2],
    ],
    [
      '近景',
      '固定',
      4,
      '佩珀闭着眼睛微笑，背篓里的萝卜探出脑袋，盯着她手里的烤串。',
      '萝卜，你闻到了吗？',
      [0, 1, 3],
    ],
    ['全景', '右移', 4, '海风吹过热闹的集市，远处台阶通往山顶。', '小镇的街道上，飘满了香味。', [3]],
    ['中景', '推近', 3, '佩珀走到摊位前，热情地向摊主打招呼。', '老板，来一串！', [0, 1, 3]],
    ['特写', '左移', 3, '炉火升腾，烤架上的食物被烤得金黄。', '', [3]],
    ['全景', '拉远', 4, '她转身望向石阶，想起了此次远行的目的。', '差点忘了，我们还有正事。', [0, 3]],
    ['远景', '推近', 5, '俯瞰港口，佩珀正沿着通往山顶的阶梯向上走。', '沿着石阶，越过最后一片树荫。', [0, 2]],
    ['全景', '推近', 4, '火山口浓烟翻滚，熊熊火光映红了山间的岩石。', '山顶的空气愈发滚烫。', [5]],
    ['近景', '固定', 3, '一道金色强光照来，佩珀下意识抬手遮住双眼。', '这道光……', [0, 1, 5]],
    ['远景', '拉远', 5, '金色的凤凰在火山口张开双翼，照亮了整个山谷。', '人类，你为何而来？', [0, 4, 5]],
    ['特写', '推近', 4, '佩珀抬头望向凤凰，讲述此行的目的。', '我需要一滴凤凰的眼泪。', [0, 5]],
    ['全景', '左移', 4, '凤凰扬起翅膀，佩珀带着萝卜跑下山去。', '那你得先想办法让我感动！', [0, 4, 5]],
  ]
  let e = p.episodes[0]
  e.name = '第 01 集 · 火山之岛'
  e.shots = data.map(([framing, motion, duration, description, dialogue, a], i) => ({
    ...blankShot(),
    framing,
    motion,
    duration,
    description,
    dialogue,
    scene: i < 6 ? '港口集市' : '火山口',
    speaker: [1, 3, 5, 8, 10].includes(i) ? '佩珀' : [9, 11].includes(i) ? '火凤凰' : '旁白',
    assetIds: a.map((n) => p.assets[n].id),
    image: art(i + 1),
  }))
  e.script = e.shots
    .map(
      (s, i) =>
        (i === 0 || i === 6 ? '【' + s.scene + '】\n' : '') +
        '△' +
        s.description +
        (s.dialogue ? '\n' + s.speaker + '：' + s.dialogue : ''),
    )
    .join('\n\n')
  // The starter graph reuses the sample's real project assets, without fabricating generation history.
  const reference = (url) => ({ results: [{ id: 'original', at: Date.now(), url }], current: 'original' })
  const shot = e.shots[1]
  p.canvas = {
    version: 1,
    nodes: {
      idea: { id: 'idea', kind: 'text', x: 0, y: 0, title: '镜头描述', prompt: shot.description, results: [] },
      character: { id: 'character', kind: 'image', x: 0, y: 222, title: '场景参考 · 港口集市',
        prompt: p.assets[3].description, ratio: '16:9', ...reference(p.assets[3].url) },
      frame: { id: 'frame', kind: 'image', x: 380, y: 110, title: '港口集市 · 近景',
        prompt: p.style, ratio: p.ratio, ...reference(shot.image) },
      scene: { id: 'scene', kind: 'video', x: 760, y: 110, title: '集市漫游',
        prompt: '镜头缓慢推近，海风拂过发梢，街道上的人群来来往往。', duration: 4, ratio: p.ratio, results: [] },
    },
    edges: {
      a: { id: 'a', source: 'idea', target: 'frame', order: 1 },
      b: { id: 'b', source: 'character', target: 'frame', order: 2 },
      c: { id: 'c', source: 'frame', target: 'scene', order: 3 },
    },
  }
  return p
}

export function linkedAssets(p, s) {
  return p.assets.filter((a) => s.assetIds?.includes(a.id)).map((a) => ({ ...a, ...s.bindings?.[a.id] }))
}
export function snapshotAssets(p, s) {
  const entries = linkedAssets(p, s).map((a) => [
    a.id,
    { name: a.name, url: a.url, description: a.description, voice: a.voice },
  ])
  return Object.fromEntries(entries)
}

export async function api(path, method = 'GET', body) {
  const binary = body instanceof Blob
  const r = await fetch('/api' + path, {
    method,
    headers: body ? { 'Content-Type': binary ? body.type : 'application/json' } : {},
    body: binary ? body : JSON.stringify(body),
  })
  const data = await r.json().catch(() => null)
  if (!r.ok || !data)
    throw Object.assign(new Error(data?.error || '服务未连接，请稍后重试'), { status: r.status })
  return data
}

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
// Merge disjoint edits, never silently choose between two revisions of the same field.
export function reconcile(base, local, remote) {
  if (equal(base, local)) return remote
  if (equal(base, remote) || equal(local, remote)) return local
  if ([base, local, remote].every((v) => v && typeof v === 'object' && !Array.isArray(v))) {
    const out = {}
    for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
      const graph = key === 'canvas' && local.canvas && remote.canvas
      const val = reconcile(graph ? base.canvas ?? emptyCanvas() : base[key], local[key], remote[key])
      if (graph) validateCanvas(val)
      if (val !== undefined) out[key] = val
    }
    return out
  }
  if ([base, local, remote].every((v) => Array.isArray(v) && v.every((o) => o?.id))) {
    const ids = (a) => a.map((o) => o.id)
    const order = reconcileIds(ids(base), ids(local), ids(remote))
    const indexed = [base, local, remote].map((a) => Object.fromEntries(a.map((x) => [x.id, x])))
    const merged = reconcile(...indexed)
    return order.map((k) => merged[k]).filter(Boolean)
  }
  throw Error('另一位成员也修改了这个字段')
}
function reconcileIds(base, a, b) {
  if (equal(a, b) || equal(base, b)) return a
  if (equal(base, a)) return b
  throw Error('镜头顺序发生冲突')
}
