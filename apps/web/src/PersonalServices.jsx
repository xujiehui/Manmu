import React, { useState } from 'react'
import { AudioLines, Check, Cloud, CloudCog, Pencil, PlugZap, Plus, Power, Trash2 } from 'lucide-react'
import { kinds, providerNames } from '@manmu/core'
import { api } from './data.js'

const presets = {
  ark: {
    icon: Cloud,
    text: 'doubao-seed-2-0-pro-260215',
    image: 'doubao-seedream-5-5-261028',
    video: 'doubao-seedance-2-0-260128',
  },
  doubao: {
    icon: AudioLines,
    speech: 'seed-tts-2.0',
    voices: 'zh_female_shuangkuaisisi_uranus_bigtts',
  },
  compatible: { icon: CloudCog, text: '', image: '', speech: '' },
}
const split = text => [...new Set(text.split(/[\s,，]+/).filter(Boolean))]
const path = '/model-profiles'
const test = body => api('/models/test', 'POST', body)

function Catalog({ result, models }) {
  if (!result) return null
  if (!result.ok) return <small className="mg-warn" role="status">验证失败：{result.message}</small>
  if (!result.verified) return <small role="status">未验证 · 无可用模型目录</small>
  const missing = Object.values(models).flat().filter(id => !result.ids.includes(id))
  return (
    <small role="status">
      <span className="mg-positive">目录可见 · {result.ids.length} 个模型</span>
      {missing.length > 0 && <span className="mg-warn"> · 目录外：{missing.join('、')}</span>}
    </small>
  )
}

function Editor({ profile, close, busy, submit, save, initialCatalog }) {
  const [provider, select] = useState(profile.provider || 'ark')
  const [catalog, show] = useState(initialCatalog)
  const [key, setKey] = useState('')
  const [baseUrl, setBase] = useState(profile.baseUrl || '')
  const [name, setName] = useState(profile.name || providerNames[provider])
  const [edits, setEdits] = useState(profile.edits ?? false)
  const [vision, setVision] = useState(profile.visionModels || [])
  const [masks, setMasks] = useState(profile.maskModels || [])
  const [fields, update] = useState(() => profile.id ? {
    ...Object.fromEntries(Object.entries(profile.models).map(([kind, ids]) => [kind, ids.join(', ')])),
    voices: profile.voices.join(', '),
  } : presets[provider])
  const custom = provider === 'compatible'
  const speechOnly = provider === 'doubao'
  const needsKey = !profile.id || (custom && baseUrl.trim() !== profile.baseUrl)
  const abilities = Object.keys(kinds).filter(kind => Object.hasOwn(presets[provider], kind))
  const models = Object.fromEntries(abilities.map(kind => [kind, split(fields[kind] || '')]))
  const changeProvider = next => {
    select(next)
    setName(providerNames[next])
    setKey('')
    setBase('')
    show(null)
    update(presets[next])
    setEdits(false)
    setVision([])
    setMasks([])
  }
  const load = () => submit(async () => {
    show(await test(key
      ? { provider, baseUrl: custom ? baseUrl.trim() : undefined, key }
      : { profileId: profile.id, profileVersion: profile.version }))
  })
  const onSubmit = e => {
    e.preventDefault()
    save({
      name: name.trim(), provider, models, version: profile.version, edits,
      visionModels: (models.text || []).filter(id => vision.includes(id)),
      maskModels: custom && edits ? models.image.filter(id => masks.includes(id)) : [],
      voices: models.speech?.length ? split(fields.voices || '') : [],
      baseUrl: custom ? baseUrl.trim() : undefined,
      key: key.trim() || undefined,
    })
  }
  return (
    <form onSubmit={onSubmit}>
      <fieldset disabled={busy} className="mg-service-form mg-stack">
        <div className="mg-line">
          <strong className="mg-fill">{profile.id ? '编辑服务' : '添加服务'}</strong>
          <button type="button" onClick={close}>取消</button>
        </div>
        <div className="mg-service-head">
          <label>
            供应商
            <select value={provider} disabled={!!profile.id} onChange={e => changeProvider(e.target.value)}>
              {Object.keys(presets).map(id =>
                <option key={id} value={id}>{id === 'compatible' ? 'OpenAI 兼容' : providerNames[id]}</option>
              )}
            </select>
          </label>
          <label>
            服务名称
            <input value={name} required maxLength={60} onChange={e => setName(e.target.value)} />
          </label>
        </div>
        {custom && (
          <label>
            Base URL · 公网 HTTPS
            <input type="url" required value={baseUrl} placeholder="https://api.example.com/v1/"
              onChange={e => {
                setBase(e.target.value)
                setKey('')
                show(null)
              }} />
          </label>
        )}
        <label>
          {speechOnly ? '豆包语音 API Key' : 'API Key'}
          <input type="password" value={key} minLength={8} maxLength={4096} autoComplete="off"
            required={needsKey} placeholder={needsKey ? '输入个人密钥' : '已配置，留空保留原密钥'}
            onChange={e => {
              setKey(e.target.value)
              show(null)
            }} />
        </label>
        {speechOnly ? <small>豆包语音 2.0 · 资源 ID：seed-tts-2.0 · 未验证</small> : (
          <>
            <div className="mg-line">
              <button type="button" onClick={load}
                disabled={(!key && (needsKey || !profile.enabled)) || (custom && !baseUrl.trim())}>
                <PlugZap />读取模型目录
              </button>
              <small>不提交素材，不发起生成</small>
            </div>
            <Catalog result={catalog} models={models} />
            {abilities.map(kind => (
              <div className="mg-connection" key={kind}>
                <label>
                  {kinds[kind]}模型 ID
                  <input value={fields[kind] || ''} spellCheck={false}
                    placeholder={custom ? '多个 ID 用逗号分隔' : '模型或接入点 ID，逗号分隔'}
                    onChange={e => update({ ...fields, [kind]: e.target.value })} />
                </label>
                {catalog?.ids?.length > 0 && (
                  <select aria-label={kinds[kind] + '模型目录'} value=""
                    onChange={e => update({ ...fields, [kind]: [...models[kind], e.target.value].join(', ') })}>
                    <option value="" disabled>从目录添加{kinds[kind]}模型</option>
                    {catalog.ids.map(id => (
                      <option key={id} value={id} disabled={models[kind].includes(id)}>{id}</option>
                    ))}
                  </select>
                )}
                {kind === 'text' && models.text.map(id => (
                  <label className="mg-edits" key={id}>
                    <input type="checkbox" checked={vision.includes(id)}
                      onChange={e => setVision(e.target.checked ? [...vision, id] : vision.filter(v => v !== id))} />
                    <span style={{ overflowWrap: 'anywhere' }}>图片理解 · {id}</span>
                  </label>
                ))}
              </div>
            ))}
          </>
        )}
        {custom && models.image.length > 0 && (
          <label className="mg-edits">
            <input type="checkbox" checked={edits} onChange={e => setEdits(e.target.checked)} />
            支持参考图编辑（images/edits）
          </label>
        )}
        {custom && edits && models.image.map(id =>
          <label key={id} className="mg-edits">
            <input type="checkbox" checked={masks.includes(id)}
              onChange={e => setMasks(e.target.checked ? [...masks, id] : masks.filter(v => v !== id))} />
            <span style={{ overflowWrap: 'anywhere' }}>支持蒙版重绘 · {id}</span>
          </label>)}
        {models.speech?.length > 0 && (
          <label>
            {speechOnly ? '豆包 2.0 音色 ID' : '音色 ID'}
            <input value={fields.voices || ''} required placeholder="多个 ID 用逗号分隔"
              onChange={e => update({ ...fields, voices: e.target.value })} />
          </label>
        )}
        <small>密钥加密保存在当前服务器，由供应商直接计费。</small>
        {profile.id && <small className="mg-warn">修改后，旧版本配置的排队任务与重试将不可用。</small>}
        <button className="mg-action" disabled={!Object.values(models).some(ids => ids.length)}>
          <Check /> 保存服务
        </button>
      </fieldset>
    </form>
  )
}

