import { isLocalVoice } from '@manmu/core'
import { projectVoice as voiceOf } from '@manmu/core/audio'
import { promptDescription, referenceImages } from './character.mjs'
import { linkedAssets, pad } from './data.js'

export const videoMotions = {
  推近: '镜头沿视线缓慢推近，突出主体细节',
  拉远: '镜头平稳拉远，逐渐展现周围环境',
  跟拍: '镜头同步跟拍主体，保持主体在画面中的位置稳定',
  横移: '镜头水平横移，保持机位高度不变，呈现前后景视差',
  环绕: '镜头围绕主体缓慢环绕，保持主体居中',
  固定: '固定机位，保持构图和焦距不变',
}

export function request(p, s, i, type) {
  const voice = voiceOf(p, s)
  if (type === 'audio') type = isLocalVoice(voice) ? 'local-speech' : 'speech'
  const asset = linkedAssets(p, s)
  const speech = type.endsWith('speech')
  const description = type === 'video' ? s.action || s.description : s.description
  const prompt = speech
    ? s.dialogue
    : [
        description,
        p.style,
        s.framing,
        type === 'video' && Object.hasOwn(videoMotions, s.videoMotion)
          ? '运镜：' + videoMotions[s.videoMotion] : s.motion,
        ...asset.map((a) => a.name + '：' + promptDescription(a)),
        '不加文字、水印与对白框。',
      ].join('，')
  const refs = type === 'image' ? referenceImages(asset) : undefined
  const ref = type === 'video' ? s.image : refs?.[0]
  return {
    type,
    shotId: s.id,
    label:
      '镜头 ' +
      pad(i + 1) +
      ' · ' +
      { image: '画面', video: '视频', speech: '配音', 'local-speech': '本地配音' }[type],
    input: {
      voice,
      speaker: s.speaker || '',
      speed: s.speed || 1,
      prompt,
      ratio: p.ratio,
      reference: ref,
      duration: s.duration,
      references: refs,
    },
  }
}

export function visualInputChanged(project, shot, { type, input }) {
  const latest = request(project, shot, 0, type).input
  return latest.prompt !== input.prompt || latest.ratio !== input.ratio ||
    latest.reference !== input.reference || (type === 'video' && latest.duration !== input.duration) ||
    JSON.stringify(latest.references) !== JSON.stringify(input.references)
}
