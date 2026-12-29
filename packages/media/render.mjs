import { createWriteStream } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import archiver from 'archiver'
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { ffmpeg, speechFilter, volume } from './media-process.mjs'
import { prepareExport } from './preflight.mjs'
import { renderStems } from './stems.mjs'

const pad = (n, size = 2) => String(n).padStart(size, '0')
const font = ['PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Noto Sans SC', 'SimHei']
  .find(name => GlobalFonts.has(name))
function timecode(ms) {
  return pad(Math.floor(ms / 3600000)) + ':' + pad(Math.floor(ms / 60000) % 60) + ':' +
    pad(Math.floor(ms / 1000) % 60) + ',' + pad(ms % 1000, 3)
}

function srt(items) {
  return items.filter(item => item.text).map(({ start, end, text }, i) =>
    [i + 1, timecode(start) + ' --> ' + timecode(end), text, ''].join('\r\n')).join('\r\n')
}

async function bundle({ items, episode, project, path, signal, resolveFile }) {
  const archive = archiver('zip', { store: true })
  archive.on('warning', err => archive.destroy(err))
  const assets = new Map()
  function add(url, name) {
    if (!url) return
    if (assets.has(url)) return assets.get(url)
    const file = resolveFile(url)
    const extension = extname(file).toLowerCase()
    const entry = name + (/^\.[a-z0-9]{1,6}$/.test(extension) ? extension : '.bin')
    assets.set(url, entry)
    archive.file(file, { name: entry })
    return entry
  }
  const manifest = {
    name: project.name, ratio: project.ratio, attribution: project.attribution,
    episode: episode.name, music: add(episode.music, 'music'), musicVolume: episode.musicVolume,
    shots: items.map(({ n, start, end, shot }) => {
      const prefix = 'shots/' + pad(n, 3)
      return {
        n, id: shot.id, startMs: start, endMs: end, motion: shot.motion, transition: shot.transition,
        description: shot.description, dialogue: shot.dialogue, speaker: shot.speaker, volume: shot.volume,
        trim: shot.trim, audioRange: shot.audioRange?.url === shot.audio && shot.audioRange
          ? { in: shot.audioRange.in, out: shot.audioRange.out } : undefined,
        image: add(shot.image, prefix + '/image'),
        video: add(shot.video, prefix + '/video'), audio: add(shot.audio, prefix + '/speech')
      }
    })
  }
  if (project.attribution) archive.append(String(project.attribution), { name: 'CREDITS.txt' })
  archive.append(JSON.stringify(manifest, null, 2), { name: 'episode.json' })
  archive.append(srt(items), { name: 'episode.srt' })
  const finished = pipeline(archive, createWriteStream(path), { signal })
  await Promise.all([finished, archive.finalize()])
}

// Pre-render captions into a transparent image rather than interpolating user text into FFmpeg.
async function caption(text, width, height, path) {
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  let size = Math.round(Math.min(width, height) * 0.052)
  const lines = []
  if (text.length > 600) throw new Error('字幕过长，请拆分镜头')
  for (; size >= Math.min(width, height) * 0.03; size -= 2) {
    ctx.font = 'bold ' + size + 'px "' + (font || 'sans-serif') + '"'
    lines.length = 0
    let line = ''
    for (const character of text) {
      if (ctx.measureText(line + character).width > width * 0.85) {
        lines.push(line)
        line = ''
      }
      line += character
    }
    lines.push(line)
    if (lines.length <= 4) break
  }
  if (lines.length > 4) throw new Error('字幕超过画面安全区，请拆分镜头或关闭字幕烧录')
  ctx.textAlign = 'center'
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(3, size * 0.12)
  ctx.strokeStyle = '#000000e6'
  ctx.fillStyle = '#fff'
  lines.forEach((line, index) => {
    const y = height * 0.87 - (lines.length - index - 1) * size * 1.4
    ctx.strokeText(line, width / 2, y)
    ctx.fillText(line, width / 2, y)
  })
  await writeFile(path, await canvas.encode('png'))
}

function visualFilter(item, { width, height, fps }) {
  const { shot, frames } = item
  const size = width + ':' + height
  const crop = 'scale=' + size + ':force_original_aspect_ratio=increase,crop=' + size + ',setsar=1'
  const repeat = 'tpad=stop_mode=clone:stop_duration=' + Math.ceil(frames / fps + 1)
  if (shot.video || !['推近', '拉远', '左移', '右移'].includes(shot.motion)) {
    return crop + ',' + repeat + ',fps=' + fps
  }
  const t = '(on/' + Math.max(1, frames - 1) + ')'
  const z = shot.motion === '推近' ? '1+0.14*' + t : shot.motion === '拉远' ? '1.14-0.14*' + t : '1.14'
  const x = shot.motion === '左移' ? '(1-' + t + ')' : shot.motion === '右移' ? t : '0.5'
  return crop + ',scale=2*iw:2*ih,zoompan=z=' + z + ':x=(iw-iw/zoom)*' + x +
    ':y=(ih-ih/zoom)/2:d=' + frames + ':s=' + width + 'x' + height + ':fps=' + fps
}

