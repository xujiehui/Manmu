export const modelOptions = {
  text: ['gpt-6.1-terra'],
  image: ['gpt-image-2', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'],
  video: ['gemini-omni-1.2-flash'],
  speech: ['gpt-4o-mini-tts'],
}
export const models = Object.fromEntries(Object.entries(modelOptions).map(([kind, choices]) => [kind, choices[0]]))
export const cloudVoices = [
  'alloy', 'coral', 'nova', 'onyx', 'marin', 'cedar', 'ash',
  'ballad', 'echo', 'fable', 'sage', 'shimmer', 'verse',
]
// Unknown or unavailable system voices must never cause a switch to a billed service.
export const isLocalVoice = voice => !cloudVoices.includes(voice) && !String(voice).startsWith('cloud:')
export const voiceKey = (provider, id) => provider === 'openai' ? id : 'cloud:' + provider + ':' + id
export const providerNames = {
  openai: 'OpenAI', gemini: 'Gemini', local: '本地', ark: '火山方舟', doubao: '豆包语音', compatible: '兼容服务',
}
export const builtinProvider = kind => kind === 'video' ? 'gemini' : modelOptions[kind] ? 'openai' : 'local'
export function supportsVision(profileId, model, profile) {
  if (profileId === 'openai') return modelOptions.text.includes(model)
  return !!profile && profile.id === profileId && profile.enabled !== false &&
    ['ark', 'compatible'].includes(profile.provider) && Array.isArray(profile.models?.text) &&
    profile.models.text.includes(model) && Array.isArray(profile.visionModels) && profile.visionModels.includes(model)
}
export function supportsMask(profileId, model, profile) {
  if (profileId === 'openai') return modelOptions.image.includes(model)
  return !!profile && profile.id === profileId && profile.enabled !== false && profile.provider === 'compatible' &&
    profile.edits === true && profile.models?.image?.includes(model) && !!profile.maskModels?.includes(model)
}
export const costs = { text: 2, image: 10, video: 80, speech: 2, 'local-speech': 0, export: 0 }
export const kinds = {
  text: '剧本',
  image: '画面',
  video: '视频',
  speech: '配音',
  'local-speech': '本地配音',
  export: '导出',
}
