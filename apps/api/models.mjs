import { randomUUID } from 'node:crypto'
import { builtinProvider, modelOptions } from '@manmu/core'
import { checkModels, checkProfile, ModelError } from '@manmu/media/providers'
import { validateBaseUrl } from '@manmu/media/secure-http'
import { check } from './store.mjs'

const abilities = {
  ark: ['text', 'image', 'video'],
  doubao: ['speech'],
  compatible: ['text', 'image', 'speech'],
}
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_./:-]{0,149}$/.test(id)
  && !/^(sk-|AIza)|:\/\/|\.\./.test(id)
const context = (userId, id) => 'profile:' + userId + ':' + id
const conflict = '模型服务配置已更新，请刷新后重新选择'

function readKey(key) {
  check(typeof key === 'string' && /^[!-~]{8,4096}$/.test(key.trim()), 400, '密钥格式不正确')
  return key.trim()
}

async function endpoint(provider, baseUrl) {
  check(typeof provider === 'string' && Object.hasOwn(abilities, provider), 400, '不支持该模型供应商')
  if (provider !== 'compatible') return { provider }
  check(typeof baseUrl === 'string' && baseUrl.length <= 2048, 400, '请提供有效的服务地址')
  try {
    return { provider, baseUrl: await validateBaseUrl(baseUrl) }
  } catch {
    check(false, 400, '请提供可访问的公网 HTTPS 服务地址，不支持账户、参数或片段')
  }
}

async function configuration(input, previous) {
  const { provider, baseUrl, models, voices = [], visionModels = [], edits = true, maskModels = [] } = input
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  check(name && name.length <= 60 && !/\p{C}/u.test(name), 400, '服务名称需为 1 至 60 个字符')
  check(!previous || previous.provider === provider, 400, '不能更换供应商，请新增服务')
  // Disabling an offline endpoint must not require a successful DNS lookup.
  const route = previous && previous.baseUrl === baseUrl
    ? { provider, baseUrl } : await endpoint(provider, baseUrl)
  check(object(models), 400, '请配置模型')
  const selected = {}
  for (const [kind, list] of Object.entries(models)) {
    check(abilities[provider].includes(kind) && Array.isArray(list) && list.length <= 80 &&
      list.every(validId), 400, '模型编号或适用能力有误')
    if (list.length) selected[kind] = [...new Set(list)]
  }
  check(Object.keys(selected).length, 400, '请至少配置一个模型')
  check(provider !== 'doubao' || selected.speech.every(id => id === 'seed-tts-2.0'),
    400, '请选择豆包语音 2.0')
  check(Array.isArray(voices) && voices.length <= 100 && voices.every(validId) &&
    (!selected.speech || voices.length), 400, '请配置有效的配音音色')
  check(typeof edits === 'boolean', 400, '无效参考图设置')
  check(Array.isArray(maskModels) && maskModels.length <= 80 &&
    maskModels.every(id => provider === 'compatible' && edits && selected.image?.includes(id)),
    400, '蒙版重绘仅支持启用参考图编辑的兼容图片模型')
  check(Array.isArray(visionModels) && visionModels.length <= 80 &&
    visionModels.every(id => selected.text?.includes(id)), 400, '图片理解仅支持已配置的剧本模型')
  return {
    ...route, name, models: selected, voices: selected.speech ? [...new Set(voices)] : [],
    visionModels: [...new Set(visionModels)],
    maskModels: [...new Set(maskModels)],
    edits: provider === 'compatible' ? edits : provider === 'ark',
  }
}

function profileOf(row) {
  return { visionModels: [], maskModels: [], ...JSON.parse(row.config), id: row.id, version: row.version, enabled: !!row.enabled }
}

function ownedProfile(store, userId, id) {
  check(typeof id === 'string', 400, '无效模型服务')
  const row = store.get('SELECT * FROM modelProfiles WHERE userId=? AND id=?', userId, id)
  check(row, 404, '模型服务不存在或已删除')
  return row
}

function personalModel(store, userId, { profileId, type, model, source }) {
  check(source === 'personal', 400, '该服务仅支持个人密钥')
  const row = ownedProfile(store, userId, profileId)
  const profile = profileOf(row)
  check(profile.enabled, 409, '模型服务已停用')
  check(Object.hasOwn(profile.models, type) && profile.models[type].includes(model),
    400, '该服务未配置所选模型')
  return { row, profile }
}

export function resolveProfile(store, userId, selection) {
  const { row, profile } = personalModel(store, userId, selection)
  check(row.version === selection.profileVersion, 409, conflict)
  return { profile, apiKey: store.decrypt(row.secret, context(userId, row.id)) }
}

function profiles(store, userId) {
  return store.all('SELECT id,version,enabled,config FROM modelProfiles WHERE userId=? ORDER BY rowid',
    userId).map(profileOf)
}

function defaults(store, userId) {
  const row = store.get('SELECT choices FROM modelDefaults WHERE userId=?', userId)
  return row ? JSON.parse(row.choices) : null
}

export function modelData(store, user) {
  return { profiles: profiles(store, user.id), defaults: defaults(store, user.id) }
}

