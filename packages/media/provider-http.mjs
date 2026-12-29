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

export async function contact(url, options, transport = fetch) {
  let response
  try {
    response = await transport(url, { ...options, redirect: 'error' })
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

export async function readBytes(response, megabytes) {
  const limit = megabytes * 1024 * 1024
  const chunks = []
  let total = 0
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength
    if (total > limit) throw new ModelError('oversized', '模型服务返回数据过大')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

export async function readJSON(response, megabytes) {
  try {
    return megabytes ? JSON.parse((await readBytes(response, megabytes)).toString()) : await response.json()
  } catch (error) {
    if (error instanceof ModelError) throw error
    throw new ModelError('invalid_response', '模型服务返回无效数据')
  }
}

export function editForm(fields, references, mask) {
  const body = new FormData()
  for (const [key, value] of Object.entries(fields)) body.set(key, value)
  for (const [i, png] of references.entries()) {
    body.append('image[]', new Blob([png], { type: 'image/png' }), i ? 'reference-' + (i + 1) + '.png' : 'reference.png')
  }
  if (mask) body.set('mask', new Blob([mask], { type: 'image/png' }), 'mask.png')
  return body
}
