import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ffmpeg } from './media-process.mjs'

import { modelOptions as models, cloudVoices as voices } from '@manmu/core'
import { speakLocally } from './system-speech.mjs'
export { systemVoices } from './system-speech.mjs'
const openai = 'https://api.openai.com/v1/'
const google = 'https://generativelanguage.googleapis.com/v1beta/interactions'

// Never relay upstream error bodies, which may echo secrets or submitted content.
export class ModelError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function providerError(status, timedOut = false) {
  const errors = {
    400: ['invalid_request', '密钥或请求参数不受支持'],
    401: ['authentication', '密钥无效'],
    403: ['permission', '模型访问受限或密钥无效'],
    404: ['unavailable', '模型不可用'],
    408: ['timeout', '连接超时'],
    429: ['rate_limit', '额度不足或请求过于频繁'],
  }
  const [code, reason] = timedOut
    ? errors[408]
    : errors[status] ||
      (status ? ['provider', '供应商服务异常'] : ['network', '无法连接模型服务，请检查网络'])
  return new ModelError(code, status ? '模型服务返回 ' + status + '：' + reason : reason)
}

async function contact(url, options) {
  let response
  try {
    response = await fetch(url, { ...options, redirect: 'error' })
  } catch (error) {
    if (options.signal?.reason?.name === 'AbortError') throw options.signal.reason
    throw providerError(0, error.name === 'TimeoutError' || options.signal?.aborted)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw providerError(response.status)
  }
  return response
}

async function readJSON(response) {
  try {
    return await response.json()
  } catch {
    throw new ModelError('invalid_response', '模型服务返回无效数据')
  }
}

