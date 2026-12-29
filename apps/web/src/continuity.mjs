import { assetVersions } from '@manmu/core/script'
import { boundAsset, pinAsset } from './character.mjs'

const voice = (asset) => asset.voice || 'Tingting'
const reference = (asset) => ({
  name: asset.name,
  url: asset.url || '',
  description: asset.description || '',
  ...(asset.type === '角色' && { voice: voice(asset), character: pinAsset(asset).character }),
})

function inspect(asset, shot, speaking) {
  const bound = shot.assetIds?.includes(asset.id) || false
  const pinned = bound && !!shot.bindings?.[asset.id]
  const active = reference(pinned ? boundAsset(asset, shot) : asset)
  if (speaking && shot.voice) active.voice = shot.voice
  const baseline = reference(asset)
  const reasons = []
  if (!bound) reasons.push(asset.ambiguous ? '同名角色待选择' : asset.missing ? '没有角色设定' : '角色未绑定')
  if (active.url !== baseline.url) reasons.push(asset.type === '角色' ? '造型不同' : '参考图不同')
  if (active.name !== baseline.name || active.description !== baseline.description) reasons.push('设定不同')
  if (JSON.stringify(active.character) !== JSON.stringify(baseline.character)) reasons.push('造型设定不同')
  if (active.voice !== baseline.voice) reasons.push('音色不同')
  // Dismissals apply only to this exact pair of versions and this line of dialogue.
  const signature = reasons.length
    ? JSON.stringify([baseline, active, bound, shot.speaker, shot.dialogue])
    : ''
  const decision = shot.continuity?.[asset.id]
  const status = !signature ? '一致' : decision?.signature === signature ? decision.status : '待确认'
  return { bound, pinned, speaking, active, reasons, signature, status }
}

export function traceProject(project) {
  const tracks = new Map()
  const roles = new Map()
  function add(asset) {
    const track = { asset, rows: [], pending: 0 }
    tracks.set(asset.id, track)
    return track
  }
  for (const asset of project.assets) {
    if (!['角色', '场景', '道具'].includes(asset.type)) continue
    const track = add(asset)
    if (asset.type === '角色') {
      const name = asset.name.trim()
      if (!roles.has(name)) roles.set(name, [])
      roles.get(name).push(track)
    }
  }
  for (const episode of project.episodes) {
    episode.shots.forEach((shot, index) => {
      const used = new Set((shot.assetIds || []).map((id) => tracks.get(id)).filter(Boolean))
      const name = shot.speaker?.trim()
      let speaker
      if (name && name !== '旁白' && shot.dialogue?.trim()) {
        const matches = roles.get(name) || []
        speaker =
          matches.find((t) => used.has(t)) ||
          [...used].find((t) => t.asset.type === '角色' && shot.bindings?.[t.asset.id]?.name === name)
        if (!speaker && matches.length === 1) speaker = matches[0]
        if (!speaker) {
          const id = 'speaker:' + name
          speaker =
            tracks.get(id) || add({ id, type: '角色', name, missing: true, ambiguous: !!matches.length })
          speaker.candidates = matches.map((t) => t.asset)
        }
        used.add(speaker)
      }
      for (const track of used) {
        const row = inspect(track.asset, shot, track === speaker)
        track.rows.push({ ...row, episode, shot, index, key: episode.id + ':' + shot.id })
        if (row.status === '待确认') track.pending++
      }
    })
  }
  return [...tracks.values()]
}

export function referencesFor({ asset, rows }) {
  const options = []
  const seen = new Set()
  function add(label, values) {
    const ref = reference({ ...asset, ...values })
    const key = JSON.stringify(ref)
    if (seen.has(key)) return
    seen.add(key)
    options.push({ label, ref })
  }
  add('项目默认', asset)
  for (const v of asset.characterVersions || []) {
    add('角色设定 · ' + new Date(v.date).toLocaleString(), v.data)
  }
  for (const v of assetVersions(asset)) {
    add(v.name || '历史版本', {
      url: v.url,
      description: v.description ?? asset.description,
      voice: v.voice || asset.voice,
    })
  }
  for (const row of rows) {
    if (row.bound) add(row.episode.name + ' · 镜头 ' + (row.index + 1), row.active)
  }
  return options
}

export function protection(studio, shot) {
  if (studio.readOnly) return '只读'
  if (shot.locked) return '已锁定'
  if (studio.project.reviews?.[shot.id]?.status === '已通过') return '审片通过'
  if (studio.remoteLock(shot.id)) return '他人编辑中'
  return ''
}

// Revalidate every selected shot against the latest project before producing one undoable patch.
export function applyDecision(studio, { trackId, keys, action, version, candidateId }) {
  const { project } = studio
  const track = traceProject(project).find((t) => t.asset.id === trackId)
  const chosen = new Set(keys)
  const rows = track?.rows.filter((r) => chosen.has(r.key))
  if (!rows?.length || rows.length !== chosen.size || rows.some((r) => protection(studio, r.shot))) {
    throw Error('镜头已变化或无法编辑，请重新选择')
  }
  const updates = new Map()
  let asset = track.asset
  let assets = project.assets
  let ref
  if (action === 'pin') {
    if (asset.missing) {
      if (track.candidates.length) {
        asset = track.candidates.find((a) => a.id === candidateId)
        if (!asset) throw Error('请选择同名角色')
      } else {
        asset = { type: '角色', name: asset.name, id: crypto.randomUUID(), description: '', url: '' }
        assets = [...assets, asset]
      }
      ref = reference(asset)
    } else {
      ref = referencesFor(track)[version]?.ref
      if (!ref) throw Error('参考版本不存在')
    }
  } else if (!['ignore', 'reset'].includes(action)) throw Error('无效操作')
  for (const row of rows) {
    const { shot } = row
    const continuity = { ...shot.continuity }
    delete continuity[trackId]
    let next = { ...shot, continuity }
    if (action === 'pin') {
      next.assetIds = [...new Set([...(shot.assetIds || []), asset.id])]
      next.bindings = { ...shot.bindings, [asset.id]: ref }
      if (row.speaking) next.voice = ref.voice
      const { signature } = inspect(asset, next, row.speaking)
      if (signature) continuity[asset.id] = { signature, status: '已确认' }
    } else if (action === 'ignore' && row.signature) {
      continuity[trackId] = { signature: row.signature, status: '已忽略' }
    }
    updates.set(row.key, next)
  }
  const episodes = project.episodes.map((ep) => ({
    ...ep,
    shots: ep.shots.map((s) => updates.get(ep.id + ':' + s.id) || s),
  }))
  return { assets, episodes }
}