function ServiceRow({ profile, edit, busy, submit, change }) {
  const [result, show] = useState(null)
  const { id, provider, name, enabled, version, models } = profile
  const Icon = presets[provider].icon
  const action = enabled ? '停用' : '启用'
  const toggle = () => {
    if (enabled && !confirm('停用「' + name + '」？排队和重试任务将不可用。')) return
    change('PUT', id, { version, enabled: !enabled })
  }
  const remove = () => {
    if (confirm('删除「' + name + '」及其个人密钥？此操作不可撤销。')) change('DELETE', id, { version })
  }
  const check = () => submit(async () => show(await test({ profileId: id, profileVersion: version })))
  return (
    <div className="mg-connection">
      <div className="mg-line">
        <Icon />
        <strong className="mg-fill">{name}</strong>
        <small className={enabled ? 'mg-positive' : ''}>{enabled ? '已配置' : '已停用'}</small>
      </div>
      <div className="mg-line mg-service-controls">
        <small className="mg-fill">
          {providerNames[provider]} · {Object.keys(models).map(kind => kinds[kind]).join('、')}
        </small>
        <div className="mg-buttons">
          {provider !== 'doubao' && (
            <button title="测试连接" aria-label={name + ' 测试连接'} onClick={check} disabled={busy || !enabled}>
              <PlugZap />
            </button>
          )}
          <button title="编辑服务" aria-label={'编辑 ' + name} disabled={busy} onClick={() => edit(result)}>
            <Pencil />
          </button>
          <button title={action + '服务'} aria-label={action + ' ' + name}
            disabled={busy} onClick={toggle}><Power /></button>
          <button title="删除服务" aria-label={'删除 ' + name} className="danger" disabled={busy}
            onClick={remove}><Trash2 /></button>
        </div>
      </div>
      {!result && enabled && <small>未验证</small>}
      <Catalog result={result} models={models} />
    </div>
  )
}

export default function PersonalServices({ capabilities, user, refreshModels, submit, busy, children, notify }) {
  const [editor, edit] = useState(null)
  const change = (method, id, body) => submit(async () => {
    await api(id ? path + '/' + id : path, method, body)
    edit(null)
    await refreshModels()
    notify(method === 'DELETE' ? '服务已删除' : '服务已保存')
  })
  if (editor) return (
    <Editor {...editor} busy={busy} submit={submit} close={() => edit(null)}
      save={body => change(editor.profile.id ? 'PUT' : 'POST', editor.profile.id, body)} />
  )
  return (
    <>
      <div className="mg-line">
        <strong className="mg-fill">个人服务</strong>
        <button className="mg-action" onClick={() => edit({ profile: {} })} disabled={busy || user.guest}>
          <Plus />添加服务
        </button>
      </div>
      <small>火山方舟、豆包语音和 OpenAI 兼容服务使用个人密钥，不扣平台点数。</small>
      {capabilities?.profiles?.map(profile => (
        <ServiceRow key={profile.id + ':' + profile.version} profile={profile} change={change}
          edit={initialCatalog => edit({ profile, initialCatalog })} submit={submit} busy={busy} />
      ))}
      {children}
    </>
  )
}
