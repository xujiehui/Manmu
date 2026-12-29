import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { check } from './store.mjs'
import { cloudVoices, modelOptions } from '@manmu/core'
import { systemVoices, checkModels, ModelError } from '@manmu/media/providers'

const derive = promisify(scrypt)
const ttl = 30 * 24 * 3600
const digest = token => createHash('sha256').update(token).digest('hex')

function credentials(body) {
  const username = typeof body?.username === 'string' ? body.username.trim() : ''
  const password = body?.password
  check(/^[^\p{C}\s]{2,32}$/u.test(username), 400, '用户名需为 2 至 32 个字符，不能包含空格')
  check(typeof password === 'string' && password.length >= 6 && password.length <= 256, 400, '密码需为 6 至 256 位')
  return { username, password }
}

async function encodePassword(password) {
  const salt = randomBytes(16).toString('hex')
  const key = await derive(password, salt, 64)
  return salt + ':' + key.toString('hex')
}

export async function accounts(api, store) {
  const { get, all, run, atomic, env, post } = store
  const initial = Number(env.MANMU_INITIAL_CREDITS ?? 300)
  if (!Number.isSafeInteger(initial) || initial < 0) throw new Error('Invalid MANMU_INITIAL_CREDITS')
  const bootstrap = env.MANMU_ADMIN_USERNAME || 'admin'
  if (env.MANMU_ADMIN_PASSWORD && !get('SELECT id FROM users WHERE username=?', bootstrap)) {
    const { username, password } = credentials({ username: bootstrap, password: env.MANMU_ADMIN_PASSWORD })
    run('INSERT INTO users (id,username,password,admin,credits) VALUES (?,?,?,1,?)',
      randomUUID(), username, await encodePassword(password), initial)
  }

  function summary(row) {
    return {
      id: row.id, username: row.username, guest: !row.password, admin: Boolean(row.admin),
      credits: row.credits, hasKey: Boolean(row.openai), hasGeminiKey: Boolean(row.gemini),
      platform: Boolean(env.OPENAI_API_KEY), geminiPlatform: Boolean(env.GEMINI_API_KEY),
    }
  }
  const user = id => get('SELECT * FROM users WHERE id=?', id)
  const close = req => run('DELETE FROM sessions WHERE hash=? OR expiresAt<=?', req.sessionHash, Date.now())

  function establish(req, res, id) {
    close(req)
    const token = randomBytes(32).toString('hex')
    run('INSERT INTO sessions VALUES(?,?,?)', digest(token), id, Date.now() + ttl * 1000)
    res.cookie('manmu', token, {
      httpOnly: true, secure: req.secure || env.MANMU_SECURE_COOKIE === '1',
      sameSite: 'lax', maxAge: ttl * 1000, path: '/',
    })
    res.json(summary(user(id)))
  }

  function guest(req, res) {
    const id = randomUUID()
    run('INSERT INTO users (id,username) VALUES (?,?)', id, '访客-' + randomBytes(8).toString('hex'))
    establish(req, res, id)
  }

  const attempts = new Map()
  function limit(req, res, next) {
    const now = Date.now()
    for (const [ip, slot] of attempts) if (slot.expires < now) attempts.delete(ip)
    const slot = attempts.get(req.ip) || { count: 0, expires: now + 60000 }
    attempts.set(req.ip, slot)
    check(++slot.count <= 30, 429, '请求过于频繁，请稍后重试')
    next()
  }

  api.use((req, res, next) => {
    const token = req.headers.cookie?.match(/(?:^|;\s*)manmu=([a-f0-9]{64})\b/)?.[1]
    req.sessionHash = digest(token || '')
    const session = get('SELECT userId FROM sessions WHERE hash=? AND expiresAt>?', req.sessionHash, Date.now())
    if (session) req.user = user(session.userId)
    next()
  })

  api.get('/me', (req, res, next) => req.user ? res.json(summary(req.user)) : next(), limit, guest)
  api.post('/register', limit, async (req, res) => {
    const { username, password } = credentials(req.body)
    check(!req.user?.password, 409, '请先退出当前账户')
    const encoded = await encodePassword(password)
    const id = req.user?.id || randomUUID()
    atomic(() => {
      check(!get('SELECT id FROM users WHERE username=?', username), 409, '用户名已被使用')
      const local = ['localhost', '127.0.0.1', '::1'].includes(env.HOST || '127.0.0.1')
      const admin = local && !env.MANMU_ADMIN_USERNAME && !get('SELECT id FROM users WHERE admin=1')
      if (req.user) {
        const result = run('UPDATE users SET username=?,password=?,admin=? WHERE id=? AND password IS NULL',
          username, encoded, Number(admin), id)
        check(result.changes, 409, '该访客已完成注册')
      } else {
        run('INSERT INTO users (id,username,password,admin) VALUES (?,?,?,?)', id, username, encoded, Number(admin))
      }
      post(id, initial, '注册额度')
    })
    establish(req, res, id)
  })
  api.post('/login', limit, async (req, res) => {
    const { username, password } = credentials(req.body)
    const row = get('SELECT id,password FROM users WHERE username=?', username)
    const [salt, expected] = row?.password?.split(':') || ['unused', '00'.repeat(64)]
    const key = await derive(password, salt, 64)
    check(timingSafeEqual(key, Buffer.from(expected, 'hex')) && row?.password, 401, '用户名或密码错误')
    establish(req, res, row.id)
  })
  api.use((req, res, next) => {
    check(req.user, 401, '登录已过期，请刷新页面')
    next()
  })
  api.post('/logout', limit, guest)

  api.get('/capabilities', async (req,res) => {
    res.json({
      platform: process.platform,
      localSpeech: await systemVoices(),
      cloudVoices, modelOptions,
    })
  })
  api.post('/models/test', limit, async (req,res) => {
    const { source, provider, models = {} } = req.body || {}
    check(['personal','platform'].includes(source),400,'无效计费来源')
    check(['openai','gemini'].includes(provider),400,'无效模型供应商')
    check(models && typeof models === 'object' && !Array.isArray(models) &&
      Object.entries(models).every(([kind, id]) => Object.hasOwn(modelOptions,kind) && modelOptions[kind].includes(id)),
      400,'请选择支持的模型')
    const personal = source === 'personal'
    const stored = personal ? req.user[provider] : env[provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY']
    if (!stored) return res.json({ok:false,code:'unconfigured',message:personal ? '请先保存个人密钥' : '平台尚未配置该服务'})
    const key = personal ? store.decrypt(stored,req.user.id+provider) : stored
    try {
      const info = await checkModels(provider,key,models)
      res.json({ok:true,...info})
    } catch (err) {
      if (!(err instanceof ModelError)) throw err
      res.json({ok:false,code:err.code,message:err.message})
    }
  })

  function updateKey(req, res, provider, key) {
    const column = provider ?? 'openai'
    check(['openai', 'gemini'].includes(column), 400, '不支持该模型供应商')
    let encrypted = null
    if (req.method === 'PUT') {
      check(typeof key === 'string' && /^[!-~]{8,4096}$/.test(key.trim()), 400, '密钥格式不正确')
      encrypted = store.encrypt(key.trim(), req.user.id + column)
    }
    run('UPDATE users SET ' + column + '=? WHERE id=?', encrypted, req.user.id)
    res.json(summary(user(req.user.id)))
  }
  api.put('/key', (req, res) => updateKey(req, res, req.body?.provider, req.body?.key))
  api.delete('/key', (req, res) => updateKey(req, res, req.query.provider))
  api.get('/ledger', (req, res) => res.json(all(
    'SELECT * FROM ledger WHERE userId=? ORDER BY createdAt DESC,rowid DESC LIMIT 500', req.user.id)))

  api.use('/admin', (req, res, next) => {
    check(req.user.admin, 403, '需要管理员权限')
    next()
  })
  api.get('/admin', (req, res) => {
    const users = all('SELECT * FROM users WHERE password IS NOT NULL ORDER BY rowid DESC').map(summary)
    const jobs = all(`SELECT id,userId,projectId,type,source,shotId,episodeId,model,batchId,label,cost,status,progress,error,createdAt
      FROM jobs ORDER BY createdAt DESC LIMIT 100`)
    res.json({ users, jobs })
  })
  api.post('/admin/credits', (req, res) => {
    const { userId, amount } = req.body || {}
    check(Number.isInteger(amount) && amount > 0 && amount <= 100000, 400, '请输入 1 至 100000 的整数')
    check(typeof userId === 'string' && user(userId)?.password, 404, '用户不存在')
    atomic(() => post(userId, amount, '管理员发放'))
    res.json(summary(user(userId)))
  })
}
