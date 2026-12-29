import { ffmpeg, inspectMedia } from './media-process.mjs'
import { audioBounds, audioOverflows, audioStatus, projectVoice } from '@manmu/core/audio'
import { isApproved } from '@manmu/core/review'

// MP3 duration metadata may include encoder padding; framecrc reports the actual
// decoded PCM sample count without buffering the waveform in the server process.
async function decodedDuration(path, signal) {
  const report = await ffmpeg([
    '-i', path, '-map', '0:a:0', '-af', 'aresample=48000,asetnsamples=n=48000:p=0',
    '-f', 'framecrc', 'pipe:1',
  ], { signal })
  const samples = report.split('\n').reduce((sum, line) =>
    /^0,/.test(line) ? sum + Number(line.split(',')[3]) : sum, 0)
  return samples / 48000
}

// A check has its own file cache: project membership and file availability can change
// between requests. The same file may serve several shots or several distinct roles.
async function probeFiles(urls, speech, resolveFile, signal) {
  const files = new Map()
  const queue = urls.values()
  async function worker() {
    for (const url of queue) {
      signal?.throwIfAborted()
      try {
        const path = resolveFile(url)
        const info = await inspectMedia(path, signal)
        if (speech.has(url) && info.streams.some(s => s.codec_type === 'audio')) {
          info.speechDuration = await decodedDuration(path, signal)
        }
        files.set(url, info)
      } catch {
        // Never expose local paths, subprocess errors or ownership information.
        signal?.throwIfAborted()
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, urls.size) }, worker))
  return files
}

function duration(file, type) {
  const stream = file?.streams.find(s => s.codec_type === type)
  if (!stream) return 0
  const seconds = Number(stream.duration || file.format.duration)
  return Number.isFinite(seconds) ? seconds : 0
}

function picture(file, video) {
  const track = file?.streams.find(s => s.codec_type === 'video')
  if (!track?.width || !track.height || !track.codec_name) return false
  const still = ['image2', 'jpeg_pipe', 'png_pipe', 'webp_pipe', 'gif', 'bmp_pipe'].includes(file.format.format_name)
  return video ? !still && duration(file, 'video') > 0 : still
}

