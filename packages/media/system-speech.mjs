import { execFile } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { win32 } from 'node:path'
import { ffmpeg } from './media-process.mjs'

const say = '/usr/bin/say'
const powershell = win32.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)
const windowsCommand = (script) => [
  '-NoLogo',
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    'try { ' + script + ' } finally { $s.Dispose() }',
  ].join('\n'),
]
const listWindows = windowsCommand(
  '$voices = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { ' +
    '@{ name=$_.VoiceInfo.Name; locale=$_.VoiceInfo.Culture.Name } }); ' +
    'ConvertTo-Json -InputObject $voices -Compress',
)
// Only static script text reaches -Command. Names, paths and Unicode dialogue arrive on stdin.
const speakWindows = windowsCommand(
  [
    '$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)',
    '$request = ConvertFrom-Json -InputObject ($reader.ReadToEnd())',
    '$s.SelectVoice($request.name)',
    '$s.Rate = $request.rate',
    '$s.SetOutputToWaveFile($request.file)',
    '$s.Speak($request.text)',
  ].join('; '),
)

function execute(file, args, input = '', signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { signal, timeout: input ? 60_000 : 10_000, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
    child.stdin.on('error', reject)
    child.stdin.end(input)
  })
}

export async function probeSpeech(platform = process.platform, run = execute) {
  const unavailable = (reason) => ({ available: false, voices: [], reason })
  if (platform !== 'darwin' && platform !== 'win32') return unavailable('当前服务端系统不支持本地配音')
  try {
    const raw =
      platform === 'win32'
        ? JSON.parse(await run(powershell, listWindows))
        : [...(await run(say, ['-v', '?'])).matchAll(/^(.+?)\s+([a-z]{2,3}[_-][A-Z]{2})\s+#/gm)].map(
            ([, name, locale]) => ({ name: name.trim(), locale: locale.replace('_', '-') }),
          )
    const unique = new Map()
    for (const { name, locale } of raw) {
      if (typeof name === 'string' && name && typeof locale === 'string' && !unique.has(name))
        unique.set(name, { id: name, name, locale })
    }
    const rank = (v) =>
      v.id === 'Tingting' ? 0 : v.locale === 'zh-CN' ? 1 : v.locale.startsWith('zh') ? 2 : 3
    const voices = [...unique.values()].sort((a, b) => rank(a) - rank(b))
    return voices.length ? { available: true, voices, reason: '' } : unavailable('服务端未安装可用系统音色')
  } catch {
    return unavailable('无法读取系统音色，请检查服务端语音组件')
  }
}

let cached
export function systemVoices() {
  if (!cached || cached.expires <= Date.now()) cached = { expires: Date.now() + 30_000, value: probeSpeech() }
  return cached.value
}

export async function synthesize({ prompt, voice, speed, file, signal }, platform, voices, run = execute) {
  const selected = voice ? voices.find((v) => v.id === voice) : voices[0]
  if (!selected) throw Error('服务端没有所选系统音色，请在配音页重新选择')
  if (platform === 'win32') {
    await run(
      powershell,
      speakWindows,
      JSON.stringify({
        name: selected.name,
        file,
        text: prompt,
        rate: Math.round(Math.log2(speed) * 5),
      }),
      signal,
    )
  } else if (platform === 'darwin') {
    await run(say, ['-v', selected.name, '-r', String(Math.round(speed * 175)), '-o', file], prompt, signal)
  } else throw Error('当前服务端系统不支持本地配音')
}

export async function speakLocally({ path, signal, ...input }) {
  const { available, voices, reason } = await systemVoices()
  if (!available) throw Error(reason)
  const file = path + (process.platform === 'win32' ? '.wav' : '.aiff')
  try {
    await synthesize({ ...input, file, signal }, process.platform, voices)
    await ffmpeg(['-i', file, '-c:a', 'libmp3lame', '-q:a', '3', path], { signal })
  } catch (error) {
    signal?.throwIfAborted()
    if (input.voice && !voices.some((v) => v.id === input.voice)) throw error
    throw Error('本地配音失败，请检查服务端语音组件及所选音色')
  } finally {
    await rm(file, { force: true })
  }
}
