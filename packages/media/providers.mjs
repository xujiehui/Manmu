import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ffmpeg, inspectMedia } from './media-process.mjs'

import { modelOptions as models, cloudVoices as voices, supportsMask, supportsVision } from '@manmu/core'
import { supportsLastFrame } from '@manmu/core/canvas'
import { speakLocally } from './system-speech.mjs'
import { ModelError, contact, editForm, readJSON } from './provider-http.mjs'
import { generateProfile } from './profile-providers.mjs'
export { ModelError } from './provider-http.mjs'
export { checkProfile } from './profile-providers.mjs'
export { systemVoices } from './system-speech.mjs'
const openai = 'https://api.openai.com/v1/'
const google = 'https://generativelanguage.googleapis.com/v1beta/interactions'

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

async function editMask(payload, resolveFile, signal) {
  const file = resolveFile(payload.mask)
  const [mask] = (await inspectMedia(file, signal)).streams
  const [image] = (await inspectMedia(resolveFile(payload.reference), signal)).streams
  if (mask?.codec_name !== 'png' || mask.width !== image?.width || mask.height !== image?.height ||
      mask.width > 8192 || mask.height > 8192 || mask.width * mask.height > 16777216)
    throw Error('蒙版须为与原图尺寸一致的 PNG')
  // OpenAI edits transparent pixels. Reject masks that select nothing or the entire image.
  const alpha = await ffmpeg(['-i', file, '-vf', 'alphaextract', '-frames:v', '1',
    '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { binary: true, signal })
  if (!alpha.includes(0) || !alpha.includes(255)) throw Error('蒙版须同时包含透明选区和保留区域')
  const png = await referenceImage(payload.mask, resolveFile, signal)
  if (png.length >= 4 * 1024 * 1024) throw Error('蒙版过大，请缩小选区')
  return png
}

// A provider may reinterpret the mask or change resolution. Restore protected RGBA pixels
// from the project original, never from the resized reference sent to the model.
export async function compositeEdit(generated, { payload, resolveFile, outputDir, signal }) {
  const original = resolveFile(payload.reference)
  const mask = resolveFile(payload.mask)
  const [{ width, height }] = (await inspectMedia(original, signal)).streams
  const output = join(outputDir, 'composite.png')
  const filter = [
    '[0:v]format=gbrap,split[base][original]',
    '[1:v]scale=' + width + ':' + height + ':flags=lanczos,format=gbrap[generated]',
    '[2:v]alphaextract,mergeplanes=0x00000000:gbrap,split=3[alpha][keep][copy]',
    '[generated][base][alpha]maskedmerge[blended]',
    // Older maskedmerge builds round opaque pixels by one. Copy those channels exactly.
    '[copy]lutrgb=r=255:g=255:b=255:a=255[opaque]',
    '[keep][opaque][blended][original]threshold,format=rgba',
  ].join(';')
  await ffmpeg(['-i', original, '-i', generated, '-i', mask, '-filter_complex', filter,
    '-frames:v', '1', '-vcodec', 'png', output], { signal })
  return output
}

export async function generate({
  kind,
  payload,
  apiKey,
  resolveFile,
  outputDir,
  signal,
  onProgress = () => {},
  profile,
  upstreamId,
  onUpstreamId,
  publicTransport,
  agentImages = [],
}) {
  signal?.throwIfAborted()
  const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : ''
  if (!prompt) throw new Error('请填写生成内容')
  // The job worker supplies approved image references separately from client-controlled payload fields.
  if (!Array.isArray(agentImages) || agentImages.length > 5 || (agentImages.length && kind !== 'text') ||
      !agentImages.every(url => typeof url === 'string' &&
        /^\/(?:art\/[a-z\d_-]+|api\/files\/[a-f\d-]+)\.(?:png|jpg|webp|gif)$/i.test(url))) {
    throw new Error('图片理解只允许文本任务附带最多 5 张项目图片')
  }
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
  const external = profile && !['openai', 'gemini'].includes(profile.provider)
  if (profile && !external && (kind === 'video') !== (profile.provider === 'gemini')) {
    throw new Error('供应商与任务类型不匹配')
  }
  const available = external ? profile.models?.[kind] : models[kind]
  const model = payload.model || available?.[0]
  if (!model || !available?.includes(model)) throw new Error('不支持的模型')
  if (payload.lastFrame != null && (kind !== 'video' || !payload.reference || !payload.lastFrame ||
      !supportsLastFrame(profile?.provider, model))) {
    throw new Error('首尾帧模式需要两张图片和 Seedance 2.0 模型')
  }
  const timeout = AbortSignal.timeout(600000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  const send = (route, body) => request(route, body, apiKey, deadline)
  const save = async (file, content) => {
    if (!content?.length) throw new Error('模型未返回有效素材，请检查输入或审核状态')
    await writeFile(file, content, { signal })
    onProgress(100)
    return { path: file }
  }
  const references = []
  let mask
  if (payload.mask !== undefined) {
    if (kind !== 'image' || !supportsMask(external ? profile.id : 'openai', model, profile) ||
        !payload.mask || !payload.reference || payload.references != null) throw Error('不支持该蒙版重绘请求')
    mask = await editMask(payload, resolveFile, deadline)
  }
  if (agentImages.length) {
    if (!supportsVision(external ? profile.id : 'openai', model, profile)) {
      throw new Error('所选模型未开启图片理解')
    }
    for (const url of agentImages) references.push(await referenceImage(url, resolveFile, deadline))
  }
  if (kind === 'image' || (kind === 'video' && !upstreamId)) {
    const urls = [
      ...new Set(
        [
          payload.reference,
          ...(kind === 'image' && Array.isArray(payload.references) ? payload.references : []),
        ].filter(Boolean),
      ),
    ].slice(0, 5)
    if (kind === 'image' && urls.length && profile?.edits === false) {
      throw new Error('此模型配置不支持参考图')
    }
    for (const url of urls) references.push(await referenceImage(url, resolveFile, deadline))
    if (mask && !mask.subarray(16, 24).equals(references[0].subarray(16, 24)))
      throw Error('蒙版与原图输出尺寸不一致')
    if (payload.lastFrame) references.push(await referenceImage(payload.lastFrame, resolveFile, deadline))
    onProgress(15)
  }
  if (external) {
    const result = await generateProfile({
      kind, profile, apiKey, payload, model, prompt, speed, references, mask,
      signal: deadline, onProgress, upstreamId, onUpstreamId, publicTransport,
    })
    if ((result.content ?? result.text).includes(apiKey)) {
      throw new ModelError('invalid_response', '模型服务返回内容包含敏感信息')
    }
    if (result.file) return save(join(outputDir, result.file), result.content)
    onProgress(100)
    return result
  }
  if (kind === 'text') {
    const input = references.length ? [{
      role: 'user',
      content: [
        { type: 'input_text', text: prompt },
        ...references.map(png => ({ type: 'input_image', image_url: 'data:image/png;base64,' + png.toString('base64') })),
      ],
    }] : prompt
    const result = await send('responses', { model, input, store: false })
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
  const [reference] = references
  if (kind === 'image') {
    const size = payload.ratio === '16:9' ? '1536x864' : payload.ratio === '1:1' ? '1024x1024' : '864x1536'
    const fields = { model, prompt, size, quality: 'medium', output_format: 'png' }
    const response = reference
      ? await send('images/edits', editForm(fields, references, mask))
      : await send('images/generations', fields)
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