function saveDefaults(store, userId, input) {
  check(object(input) && Object.keys(input).length, 400, '请选择默认模型')
  const choices = defaults(store, userId) || {}
  for (const [type, choice] of Object.entries(input)) {
    check(Object.hasOwn(modelOptions, type) && object(choice), 400, '无效模型类型')
    const { profileId, model, source } = choice
    if (profileId === 'openai' || profileId === 'gemini') {
      check(profileId === builtinProvider(type) && modelOptions[type].includes(model) &&
        ['platform', 'personal'].includes(source), 400, '无效的内置模型或计费来源')
    } else {
      personalModel(store, userId, { profileId, type, model, source })
    }
    choices[type] = { profileId, model, source }
  }
  store.run('INSERT INTO modelDefaults(userId,choices) VALUES(?,?) ON CONFLICT(userId) DO UPDATE SET choices=excluded.choices',
    userId, JSON.stringify(choices))
  return choices
}

function registered(req) {
  check(req.user.password, 403, '请先注册或登录后配置个人服务')
}

async function testCatalog(store, req) {
  const { source, provider, profileId, profileVersion, models = {} } = req.body || {}
  if (profileId !== undefined || (typeof provider === 'string' && Object.hasOwn(abilities, provider))) {
    registered(req)
    let profile, key
    if (profileId !== undefined) {
      // Never combine a saved credential with URL or provider fields supplied by a caller.
      const row = ownedProfile(store, req.user.id, profileId)
      check(row.enabled, 409, '模型服务已停用')
      check(profileVersion === undefined || profileVersion === row.version, 409, conflict)
      profile = profileOf(row)
      key = store.decrypt(row.secret, context(req.user.id, row.id))
    } else {
      key = readKey(req.body.key)
      profile = await endpoint(provider, req.body.baseUrl)
    }
    const { ids, verified } = await checkProfile(profile, key)
    const visible = ids.filter(id => validId(id) && !id.includes(key)).slice(0, 1000)
    return { ok: true, verified, ids: visible }
  }
  check(['personal', 'platform'].includes(source), 400, '无效计费来源')
  check(['openai', 'gemini'].includes(provider), 400, '无效模型供应商')
  check(object(models) && Object.entries(models).every(([kind, id]) =>
    Object.hasOwn(modelOptions, kind) && modelOptions[kind].includes(id)), 400, '请选择支持的模型')
  const personal = source === 'personal'
  const stored = personal ? req.user[provider] : store.env[provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY']
  if (!stored) return { ok: false, code: 'unconfigured', message: personal ? '请先保存个人密钥' : '平台尚未配置该服务' }
  const key = personal ? store.decrypt(stored, req.user.id + provider) : stored
  return { ok: true, ...await checkModels(provider, key, models) }
}

export function modelSettings(api, store, limit) {
  const { run, get, atomic } = store
  api.use(['/model-profiles', '/model-defaults'], (req, res, next) => {
    registered(req)
    next()
  })
  api.get('/model-profiles', (req, res) => res.json(profiles(store, req.user.id)))
  api.post('/model-profiles', limit, async (req, res) => {
    const id = randomUUID()
    const userId = req.user.id
    const key = readKey(req.body?.key)
    const config = await configuration(req.body)
    const { enabled = true } = req.body
    check(typeof enabled === 'boolean', 400, '无效服务状态')
    check(get('SELECT count(*) n FROM modelProfiles WHERE userId=?', userId).n < 40, 400, '最多可配置 40 个服务')
    run('INSERT INTO modelProfiles(id,userId,version,config,secret,enabled) VALUES(?,?,1,?,?,?)',
      id, userId, JSON.stringify(config), store.encrypt(key, context(userId, id)), Number(enabled))
    res.json({ ...config, id, version: 1, enabled })
  })
  api.put('/model-profiles/:id', limit, async (req, res) => {
    const userId = req.user.id
    const row = ownedProfile(store, userId, req.params.id)
    check(req.body?.version === row.version, 409, conflict)
    const previous = profileOf(row)
    const input = { ...previous, ...req.body }
    check(typeof input.enabled === 'boolean', 400, '无效服务状态')
    const config = await configuration(input, previous)
    const key = input.key ? readKey(input.key) : null
    check(config.baseUrl === previous.baseUrl || key, 400, '修改服务地址后请重新输入密钥')
    const secret = key ? store.encrypt(key, context(userId, row.id)) : row.secret
    const result = run('UPDATE modelProfiles SET version=version+1,config=?,secret=?,enabled=? WHERE userId=? AND id=? AND version=?',
      JSON.stringify(config), secret, Number(input.enabled), userId, row.id, row.version)
    check(result.changes, 409, conflict)
    res.json({ ...config, id: row.id, version: row.version + 1, enabled: input.enabled })
  })
  api.delete('/model-profiles/:id', limit, (req, res) => {
    const row = ownedProfile(store, req.user.id, req.params.id)
    check(req.body?.version === undefined || req.body.version === row.version, 409, conflict)
    run('DELETE FROM modelProfiles WHERE id=? AND userId=?', row.id, req.user.id)
    // Preserve references to deleted defaults: never select a different paid provider implicitly.
    res.json({ ok: true })
  })
  api.get('/model-defaults', (req, res) => res.json(defaults(store, req.user.id)))
  api.put('/model-defaults', (req, res) => {
    res.json(atomic(() => saveDefaults(store, req.user.id, req.body)))
  })
  api.post('/models/test', limit, async (req, res) => {
    try {
      res.json(await testCatalog(store, req))
    } catch (err) {
      if (!(err instanceof ModelError)) throw err
      res.json({ ok: false, code: err.code, message: err.message })
    }
  })
}
