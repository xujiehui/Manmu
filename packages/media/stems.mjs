import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import archiver from 'archiver'
import { ffmpeg, musicFilter, speechFilter, volume } from './media-process.mjs'

const tracks = ['dialogue', 'narration', 'music', 'mix']
const samplesPerMs = 48
const bytesPerMs = samplesPerMs * 2 * 2 // stereo, signed 16-bit PCM
const pcm = ['-f', 's16le', '-ar', '48000', '-ac', '2']

function trackName(shot) {
  const speaker = String(shot.speaker || '').trim()
  return speaker && speaker !== '旁白' ? 'dialogue' : 'narration'
}

async function placeSpeech(item, folder, resolveFile, signal) {
  const clip = join(folder, 'speech.pcm')
  await ffmpeg(['-i', resolveFile(item.shot.audio), '-map', '0:a:0', '-af', speechFilter(item), ...pcm, clip], { signal })
  // MP3 metadata can include encoder padding. Check the decoded sample count before
  // writing to the timeline so even sub-frame overruns cannot bleed into the next shot.
  const { size } = await stat(clip)
  if (size > (item.end - item.start) * bytesPerMs) {
    throw new Error('第 ' + item.n + ' 镜：实际配音时长超过镜头，请延长画面或调整配音')
  }
  const target = join(folder, trackName(item.shot) + '.pcm')
  await pipeline(createReadStream(clip), createWriteStream(target, {
    flags: 'r+', start: item.start * bytesPerMs,
  }), { signal })
}

async function mixTracks(folder, episode, items, durationMs, signal, resolveFile) {
  const inputs = [...pcm, '-i', 'dialogue.pcm', ...pcm, '-i', 'narration.pcm']
  let music = 'anullsrc=r=48000:cl=stereo'
  if (episode.music) {
    inputs.push('-stream_loop', '-1', '-i', resolveFile(episode.music))
    music = '[2:a:0]' + musicFilter(episode, items)
  }
  const filter = [
    '[0:a]asplit[dialogue][d]',
    '[1:a]asplit[narration][n]',
    music + ',atrim=end_sample=' + durationMs * samplesPerMs + ',asetpts=PTS-STARTPTS,asplit[music][m]',
    '[d][n][m]amix=inputs=3:duration=first,volume=3[mix]',
  ].join(';')
  const outputs = tracks.flatMap(track => [
    '-map', '[' + track + ']', '-map_metadata', '-1', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', track + '.wav',
  ])
  await ffmpeg([...inputs, '-filter_complex', filter, ...outputs], { cwd: folder, signal })
}

export async function renderStems({ project, episode, items, resolveFile, path, signal, onProgress, outputDir, subtitles }) {
  const durationMs = items.at(-1).end
  const folder = await mkdtemp(join(outputDir, 'stems-'))
  try {
    // Sparse files leave gaps silent and keep memory bounded on hour-long timelines.
    for (const name of ['dialogue.pcm', 'narration.pcm']) {
      await writeFile(join(folder, name), '', { signal })
      await truncate(join(folder, name), durationMs * bytesPerMs)
    }
    const voices = items.filter(item => item.speech)
    for (const [index, item] of voices.entries()) {
      signal?.throwIfAborted()
      await placeSpeech(item, folder, resolveFile, signal)
      onProgress(Math.floor(65 * (index + 1) / voices.length))
    }
    await mixTracks(folder, episode, items, durationMs, signal, resolveFile)
    onProgress(80)
    const manifest = {
      project: project.name, episode: episode.name, durationMs,
      sampleRate: 48000, channels: 2, bitDepth: 16, attribution: project.attribution || '',
      files: Object.fromEntries(tracks.map(track => [track, track + '.wav'])),
      music: episode.music ? { name: episode.musicName || '', volume: volume(episode.musicVolume, 0.2),
        loop: true, duck: episode.musicDuck === true } : null,
      shots: items.map(({ n, start, end, shot, speech, text }) => ({
        n, id: shot.id, startMs: start, endMs: end, speaker: shot.speaker || '旁白', text,
        track: speech ? trackName(shot) : null, volume: volume(shot.volume, 1),
        sourceInMs: speech && Math.round(speech.from * 1000), sourceOutMs: speech && Math.round(speech.to * 1000),
      })),
    }
    const archive = archiver('zip', { zlib: { level: 1 } })
    archive.on('warning', error => archive.destroy(error))
    for (const name of Object.values(manifest.files)) archive.file(join(folder, name), { name })
    archive.append(JSON.stringify(manifest, null, 2), { name: 'tracks.json' })
    archive.append(subtitles, { name: 'episode.srt' })
    archive.append(String(project.attribution || '项目未提供署名或授权说明。'), { name: 'CREDITS.txt' })
    const finished = pipeline(archive, createWriteStream(path), { signal })
    await Promise.all([finished, archive.finalize()])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