async function renderClip(item, options) {
  const { shot, frames, text } = item
  const { fps, width, height, temp, signal, subtitles, resolveFile } = options
  const duration = frames / fps
  const source = resolveFile(shot.video || shot.image)
  const trim = Math.max(0, Number(shot.trim) || 0)
  const args = []
  if (shot.video && trim) args.push('-ss', String(trim))
  args.push('-i', source)
  const filters = [visualFilter(item, options), 'trim=end_frame=' + frames, 'setpts=PTS-STARTPTS']
  if (shot.transition === '淡入淡出') {
    const fade = Math.min(0.3, duration / 3)
    filters.push('fade=in:st=0:d=' + fade, 'fade=out:st=' + (duration - fade) + ':d=' + fade)
  }
  let video = '[0:v:0]' + filters.join(',')
  let inputs = 1
  if (text && subtitles) {
    const file = join(temp, 'caption.png')
    await caption(text, width, height, file)
    args.push('-i', file)
    video += '[base];[base][1:v:0]overlay=0:0'
    inputs++
  }
  let audio = 'anullsrc=r=48000:cl=stereo'
  if (item.speech) {
    args.push('-i', resolveFile(shot.audio))
    audio = '[' + inputs + ':a:0]' + speechFilter(item) + ',apad'
  }
  const graph = video + ',format=yuv420p[v];' + audio + ',atrim=duration=' + duration + ',asetpts=PTS-STARTPTS[a]'
  await ffmpeg([...args, '-filter_complex', graph, '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-bf', '0', '-threads', '3',
    '-c:a', 'pcm_s16le', '-ac', '2', '-ar', '48000', item.n + '.mkv'], { signal, cwd: temp })
}

async function movie({ items, project, episode, path, payload, signal, resolveFile, fps, onProgress, outputDir }) {
  const height = Number(payload.height) === 720 ? 720 : 1080
  const width = Math.round(height * 16 / 9)
  const dimensions = project.ratio === '16:9' ? { width, height }
    : project.ratio === '1:1' ? { width: height, height } : { width: height, height: width }
  const temp = await mkdtemp(join(outputDir, 'clips-'))
  try {
    for (const item of items) {
      signal?.throwIfAborted()
      try {
        await renderClip(item, { ...dimensions, fps, temp, signal, resolveFile, subtitles: payload.subtitles !== false })
      } catch (err) {
        throw new Error('第 ' + item.n + ' 镜：' + err.message, { cause: err })
      }
      onProgress(Math.floor(93 * item.n / items.length))
    }
    await writeFile(join(temp, 'list.txt'), items.map(item => 'file ' + item.n + '.mkv').join('\n'))
    const args = ['-f', 'concat', '-i', 'list.txt']
    if (episode.music) {
      const bg = resolveFile(episode.music)
      args.push('-stream_loop', '-1', '-i', bg, '-filter_complex',
        '[1:a:0]volume=' + volume(episode.musicVolume, 0.2) + '[music];[0:a:0][music]amix=inputs=2:duration=first,volume=2[mix]',
        '-map', '0:v:0', '-map', '[mix]')
    } else {
      args.push('-map', '0:v:0', '-map', '0:a:0')
    }
    if (project.attribution) args.push('-metadata', 'comment=' + String(project.attribution).replaceAll('\0', '').slice(0, 8192))
    await ffmpeg([...args, '-map_metadata', '-1', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart', path], { signal, cwd: temp })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export async function render({ project, episode, payload, resolveFile, outputDir, signal, onProgress = () => {} }) {
  signal?.throwIfAborted()
  const format = payload.format || 'mp4'
  const fps = [24, 25, 30].includes(Number(payload.fps)) ? Number(payload.fps) : 25
  const { items, issues } = await prepareExport({ project, episode, format, resolveFile, signal, fps })
  const error = issues.find(issue => issue.severity === 'error')
  if (error?.code === 'MISSING_VISUAL') {
    const missing = items.filter(({ shot }) => !shot.video && !shot.image)
    throw new Error('以下镜头缺少画面：' + missing.map(item => item.n).join('、'))
  }
  if (error) throw new Error(error.message)
  const path = join(outputDir, format === 'stems' ? 'episode-stems.zip' : 'episode.' + format)
  if (format === 'srt') {
    await writeFile(path, srt(items), { signal })
  } else if (format === 'stems') {
    await renderStems({ project, episode, items, resolveFile, path, signal, onProgress, outputDir, subtitles: srt(items) })
  } else if (format === 'zip') {
    await bundle({ project, episode, items, resolveFile, path, signal })
  } else {
    await movie({ project, episode, items, payload, resolveFile, outputDir, path, fps, signal, onProgress })
  }
  onProgress(100)
  return { path }
}
