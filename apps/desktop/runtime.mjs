import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

export function originOf(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('请输入完整的工作区地址。')
  }
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
    throw new Error('MANMU_SERVER_URL 应为 HTTPS 站点根地址或本机 HTTP 地址。')
  }
  return url.origin
}

export function workspaceTarget(value) {
  if (value?.kind === 'local') return { kind: 'local' }
  if (value?.kind !== 'remote' || typeof value.origin !== 'string') throw Error('请选择工作区。')
  return { kind: 'remote', origin: originOf(value.origin) }
}

export function startupTarget(saved, env = process.env) {
  if (env.MANMU_SERVER_URL) return workspaceTarget({ kind: 'remote', origin: env.MANMU_SERVER_URL })
  if (env.MANMU_STANDALONE === '1') return { kind: 'local' }
  return workspaceTarget(saved ?? { kind: 'local' })
}

export async function stopServer(server) {
  // Chromium can leave a preconnected socket open after the last window is gone.
  const stopped = new Promise(resolve => server.close(resolve))
  server.closeAllConnections()
  await stopped
}

export async function connectStudio(userData, target, env = process.env) {
  if (target.kind === 'remote') {
    const origin = originOf(target.origin)
    let html
    try {
      const home = await fetch(origin, { redirect: 'error', signal: AbortSignal.timeout(8000) })
      if (home.ok && home.headers.get('content-type')?.startsWith('text/html')) html = await home.text()
    } catch {
      throw Error('服务器无响应，请检查服务地址和网络连接。')
    }
    if (!html?.includes('<title>漫幕 Manmu Studio</title>')) throw Error('该地址没有提供漫幕工作台。')
    const partition = 'persist:server-' + createHash('sha256').update(origin).digest('hex').slice(0, 20)
    return { origin, partition, close: async () => {} }
  }
  const dist = fileURLToPath(new URL(existsSync(new URL('./web/index.html', import.meta.url)) ? './web/' : '../web/dist/', import.meta.url))
  if (!existsSync(join(dist, 'index.html'))) {
    throw new Error('缺少工作室资源，请先运行 npm run build。')
  }
  const { createApp } = await import('@manmu/api')
  const app = await createApp({
    dist,
    env: { ...env, HOST: '127.0.0.1', MANMU_DATA: env.MANMU_DATA || join(userData, 'studio') },
  })
  // Reuse a stable origin for preferences and the last open shot when possible.
  let server
  try {
    server = app.listen(4319, '127.0.0.1')
    try {
      await once(server, 'listening')
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error
      server = app.listen(0, '127.0.0.1')
      await once(server, 'listening')
    }
  } catch (error) {
    await app.locals.close()
    throw error
  }
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    partition: 'persist:standalone',
    async close() {
      await stopServer(server)
      await app.locals.close()
    },
  }
}
