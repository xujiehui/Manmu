import { cameraPath, captionStyle } from './post.mjs'

export function assignedVoice(project, shot) {
  if (shot.voice) return shot.voice
  const roles = (project.assets || []).filter((a) => a.type === '角色')
  const linked = roles.filter((a) => shot.assetIds?.includes(a.id))
  const fixed = linked.find(a => shot.bindings?.[a.id] && (shot.bindings[a.id].name ?? a.name) === shot.speaker)
  if (fixed) return shot.bindings[fixed.id].voice || ''
  const follows = a => !(shot.assetIds?.includes(a.id) && shot.bindings?.[a.id])
  return (
    linked.find((a) => a.name === shot.speaker && follows(a))?.voice ||
    roles.find((a) => a.name === shot.speaker && follows(a))?.voice ||
    ''
  )
}

// Only content presented for review belongs here. Comments, assignments, locks
// and unrelated project revisions must not invalidate a decision.
export function reviewSnapshot(project, episode, shot) {
  const range = shot.audio && shot.audioRange?.url === shot.audio ? shot.audioRange : null

  return {
    episodeId: episode.id ?? '',
    shotId: shot.id ?? '',
    ratio: project.ratio || '9:16',
    scene: shot.scene || '',
    framing: shot.framing || '',
    description: shot.description || '',
    image: shot.image || '',
    video: shot.video || '',
    audio: shot.audio || '',
    dialogue: shot.dialogue || '',
    speaker: shot.speaker || '',
    voice: assignedVoice(project, shot),
    speed: Number(shot.speed || 1),
    duration: Number(shot.duration || 0),
    volume: Number(shot.volume ?? 1),
    trim: Number(shot.trim || 0),
    audioIn: Number(range?.in || 0),
    audioOut: range?.out == null ? null : Number(range.out),
    motion: shot.motion || '',
    ...(!shot.video && shot.motion === '关键帧' && { camera: JSON.stringify(cameraPath(shot)) }),
    transition: shot.transition || '',
    music: episode.music || '',
    musicVolume: Number(episode.musicVolume ?? 0.2),
    musicDuck: !!(episode.music && episode.musicDuck === true && shot.audio && (shot.volume ?? 1) > 0),
    captionStyle: captionStyle(shot.dialogue?.trim() ? episode.captionStyle : null),
  }
}

export function isApproved(project, episode, shot) {
  const review = project.reviews?.[shot.id]
  const saved = review?.approved?.snapshot
  if (review?.status !== '已通过' || !saved) return false
  const current = reviewSnapshot(project, episode, shot)
  const previous = { musicDuck: false, captionStyle: 'classic', ...saved }
  return Object.keys(current).every((key) => current[key] === previous[key])
}

export function reviewStatus(project, episode, shot) {
  const status = project.reviews?.[shot.id]?.status
  return status === '已通过' && !isApproved(project, episode, shot) ? '待复核' : status
}
