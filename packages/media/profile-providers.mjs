import { setTimeout as delay } from 'node:timers/promises'
import { publicFetch } from './secure-http.mjs'
import { ModelError, contact, editForm, readBytes, readJSON } from './provider-http.mjs'

const ark = 'https://ark.cn-beijing.volces.com/api/v3'
const speech = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional/sse'
const dataUrl = png => 'data:image/png;base64,' + png.toString('base64')

function client(profile, apiKey, signal, publicTransport) {
  const compatible = profile.provider === 'compatible'
  if (!compatible && profile.provider !== 'ark') throw new Error('不支持该模型供应商')
  const base = compatible ? profile.baseUrl.replace(/\/+$/, '') : ark
  return (path, body) => {
    const headers = { Authorization: 'Bearer ' + apiKey }
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(body)
    }
    return contact(base + '/' + path, {
      method: body ? 'POST' : 'GET', headers, body, signal,
    }, compatible ? publicTransport : fetch)
  }
}

export async function checkProfile(profile, apiKey, publicTransport = publicFetch) {
  // The speech service has no documented, non-billable catalog with these credentials.
  if (profile.provider === 'doubao') return { ids: [], verified: false }
  const request = client(profile, apiKey, AbortSignal.timeout(12000), publicTransport)
  const catalog = await readJSON(await request('models'), 4)
  if (!Array.isArray(catalog?.data)) throw new ModelError('invalid_response', '模型服务未返回模型清单')
  const ids = new Set()
  for (const row of catalog.data) {
    if (typeof row?.id === 'string' && /^[\w.:/@-]{1,150}$/.test(row.id) &&
        !row.id.includes(apiKey) && !/^(sk-|AIza)/.test(row.id)) ids.add(row.id)
    if (ids.size === 1000) break
  }
  return { ids: [...ids], verified: true }
}

async function download(url, { apiKey, signal, publicTransport = publicFetch }, megabytes) {
  if (typeof url !== 'string' || !url.startsWith('https://') || url.includes(apiKey)) {
    throw new ModelError('invalid_response', '模型服务未返回有效的素材地址')
  }
  // Do not forward provider credentials to the media host.
  return readBytes(await contact(url, { method: 'GET', signal }, publicTransport), megabytes)
}

