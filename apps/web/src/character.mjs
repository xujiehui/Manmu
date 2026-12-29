import { assignedVoice } from '@manmu/core/review'
import { shotReferenceKey } from '@manmu/core/character'

export {
  boundAsset, pinAsset, promptDescription, referenceImages, referenceChanged, shotReferenceKey,
} from '@manmu/core/character'

export function characterVersion(asset) {
  const { name, description = '', url = '', voice = '', character = {} } = asset
  return { name, description, url, voice, character }
}

export function inspectChange(project, asset, draft) {
  const next = { ...project, assets: project.assets.map(a => a.id === asset.id ? { ...a, ...draft } : a) }
  return project.episodes.flatMap(episode => episode.shots.flatMap((shot, index) => {
    const bound = shot.assetIds?.includes(asset.id)
    const speaking = asset.type === '角色' && shot.dialogue?.trim() &&
      (shot.speaker === asset.name || shot.speaker === draft.name)
    if (!bound && !speaking) return []
    const pinned = bound && !!shot.bindings?.[asset.id]
    const image = bound && !pinned && shotReferenceKey(project, shot) !== shotReferenceKey(next, shot)
    const audio = !!speaking && assignedVoice(project, shot) !== assignedVoice(next, shot)
    return [{ episode, shot, index, pinned, image, audio, bound }]
  }))
}

export function updateAsset(studio, asset, draft, label) {
  const { project } = studio
  const versions = label ? [{
    id: crypto.randomUUID(), label, date: Date.now(), data: characterVersion(asset),
  }, ...(asset.characterVersions || [])].slice(0, 30) : asset.characterVersions
  const assets = project.assets.map(a => a.id === asset.id ?
    { ...a, ...draft, ...(versions && { characterVersions: versions }) } : a)
  // Backfill the previous reference only for legacy shots that have a picture but no provenance.
  const affected = new Set(inspectChange(project, asset, draft).filter(r => r.image).map(r => r.shot))
  const episodes = project.episodes.map(ep => ({ ...ep, shots: ep.shots.map(shot => {
    if (!affected.has(shot) || !shot.image || shot.locked || studio.remoteLock(shot.id) ||
      project.reviews?.[shot.id]?.status === '已通过' ||
      (shot.referenceImage === shot.image && shot.imageReferenceKey)) return shot
    return { ...shot, referenceImage: shot.image, imageReferenceKey: shotReferenceKey(project, shot) }
  }) }))
  return { assets, episodes }
}