// Read only metadata: a visible ID does not imply entitlement to generate.
export async function checkModels(provider, apiKey, selection = {}) {
  const isGoogle = provider === 'gemini'
  if (!isGoogle && provider !== 'openai') throw Error('未知模型供应商')
  const signal = AbortSignal.timeout(12000)
  const url = new URL(
    isGoogle ? 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000' : openai + 'models',
  )
  const headers = isGoogle ? { 'x-goog-api-key': apiKey } : { Authorization: 'Bearer ' + apiKey }
  const ids = new Set()
  for (let i = 0; i < 3; i++) {
    const json = await readJSON(await contact(url.href, { method: 'GET', headers, signal }))
    const list = isGoogle ? json?.models : json?.data
    if (!Array.isArray(list)) throw new ModelError('invalid_response', '模型服务未返回模型清单')
    for (const row of list) {
      if (isGoogle && typeof row?.name === 'string') ids.add(row.name.replace(/^models\//, ''))
      else if (!isGoogle && typeof row?.id === 'string') ids.add(row.id)
    }
    if (!isGoogle || !json.nextPageToken) break
    url.searchParams.set('pageToken', json.nextPageToken)
  }
  const available = {}
  const missing = []
  for (const [kind, names] of Object.entries(models)) {
    if ((kind === 'video') !== isGoogle) continue
    available[kind] = names.filter((name) => ids.has(name))
    const selected = selection[kind] || names[0]
    if (!available[kind].includes(selected)) missing.push(kind)
  }
  return { available, missing }
}

// Use only server-selected destinations; never send credentials to a client-supplied URL.
async function request(route, body, key, signal) {
  const multipart = body instanceof FormData
  const auth = route === 'video' ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key }
  const response = await contact(route === 'video' ? google : openai + route, {
    method: 'POST',
    headers: multipart ? auth : { ...auth, 'Content-Type': 'application/json' },
    body: multipart ? body : JSON.stringify(body),
    signal,
  })
  return route === 'audio/speech' ? Buffer.from(await response.arrayBuffer()) : readJSON(response)
}

async function referenceImage(url, resolveFile, signal) {
  const file = resolveFile(url)
  // Transcode before transmission to strip metadata.
  const bytes = await ffmpeg(
    [
      '-i',
      file,
      '-vf',
      'scale=1920:1920:force_original_aspect_ratio=decrease',
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      'pipe:1',
    ],
    { binary: true, signal },
  )
  if (!bytes.length) throw new Error('无法读取参考图片')
  return bytes
}

export async function generate({
  kind,
  payload,
  apiKey,
  resolveFile,
  outputDir,
  signal,
  onProgress = () => {},
}) {
  signal?.throwIfAborted()
  const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : ''
  if (!prompt) throw new Error('请填写生成内容')
  if (prompt.length > (kind === 'text' ? 100000 : kind.endsWith('speech') ? 4096 : 16000)) {
    throw new Error('内容过长，请分段生成')
  }
  const speed = Math.min(2, Math.max(0.5, Number(payload.speed) || 1))
  const audio = join(outputDir, 'speech.mp3')
  onProgress(5)
  if (kind === 'local-speech') {
    await speakLocally({ prompt, voice: payload.voice, speed, path: audio, signal })
    onProgress(100)
    return { path: audio }
  }
  if (!Object.hasOwn(models, kind)) throw new Error('不支持此任务类型')
  if (!apiKey) throw new Error('请先配置模型密钥')
  const model = payload.model || models[kind][0]
  if (!models[kind].includes(model)) throw new Error('不支持的模型：' + String(model).slice(0, 50))
  const timeout = AbortSignal.timeout(600000)
  const send = (route, body) =>
    request(route, body, apiKey, signal ? AbortSignal.any([signal, timeout]) : timeout)
  const save = async (file, content) => {
    if (!content?.length) throw new Error('模型未返回有效素材，请检查输入或审核状态')
    await writeFile(file, content, { signal })
    onProgress(100)
    return { path: file }
  }
  if (kind === 'text') {
    const result = await send('responses', { model, input: prompt, store: false })
    const text = result.output
      ?.flatMap((item) => item.content || [])
      .filter((part) => part.type === 'output_text')
      .map((part) => part.text)
      .join('\n')
      .trim()
    if (!text || result.status === 'incomplete') throw new Error('剧本结果为空或生成不完整，请缩短输入后重试')
    onProgress(100)
    return { text }
  }
  if (kind === 'speech') {
    const voice = payload.voice || voices[0]
    if (!voices.includes(voice)) throw Error('不支持的云端配音音色')
    return save(
      audio,
      await send('audio/speech', { model, voice, input: prompt, speed, response_format: 'mp3' }),
    )
  }
  const urls = [
    ...new Set(
      [
        payload.reference,
        ...(kind === 'image' && Array.isArray(payload.references) ? payload.references : []),
      ].filter(Boolean),
    ),
  ].slice(0, 5)
  const reference = urls.length ? await referenceImage(urls[0], resolveFile, signal) : null
  onProgress(15)
  if (kind === 'image') {
    const size = payload.ratio === '16:9' ? '1536x864' : payload.ratio === '1:1' ? '1024x1024' : '864x1536'
    const fields = { model, prompt, size, quality: 'medium', output_format: 'png' }
    let response
    if (reference) {
      const body = new FormData()
      for (const [key, value] of Object.entries(fields)) body.set(key, value)
      body.append('image[]', new Blob([reference], { type: 'image/png' }), 'reference.png')
      for (const [i, url] of urls.slice(1).entries()) {
        const png = await referenceImage(url, resolveFile, signal)
        body.append('image[]', new Blob([png], { type: 'image/png' }), 'reference-' + (i + 2) + '.png')
      }
      response = await send('images/edits', body)
    } else {
      response = await send('images/generations', fields)
    }
    return save(join(outputDir, 'art.png'), Buffer.from(response.data?.[0]?.b64_json || '', 'base64'))
  }
  const input = reference
    ? [
        { type: 'image', mime_type: 'image/png', data: reference.toString('base64') },
        { type: 'text', text: prompt },
      ]
    : prompt
  const response = await send('video', {
    model,
    input,
    store: false,
    response_format: {
      type: 'video',
      aspect_ratio: payload.ratio === '9:16' ? '9:16' : '16:9',
      duration: Math.min(15, Math.max(3, Math.ceil(Number(payload.duration) || 4))) + 's',
    },
  })
  const video = response.steps
    ?.filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content || [])
    .find((part) => part.type === 'video')
  return save(join(outputDir, 'clip.mp4'), Buffer.from(video?.data || '', 'base64'))
}
