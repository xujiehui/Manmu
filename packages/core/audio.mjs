import { assignedVoice } from './review.mjs'
import { cameraAt, cameraPath } from './post.mjs'

export const projectVoice = (project, shot) => assignedVoice(project, shot) || 'Tingting'

function currentLine(shot, voice) {
  return {
    dialogue: shot.dialogue || '',
    speaker: shot.speaker || '',
    voice: voice || shot.voice || 'Tingting',
    speed: Number(shot.speed || 1),
  }
}

export function audioStatus(shot, voice) {
  if (!shot.audio) return 'missing'
  const meta = shot.audioMeta?.[shot.audio]
  const recorded = meta?.confirmed || meta
  if (!recorded || !['generated', 'confirmed'].includes(recorded.source)) {
    return shot.spoken != null && shot.spoken !== shot.dialogue ? 'stale' : 'unverified'
  }
  const expected = currentLine(shot, voice)
  if (Object.keys(expected).some(key => recorded[key] == null)) return 'unverified'
  return Object.keys(expected).every(key => recorded[key] === expected[key]) ? 'matched' : 'stale'
}

// Each URL keeps its own original generation evidence and edit range. Selecting a
// previous take never infers what it said from today's script.
export function selectAudio(shot, url, meta) {
  const audioMeta = { ...shot.audioMeta }
  if (shot.audio) {
    const range = shot.audioRange?.url === shot.audio ? shot.audioRange : null
    audioMeta[shot.audio] = { ...audioMeta[shot.audio], range }
  }
  if (url && meta) audioMeta[url] = { ...audioMeta[url], ...meta }
  const selected = audioMeta[url]
  return {
    audio: url,
    audioMeta,
    audioRange: selected?.range || null,
    spoken: selected?.confirmed?.dialogue ?? selected?.dialogue ?? null,
  }
}

export function confirmAudio(shot, voice, duration) {
  if (!shot.audio) return {}
  const confirmed = { ...currentLine(shot, voice), source: 'confirmed', at: Date.now() }
  return selectAudio(shot, shot.audio, {
    confirmed,
    ...(Number.isFinite(duration) && duration > 0 ? { duration } : {}),
  })
}

export function audioBounds(shot, actualDuration = Infinity) {
  const range = shot.audioRange?.url === shot.audio ? shot.audioRange : null
  const from = Math.max(0, Number(range?.in) || 0)
  const to = Math.min(actualDuration, range?.out == null ? Infinity : Number(range.out))
  return { from, to, duration: Math.max(0, to - from) }
}

// Compare the effective range at the project's 48 kHz mix rate.
export function audioOverflows(duration, seconds) {
  return Math.round(duration * 48000) > Math.round(seconds * 48000)
}

export function fitAudio(shot, actualDuration) {
  const { duration } = audioBounds(shot, actualDuration)
  if (!Number.isFinite(duration) || duration <= shot.duration) return {}
  return { duration: Math.ceil(duration * 10) / 10 }
}

export function trimAudio(shot, actualDuration) {
  const { from, duration } = audioBounds(shot, actualDuration)
  if (!shot.audio || !Number.isFinite(duration) || duration <= shot.duration) return {}
  return { audioRange: { url: shot.audio, in: from, out: from + Number(shot.duration) } }
}

export function splitBlocker(shot, actualDuration) {
  if (!shot.audio) return ''
  if (!(actualDuration > 0 && Number.isFinite(actualDuration))) return '尚未读取配音时长，暂时无法分割'
  const { duration } = audioBounds(shot, actualDuration)
  if (audioOverflows(duration, shot.duration)) return '配音超过当前镜头，请先延长镜头或确认裁剪配音'
  return ''
}

export function splitShot(shot, offset, nextId) {
  const first = { ...shot, duration: offset }
  const next = { ...shot, id: nextId, duration: Math.round((shot.duration - offset) * 1000) / 1000 }
  if (shot.video) next.trim = Math.round((Number(shot.trim || 0) + offset) * 1000) / 1000
  const path = cameraPath(shot)
  if (path && shot.motion === '关键帧') {
    const mid = cameraAt(path, offset / shot.duration)
    first.camera = [path[0], mid]
    next.camera = [mid, path[1]]
  }
  if (shot.audio) {
    // An open end means "through the end of the source", not the current shot
    // duration. Preserve it across repeated splits until an explicit trim.
    const { from, to } = audioBounds(shot)
    const boundary = Math.min(to, from + offset)
    first.audioRange = { url: shot.audio, in: from, out: boundary }
    next.audioRange = { url: shot.audio, in: boundary, out: Number.isFinite(to) ? to : null }
  }
  return [first, next]
}
