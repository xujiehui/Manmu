import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import express from 'express'
import { openStore, check } from './store.mjs'
import { accounts } from './accounts.mjs'
import { projects } from './projects.mjs'
import { jobs } from './jobs.mjs'
import { generate as providerGenerate } from '@manmu/media/providers'

const web = fileURLToPath(new URL('../web/', import.meta.url))

export async function createApp({
  env = process.env,
  dist = join(web, 'dist'),
  art = existsSync(join(dist, 'art')) ? join(dist, 'art') : join(web, 'public/art'),
  render = async options => (await import('@manmu/media/render')).render(options),
  generate = providerGenerate,
} = {}) {
  const app = express()
  const api = express.Router()
  const store = openStore(env)
  app.disable('x-powered-by')
  app.use('/api', api)
  api.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Cross-Origin-Resource-Policy', 'same-origin')
    if (!['GET', 'HEAD'].includes(req.method)) {
      const origin = req.get('origin')
      check(!origin || URL.canParse(origin) && new URL(origin).host === req.get('host'), 403, '无效来源')
      check(req.get('sec-fetch-site') !== 'cross-site', 403, '无效来源')
    }
    next()
  })
  api.use(express.json({ limit: '8mb' }))
  await accounts(api, store)
  projects(api, store, art)
  const stop = jobs(api, store, { art, render, generate })
  api.use((_req, res) => res.status(404).json({ error: '接口不存在' }))
  api.use((error, _req, res, next) => {
    if (res.headersSent) return next(error)
    const code = error.status || 500
    if (code === 500) console.error('Manmu API:', error.code || error.name, error.stack?.split('\n')[1])
    const message = code === 413 ? '数据过大，请分批上传' :
      error.type === 'entity.parse.failed' ? '无效 JSON 数据' :
      error.expose && !error.type ? error.message : '无法处理请求'
    res.status(code).json({ error: message })
  })
  if (existsSync(join(dist, 'index.html'))) {
    app.use(express.static(dist))
    app.get('/{*path}', (_req, res) => res.sendFile(join(dist, 'index.html')))
  }
  app.locals.close = async () => {
    await stop()
    store.close()
  }
  return app
}

if (import.meta.main) {
  const host = process.env.HOST || '127.0.0.1'
  const port = Number(process.env.PORT || 46381)
  const app = await createApp()
  const server = app.listen(port, host, error => {
    if (error) throw error
    console.log('Manmu: http://' + host + ':' + server.address().port)
  })
  const shutdown = () => server.close(() => app.locals.close())
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}
