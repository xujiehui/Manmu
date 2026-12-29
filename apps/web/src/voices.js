import { cloudVoices, isLocalVoice, voiceKey } from '@manmu/core'

function cloudOptions(caps, route) {
  const profileId = route?.profileId || caps?.defaults?.speech?.profileId || 'openai'
  if (profileId === 'openai') return (caps?.cloudVoices || cloudVoices).map(v => [v, v + ' · 云端'])
  const profile = caps?.profiles?.find(p => p.id === profileId && p.enabled && p.models.speech)
  return profile?.voices.map(v => [voiceKey(profile.provider, v), v + ' · ' + profile.name]) || []
}

export function voiceProblem(caps, voice, route) {
  if (!isLocalVoice(voice)) return cloudOptions(caps, route).some(([id]) => id === voice)
    ? '' : '当前模型不支持该音色，请改选音色或模型'
  if (!caps) return '正在读取本地音色'
  if (!caps.localSpeech.available) return caps.localSpeech.reason || '当前服务不支持本地配音'
  if (!caps.localSpeech.voices.some((v) => v.id === voice))
    return '本机未安装该音色，请改选其他音色或上传配音'
  return ''
}

export function voiceOptions(caps, current, route) {
  const local = caps?.localSpeech.available ? caps.localSpeech.voices : []
  const entries = local.map((v) => [v.id, [v.name, v.locale, '本地'].filter(Boolean).join(' · ')])
  if (current && voiceProblem(caps, current, route)) entries.unshift([current, current + ' · 不可用'])
  return [...entries, ...cloudOptions(caps, route)]
}