async function image(request, options) {
  const { model, prompt, payload: { ratio }, references, profile } = options
  let response
  if (profile.provider === 'ark') {
    const size = ratio === '16:9' ? '2848x1600' : ratio === '1:1' ? '2048x2048' : '1600x2848'
    response = await request('images/generations', {
      model, prompt, size, response_format: 'b64_json',
      image: references.length ? references.map(dataUrl) : undefined,
    })
  } else {
    const size = ratio === '16:9' ? '1536x864' : ratio === '1:1' ? '1024x1024' : '864x1536'
    const fields = { model, prompt, size }
    response = references.length
      ? await request('images/edits', editForm(fields, references, options.mask))
      : await request('images/generations', fields)
  }
  const data = (await readJSON(response, 48))?.data?.[0]
  const content = typeof data?.b64_json === 'string'
    ? Buffer.from(data.b64_json, 'base64')
    : await download(data?.url, options, 32)
  if (content.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { file: 'art.png', content }
  if (content.subarray(0, 3).toString('hex') === 'ffd8ff') return { file: 'art.jpg', content }
  throw new ModelError('invalid_response', '模型未返回有效的 PNG 或 JPEG 图片')
}

async function video(request, options) {
  const { model, prompt, payload, references, signal, onUpstreamId, onProgress } = options
  const path = 'contents/generations/tasks'
  let id = options.upstreamId
  if (!id) {
    const content = [{ type: 'text', text: prompt }]
    if (references.length) {
      content.push({ type: 'image_url', image_url: { url: dataUrl(references[0]) }, role: 'first_frame' })
      if (references[1]) content.push({ type: 'image_url', image_url: { url: dataUrl(references[1]) }, role: 'last_frame' })
    }
    const max = /seedance-2-[56]-/.test(model) ? 30 : 15
    const duration = Math.min(max, Math.max(4, Math.ceil(Number(payload.duration) || 4)))
    const result = await readJSON(await request(path, {
      model, content, ratio: payload.ratio || '16:9', duration, generate_audio: false,
    }), 1)
    id = result?.id
    if (typeof id !== 'string' || !/^[\w-]{1,160}$/.test(id) || id.includes(options.apiKey)) {
      throw new ModelError('invalid_response', '未取得视频任务编号，请先在火山方舟确认提交状态')
    }
    // Record before polling, so a timeout or download failure can resume without another charge.
    onUpstreamId?.(id)
  }
  for (;;) {
    signal.throwIfAborted()
    const result = await readJSON(await request(path + '/' + encodeURIComponent(id)), 1)
    if (result?.status === 'succeeded') {
      onProgress(90)
      const content = await download(result.content?.video_url, options, 128)
      if (content.toString('ascii', 4, 8) !== 'ftyp') throw new ModelError('invalid_response', '视频文件无效')
      return { file: 'clip.mp4', content }
    }
    if (['failed', 'cancelled', 'expired'].includes(result?.status)) {
      onUpstreamId?.(null)
      throw new ModelError('provider', '火山方舟视频生成失败、已取消或已过期')
    }
    if (!['queued', 'running'].includes(result?.status)) {
      throw new ModelError('invalid_response', '无法确认火山方舟视频任务状态')
    }
    onProgress(result.status === 'queued' ? 20 : 50)
    await delay(3000, undefined, { signal })
  }
}

async function doubaoSpeech({ model, apiKey, signal, prompt, speed }, voice) {
  if (model !== 'seed-tts-2.0') throw new Error('不支持的豆包语音资源')
  const response = await contact(speech, {
    method: 'POST',
    headers: { 'X-Api-Key': apiKey, 'X-Api-Resource-Id': model, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      user: { uid: 'manmu' },
      req_params: {
        text: prompt, speaker: voice,
        audio_params: { format: 'mp3', sample_rate: 24000, speech_rate: Math.round((speed - 1) * 100) },
      },
    }),
    signal,
  })
  const chunks = []
  for (const line of (await readBytes(response, 48)).toString().split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    let event
    try {
      event = JSON.parse(line.slice(5))
    } catch {
      throw new ModelError('invalid_response', '豆包语音返回无效数据')
    }
    if (event?.code === 20000000) return Buffer.concat(chunks)
    if (event?.code !== 0) throw new ModelError('provider', '豆包语音合成失败，请检查资源、音色及授权')
    if (typeof event.data === 'string') chunks.push(Buffer.from(event.data, 'base64'))
  }
  throw new ModelError('invalid_response', '豆包语音合成中断')
}

export async function generateProfile(options) {
  const { kind, profile, model, apiKey, prompt, payload, speed, signal, publicTransport = publicFetch } = options
  const provider = profile.provider
  const request = provider === 'doubao' ? null : client(profile, apiKey, signal, publicTransport)
  if (kind === 'text' && request) {
    const content = options.references.length ? [
      { type: 'text', text: prompt },
      ...options.references.map(png => ({ type: 'image_url', image_url: { url: dataUrl(png) } })),
    ] : prompt
    const response = await request('chat/completions', { model, messages: [{ role: 'user', content }] })
    const choice = (await readJSON(response, 4))?.choices?.[0]
    const text = choice?.message?.content
    if (typeof text !== 'string' || !text.trim() || ['length', 'content_filter'].includes(choice.finish_reason)) {
      throw new ModelError('invalid_response', '剧本结果为空或生成不完整，请缩短输入后重试')
    }
    return { text: text.trim() }
  }
  if (kind === 'image' && request) return image(request, options)
  if (kind === 'video' && provider === 'ark') return video(request, options)
  if (kind === 'speech' && (provider === 'doubao' || provider === 'compatible')) {
    const voice = payload.voice || profile.voices?.[0]
    if (!voice || !profile.voices?.includes(voice)) throw new Error('不支持的云端配音音色')
    const content = provider === 'doubao'
      ? await doubaoSpeech(options, voice)
      : await readBytes(await request('audio/speech', {
          model, voice, input: prompt, speed, response_format: 'mp3',
        }), 32)
    if (content.toString('ascii', 0, 3) !== 'ID3' && !(content[0] === 255 && (content[1] & 224) === 224)) {
      throw new ModelError('invalid_response', '模型未返回有效的 MP3 配音')
    }
    return { file: 'speech.mp3', content }
  }
  throw new Error('供应商与任务类型不匹配')
}
