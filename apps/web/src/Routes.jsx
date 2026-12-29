import { useEffect, useState } from 'react'
import { ChevronDown, Settings2 } from 'lucide-react'
import { builtinProvider, kinds, models, modelOptions, providerNames } from '@manmu/core'
import { api } from './data'
import './routes.css'

function builtin(kind, model = models[kind], source = 'platform') {
  return { profileId: builtinProvider(kind), model, source }
}

export async function loadModels(user) {
  const caps = await api('/capabilities')
  const previous = localStorage.getItem('manmu-models')
  const billing = localStorage.getItem('source')
  if (caps.defaults || (!previous && !billing)) return caps
  let saved
  try { saved = JSON.parse(previous) } catch { saved = {} }
  const choices = {}
  for (const [kind, list] of Object.entries(modelOptions)) {
    choices[kind] = builtin(kind, list.includes(saved?.[kind]) ? saved[kind] : list[0],
      billing === 'personal' ? 'personal' : 'platform')
  }
  if (user.guest) return { ...caps, defaults: choices }
  caps.defaults = await api('/model-defaults', 'PUT', choices)
  localStorage.removeItem('manmu-models')
  localStorage.removeItem('source')
  return caps
}

export function defaultRoute(t, kind) {
  if (!modelOptions[kind]) return { source: 'local', profileId: 'local' }
  const saved = t.capabilities?.defaults?.[kind]
  if (!saved) return builtin(kind)
  const profile = t.capabilities.profiles?.find(p => p.id === saved.profileId)
  return { ...saved, profileVersion: profile?.version }
}

export function routeInfo(t, kind, route) {
  const { user, capabilities } = t
  const { profileId, source, model, profileVersion } = route
  if (source === 'local') return { available: true, provider: '本地' }
  if (profileId === builtinProvider(kind)) {
    const google = profileId === 'gemini'
    const hasKey = source === 'personal'
      ? google ? user.hasGeminiKey : user.hasKey
      : google ? user.geminiPlatform : user.platform
    return { available: !!capabilities?.modelOptions && hasKey, provider: providerNames[profileId] }
  }
  const profile = capabilities?.profiles?.find(p => p.id === profileId)
  return {
    profile,
    provider: profile?.name || '已移除的',
    available: profile?.enabled && profile.version === profileVersion && profile.models[kind]?.includes(model),
  }
}

export function useRoute(t, kind, scope) {
  const [override, set] = useState(null)
  useEffect(() => set(null), [kind, scope, t.user.id, t.capabilities])
  const value = override?.kind === kind && override.scope === scope ? override.value : defaultRoute(t, kind)
  return {
    value, clear: () => set(null),
    props: { t, kind, value, onChange: next => set({ kind, scope, value: next }), temporary: true },
  }
}

export function RouteSelect({ t, kind, value, onChange, temporary, disabled }) {
  const id = builtinProvider(kind)
  const profiles = [
    { id, name: providerNames[id], models: modelOptions, enabled: true },
    ...(t.capabilities?.profiles || []).filter(p => p.models[kind]?.length),
  ]
  const options = profiles.flatMap(p => p.models[kind].map(model => ({
    profileId: p.id, profileVersion: p.version, model,
    source: p.id === id ? value.source : 'personal',
  })))
  const index = options.findIndex(o => o.profileId === value.profileId && o.model === value.model)
  const profile = profiles.find(p => p.id === value.profileId)
  const label = kinds[kind] + '模型'
  const picker = (
      <select aria-label={label} value={index} disabled={disabled}
        title={(profile?.name || '服务不可用') + ' · ' + value.model}
        onChange={e => onChange(options[Number(e.target.value)])}>
        {index < 0 && <option value={-1} disabled>不可用 · {value.model}</option>}
        {profiles.map(p => (
          <optgroup key={p.id} label={p.name} disabled={!p.enabled}>
            {options.map((o, i) => o.profileId !== p.id ? null : (
              <option key={o.model} value={i}>{!p.enabled ? '已停用 · ' : ''}{p.name} · {o.model}</option>
            ))}
          </optgroup>
        ))}
      </select>
  )
  return (
    <div className="route-picker">
      {temporary ? (
        <div className="route-model">
          <small>{index < 0 || !profile.enabled ? '不可用' : profile.name} · {kinds[kind]}</small>
          <div>{value.model}</div>
          <ChevronDown size={14} />
          {picker}
        </div>
      ) : picker}
      {value.profileId === id ? (
        <select className="route-billing" aria-label={kinds[kind] + '计费方式'} value={value.source} disabled={disabled}
          onChange={e => onChange({ ...value, source: e.target.value })}>
          <option value="platform">平台额度</option>
          <option value="personal">个人密钥</option>
        </select>
      ) : <small>个人密钥</small>}
      {temporary && <button className="route-settings" type="button" title="模型设置" aria-label={label + '设置'}
        onClick={() => t.open('models')}><Settings2 size={15} /></button>}
    </div>
  )
}