// Build the same timing and audio ranges for the interactive check and the actual export.
export async function prepareExport({ project, episode, format, resolveFile, signal, fps = 25 }) {
  signal?.throwIfAborted()
  const issues = []
  const items = []
  const issue = (code, severity, detail, item) => {
    const message = item ? '第 ' + item.n + ' 镜：' + detail : detail
    issues.push({ code, severity, message, ...(item?.shot.id ? { shotId: item.shot.id } : {}) })
  }
  if (!['mp4', 'zip', 'srt', 'stems'].includes(format)) issue('INVALID_FORMAT', 'error', '不支持的导出格式')
  const shots = episode?.shots
  if (!Array.isArray(shots) || !shots.length) issue('EMPTY_EPISODE', 'error', '请先添加镜头')
  else if (shots.length > 500) issue('TOO_MANY_SHOTS', 'error', '每次最多导出 500 个镜头')
  if (issues.length) return { issues, items }
  const urls = new Set()
  const speech = new Set()
  const stems = format === 'stems'
  const movie = format === 'mp4'
  let start = 0
  let startFrame = 0
  for (const shot of shots) {
    const ms = Math.round(Number(shot?.duration) * 1000)
    const valid = Number.isFinite(ms) && ms >= 100 && ms <= 300000
    const end = start + (valid ? ms : 0)
    // Round cumulative edit points, not individual shots, to avoid frame drift.
    const endFrame = Math.round(end / 1000 * fps)
    const text = String(shot?.dialogue || '').trim().replace(/\s+/g, ' ')
    const item = { shot: shot || {}, n: items.length + 1, text, start, end, frames: endFrame - startFrame }
    items.push(item)
    if (!valid) issue('INVALID_DURATION', 'error', '时长应在 0.1 到 300 秒之间', item)
    start = end
    startFrame = endFrame
    if (format === 'srt' || !shot) continue
    if (!stems && shot.video) urls.add(shot.video)
    if (!stems && shot.image && (format === 'zip' || !shot.video)) urls.add(shot.image)
    if (shot.audio) {
      urls.add(shot.audio)
      if (movie || stems) speech.add(shot.audio)
    }
  }
  if (start > 3600000) issue('EPISODE_LONG', 'error', '单集导出最长 60 分钟')
  if (format === 'srt') {
    if (!items.some(i => i.text)) issue('EMPTY_CAPTIONS', 'warning', '本集没有对白，字幕文件将为空')
    return { issues, items }
  }
  if (episode.music) urls.add(episode.music)
  const files = await probeFiles(urls, speech, resolveFile, signal)
  let audible = false
  if (episode.music) {
    if (duration(files.get(episode.music), 'audio') <= 0) issue('MUSIC_INVALID', 'error', '背景音乐不可用，请重新导入')
    else if (episode.musicVolume <= 0) issue('MUSIC_MUTED', 'warning', '背景音乐音量为零')
    else audible = true
  }
  for (const item of items) {
    const { shot, text } = item
    const nominal = (item.end - item.start) / 1000
    const seconds = movie ? Math.min(nominal, item.frames / fps) : nominal
    if (!shot.video && !shot.image && movie) issue('MISSING_VISUAL', 'error', '缺少画面', item)
    if (!stems && shot.image && (!shot.video || !movie) && !picture(files.get(shot.image), false)) {
      issue('INVALID_VISUAL', 'error', '图片不可用，请更换素材', item)
    }
    if (!stems && shot.video) {
      const video = files.get(shot.video)
      const length = duration(video, 'video')
      const trim = Number(shot.trim ?? 0)
      if (!picture(video, true)) issue('INVALID_VISUAL', 'error', '视频不可用，请更换素材', item)
      else if (!Number.isFinite(trim) || trim < 0 || trim >= length) {
        issue('TRIM_INVALID', movie ? 'error' : 'warning', '视频入点超出素材时长', item)
      } else if (movie && length - trim + 0.04 < seconds) {
        issue('VIDEO_SHORT', 'warning', '视频短于镜头，末帧将停留至镜头结束', item)
      }
    }
    if (shot.audio) {
      const file = files.get(shot.audio)
      const length = file?.speechDuration ?? duration(file, 'audio')
      if (!(length > 0)) issue('AUDIO_INVALID', 'error', '配音不可用，请重新导入或生成', item)
      else {
        const { from, to, duration: active } = audioBounds(shot, length)
        if (active > 0) item.speech = { from, to }
        if (audioOverflows(active, seconds)) {
          issue('AUDIO_LONG', movie || stems ? 'error' : 'warning',
            '配音时长 ' + active.toFixed(3) + ' 秒超过镜头可用的 ' + seconds.toFixed(3) + ' 秒，请延长画面或明确裁剪配音', item)
        }
        if (active <= 0 || shot.volume <= 0) issue('AUDIO_MUTED', 'warning', '配音静音或不在剪辑区间内', item)
        else audible = true
      }
      const status = audioStatus(shot, projectVoice(project, shot))
      if (status === 'stale') {
        issue('AUDIO_STALE', 'warning', '台词、说话人、音色或语速已变化，请核对当前配音', item)
      } else if (status === 'unverified' && (movie || stems)) {
        issue('AUDIO_UNVERIFIED', 'warning', '录音待核对，请试听并确认对应的台词与音色', item)
      }
    } else if (text && (movie || stems)) issue('AUDIO_MISSING', 'warning', '对白尚未配音', item)
    if (movie && !isApproved(project, episode, shot)) {
      issue('REVIEW_PENDING', project.teamReview === true ? 'error' : 'warning', '当前版本尚未通过审片', item)
    }
  }
  if ((movie || stems) && !audible) issue('SILENT', 'warning', '本集将以静音导出')
  return { issues, items }
}

export async function preflight(options) {
  return (await prepareExport(options)).issues
}
