import { cloudVoices, isLocalVoice } from '@manmu/core'

export function voiceProblem(caps, voice) {
  if (!isLocalVoice(voice)) return ''
  if (!caps) return '正在读取本地音色'
  if (!caps.localSpeech.available) return caps.localSpeech.reason || '当前服务不支持本地配音'
  if (!caps.localSpeech.voices.some((v) => v.id === voice))
    return '本机未安装该音色，请改选其他音色或上传配音'
  return ''
}

export function voiceOptions(caps, current) {
  const local = caps?.localSpeech.available ? caps.localSpeech.voices : []
  const entries = local.map((v) => [v.id, [v.name, v.locale, '本地'].filter(Boolean).join(' · ')])
  if (current && voiceProblem(caps, current)) entries.unshift([current, current + ' · 不可用'])
  return [...entries, ...(caps?.cloudVoices || cloudVoices).map((v) => [v, v + ' · 云端'])]
}
