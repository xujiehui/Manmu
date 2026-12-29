import React, { useEffect, useState } from 'react'
import {
  Bot,
  Check,
  CircleAlert,
  Coins,
  FileText,
  Film,
  Image,
  KeyRound,
  LogIn,
  LogOut,
  Mic,
  PlugZap,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserPlus,
  UserRound,
} from 'lucide-react'
import { api } from './data.js'
import { models, kinds, costs } from '@manmu/core'
import { defaultRoute, RouteSelect } from './Routes'
import PersonalServices from './PersonalServices'
import './management.css'

const roles = { owner: '所有者', editor: '创作者', reviewer: '审核者', viewer: '访客' }
const statuses = {
  queued: '排队中',
  running: '进行中',
  failed: '失败',
  success: '已完成',
  canceled: '已取消',
}
const sources = { personal: '个人密钥', platform: '平台额度', local: '本地' }
const date = (ms) => new Date(ms).toLocaleString('zh-CN')

function Switch({ value, onChange, options, disabled }) {
  return (
    <div className="mg-switch">
      {Object.entries(options).map(([id, text]) => (
        <button key={id} aria-pressed={value === id} disabled={disabled} onClick={() => onChange(id)}>
          {text}
        </button>
      ))}
    </div>
  )
}

function Role({ value, onChange, disabled }) {
  return (
    <select
      aria-label="成员权限"
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {Object.entries(roles)
        .filter(([role]) => role !== 'owner')
        .map(([role, label]) => (
          <option key={role} value={role}>
            {label}
          </option>
        ))}
    </select>
  )
}

function Team({ record, submit, busy, data, refresh, user }) {
  const [name, setName] = useState('')
  const [role, setRole] = useState('editor')
  const owner = record.role === 'owner'
  const path = '/projects/' + record.id + '/members'
  const invite = (username, role) =>
    submit(async () => {
      await api(path, 'POST', { username, role })
      setName('')
      refresh()
    })
  const remove = (member) => {
    if (confirm('确认移除成员「' + member.username + '」？'))
      submit(async () => {
        await api(path + '/' + member.id, 'DELETE')
        refresh()
      })
  }
  return (
    <>
      <div className="mg-line">
        <strong>{record.data.name}</strong>
        <small>{data?.length || 0} 人</small>
      </div>
      {owner && (
        <form
          className="mg-line mg-invite"
          onSubmit={(e) => {
            e.preventDefault()
            invite(name, role)
          }}
        >
          <input
            className="mg-fill"
            placeholder="成员用户名"
            aria-label="成员用户名"
            maxLength={32}
            value={name}
            required
            onChange={(e) => setName(e.target.value)}
          />
          <Role value={role} onChange={setRole} disabled={busy} />
          <button className="mg-action" disabled={busy || !name.trim()}>
            <UserPlus />
            邀请
          </button>
        </form>
      )}
      <div className="mg-list">
        {data?.map((member) => (
          <div className="mg-line" key={member.id}>
            <span className="mg-fill">
              {member.username}
              {member.id === user.id && '（我）'}
            </span>
            {owner && member.role !== 'owner' ? (
              <>
                <Role
                  value={member.role}
                  onChange={(newRole) => invite(member.username, newRole)}
                  disabled={busy}
                />
                <button
                  title="移除成员"
                  aria-label={'移除成员 ' + member.username}
                  className="mg-danger"
                  onClick={() => remove(member)}
                  disabled={busy}
                >
                  <Trash2 />
                </button>
              </>
            ) : (
              <small>{roles[member.role]}</small>
            )}
          </div>
        ))}
      </div>
    </>
  )
}

function Account({ user, open, submit, busy, data, flush }) {
  const [mode, setMode] = useState('register')
  const register = mode === 'register'
  const auth = (e) => {
    e.preventDefault()
    const values = Object.fromEntries(new FormData(e.currentTarget))
    submit(async () => {
      await flush?.()
      await api('/' + mode, 'POST', values)
      location.reload()
    })
  }
  const logout = () =>
    submit(async () => {
      await flush?.()
      await api('/logout', 'POST')
      location.reload()
    })
  return (
    <>
      {user.guest ? (
        <>
          <Switch value={mode} onChange={setMode} options={{ register: '创建账号', login: '登录' }} />
          <form className="mg-stack" onSubmit={auth}>
            <label>
              用户名
              <input
                autoComplete="username"
                name="username"
                required
                minLength={2}
                maxLength={32}
                placeholder="2 至 32 个字符"
              />
            </label>
            <label>
              密码
              <input
                name="password"
                type="password"
                autoComplete={register ? 'new-password' : 'current-password'}
                minLength={6}
                maxLength={256}
                required
                placeholder="至少 6 位"
              />
            </label>
            {register ? (
              <small className="mg-note"><Check />注册后保留当前访客项目。</small>
            ) : (
              <small className="mg-note mg-warn">
                <CircleAlert />登录已有账号后，将无法再访问当前访客项目。
              </small>
            )}
            <button disabled={busy} className="mg-action">
              {register ? <UserPlus /> : <LogIn />}
              {register ? '注册并保留项目' : '登录并切换空间'}
            </button>
          </form>
        </>
      ) : (
        <div className="mg-line">
          <UserRound />
          <strong className="mg-fill">{user.username}</strong>
          <button disabled={busy} className="mg-danger" onClick={logout}>
            <LogOut />
            退出登录
          </button>
        </div>
      )}
      <div className="mg-line mg-links">
        <button onClick={() => open('models')}>
          <SlidersHorizontal />
          模型设置
        </button>
        {user.admin && (
          <button onClick={() => open('admin')}>
            <Shield />
            管理后台
          </button>
        )}
      </div>
      <hr />
      <div className="mg-line">
        <Coins />
        <strong className="mg-fill">平台额度流水</strong>
        <span className="mg-positive">剩余 {user.credits} 点</span>
      </div>
      <div className="mg-list">
        {data?.length === 0 && <small>暂无流水</small>}
        {data?.map((entry, i) => (
          <div key={i} className="mg-line">
            <div className="mg-fill">
              {entry.reason}
              <small>
                {date(entry.createdAt)} · {sources[entry.source]}
              </small>
            </div>
            <span className={entry.amount > 0 ? 'mg-positive' : ''}>
              {entry.amount > 0 && '+'}
              {entry.amount} 点
            </span>
          </div>
        ))}
      </div>
    </>
  )
}

function PersonalKey({ name, provider, active, submit, busy, setUser, notify, invalidate }) {
  const [value, setValue] = useState('')
  const revoke = () => {
    if (!confirm('撤销 ' + name + ' 个人密钥？')) return
    submit(async () => {
      setUser(await api('/key?provider=' + provider, 'DELETE'))
      invalidate()
      setValue('')
      notify('个人密钥已撤销')
    })
  }
  const save = (e) => {
    e.preventDefault()
    submit(async () => {
      setUser(await api('/key', 'PUT', { provider, key: value }))
      invalidate()
      setValue('')
      notify(name + ' 密钥已保存')
    })
  }
  return (
    <form className="mg-line" onSubmit={save}>
      <input
        required
        type="password"
        minLength={8}
        maxLength={4096}
        placeholder={name + (active ? ' · 已配置' : ' API Key')}
        aria-label={name + ' API Key'}
        className="mg-fill"
        autoComplete="off"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button disabled={busy || !value.trim()}>{active ? '更新' : '保存'}</button>
      {active && (
        <button
          type="button"
          className="mg-danger"
          title={'撤销 ' + name + ' 密钥'}
          aria-label={'撤销 ' + name + ' 密钥'}
          disabled={busy}
          onClick={revoke}
        >
          <Trash2 />
        </button>
      )}
    </form>
  )
}

function Connection({ name, provider, active, source, choices, result, setResult, ...props }) {
  const [testing, setTesting] = useState(false)
  const test = () =>
    props.submit(async () => {
      setTesting(true)
      setResult(null)
      try {
        setResult(await api('/models/test', 'POST', { provider, source, models: choices }))
      } finally {
        setTesting(false)
      }
    })
  const hidden =
    result?.ok && Object.keys(result.available).filter((k) => !result.available[k].includes(choices[k]))
  return (
    <div className="mg-connection">
      <div className="mg-line">
        {provider === 'openai' ? <Bot /> : <Sparkles />}
        <div className="mg-fill">
          <strong>{name}</strong>
          <small>
            <span className={active ? 'mg-positive' : ''}>{active ? '已配置' : '未配置'}</span>
            {provider === 'openai' ? ' · 剧本、画面、配音' : ' · 视频'}
          </small>
        </div>
        <button disabled={props.busy || !active} onClick={test} aria-label={name + ' 测试连接'}>
          <PlugZap />
          {testing ? '检测中' : '测试连接'}
        </button>
      </div>
      {source === 'personal' && !props.user.guest && (
        <PersonalKey
          {...props}
          name={name}
          provider={provider}
          active={active}
          invalidate={() => setResult(null)}
        />
      )}
      {result && (
        <small role="status" className={result.ok && !hidden.length ? 'mg-positive' : 'mg-warn'}>
          {!result.ok
            ? result.message
            : hidden.length
              ? '连接正常，未找到已选模型：' + hidden.map((k) => choices[k]).join('、')
              : '连接正常，所选模型均在账号清单中'}
        </small>
      )}
    </div>
  )
}

function LocalSpeech({ capabilities }) {
  const [data, set] = useState(null)
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (capabilities?.localSpeech) return
    let live = true
    api('/capabilities')
      .then((info) => {
        if (live) set(info)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [capabilities])
  const speech = capabilities?.localSpeech || data?.localSpeech
  return (
    <div className="mg-line">
      <Mic />
      <strong>本地配音</strong>
      <small className={speech?.available ? 'mg-positive' : ''}>
        {!speech
          ? failed
            ? '无法读取服务端音色'
            : '检测中'
          : speech.available
            ? speech.voices.length + ' 个系统音色 · 免费'
            : speech.reason}
      </small>
    </div>
  )
}

function Builtins({ choices, ...props }) {
  const { user } = props
  const [results, setResults] = useState({})
  const [source, setSource] = useState('platform')
  const personal = source === 'personal'
  return (
    <>
      <hr />
      <strong>内置服务</strong>
      <Switch value={source} onChange={setSource} disabled={props.busy}
        options={{ platform: '平台额度', personal: '个人密钥' }} />
      <div className="mg-line mg-source">
        {personal ? <KeyRound /> : <Coins />}
        <small className="mg-fill">
          {personal ? '个人密钥由供应商直接计费。' : '平台余额 ' + user.credits + ' 点，失败或取消后退回。'}
        </small>
      </div>
      {['OpenAI', 'Gemini'].map((name) => {
        const key = source + name
        const active =
          name === 'OpenAI'
            ? personal
              ? user.hasKey
              : user.platform
            : personal
              ? user.hasGeminiKey
              : user.geminiPlatform
        return (
          <Connection
            key={key}
            {...props}
            name={name}
            provider={name.toLowerCase()}
            active={active}
            source={source}
            choices={choices}
            result={results[key]}
            setResult={(info) => setResults((prev) => ({ ...prev, [key]: info }))}
          />
        )
      })}
      <small>测试连接只读取模型目录，不提交素材。实际生成权限以供应商为准。</small>
      <LocalSpeech capabilities={props.capabilities} />
    </>
  )
}

const kindIcons = { text: FileText, image: Image, video: Film, speech: Mic }

function Models(props) {
  const { user, notify, close, busy, capabilities, submit, refreshModels } = props
  const [tab, switchTab] = useState('defaults')
  const [draft, change] = useState({})
  const routes = Object.keys(models).map(kind => [kind, draft[kind] || defaultRoute(props, kind)])
  const save = () => submit(async () => {
    const choices = Object.fromEntries(Object.entries(draft).map(([kind, { profileId, model, source }]) =>
      [kind, { profileId, model, source }]))
    await api('/model-defaults', 'PUT', choices)
    await refreshModels()
    notify('模型偏好已保存')
    close()
  })
  return (
    <>
      <Switch value={tab} onChange={switchTab} disabled={busy}
        options={{ defaults: '默认模型', services: '服务管理' }} />
      {user.guest && (
        <button onClick={() => props.open('account')}>
          <LogIn /> 登录或注册后管理个人服务和偏好
        </button>
      )}
      {tab === 'services' ? (
        <PersonalServices {...props}>
          <Builtins {...props} choices={Object.fromEntries(routes.map(([kind, route]) =>
            [kind, ['openai', 'gemini'].includes(route.profileId) ? route.model : models[kind]]))} />
        </PersonalServices>
      ) : (
        <>
          <fieldset className="mg-defaults" disabled={busy || user.guest || !capabilities}>
            {routes.map(([kind, value]) => {
              const Icon = kindIcons[kind]
              return (
                <div className="mg-default" key={kind}>
                  <div className="mg-kind">
                    <strong className="mg-line"><Icon />{kinds[kind]}</strong>
                    <small>{value.source === 'platform' ? costs[kind] + ' 点/次' : '外部计费'}</small>
                  </div>
                  <RouteSelect t={props} kind={kind} value={value}
                    onChange={route => change({ ...draft, [kind]: route })} />
                </div>
              )
            })}
          </fieldset>
          <LocalSpeech capabilities={capabilities} />
          <small>生成时，提示词和所选参考素材会发送至对应模型服务商。</small>
          {!user.guest && (
            <button className="mg-action" disabled={busy || !capabilities || !Object.keys(draft).length} onClick={save}>
              <Check />
              保存偏好
            </button>
          )}
        </>
      )}
    </>
  )
}

function Admin({ data, user, setUser, refresh, submit, busy }) {
  const [view, setView] = useState('users')
  const [query, setQuery] = useState('')
  const grant = (e, member) => {
    e.preventDefault()
    const amount = Number(e.currentTarget.elements.amount.value)
    if (!confirm('向 ' + member.username + ' 发放 ' + amount + ' 点？')) return
    submit(async () => {
      const updated = await api('/admin/credits', 'POST', { userId: member.id, amount })
      if (member.id === user.id) setUser(updated)
      refresh()
    })
  }
  const filtered = data?.users.filter((m) => m.username.includes(query))
  return (
    <>
      <Switch value={view} onChange={setView} options={{ users: '用户与额度', jobs: '任务记录' }} />
      <div className="mg-line">
        {view === 'users' ? (
          <input
            className="mg-fill"
            value={query}
            placeholder="搜索用户名"
            onChange={(e) => setQuery(e.target.value)}
          />
        ) : (
          <strong className="mg-fill">最近 {data?.jobs.length || 0} 条</strong>
        )}
        <button title="刷新" onClick={refresh}>
          <RefreshCw />
        </button>
      </div>
      <div className="mg-list">
        {view === 'users'
          ? filtered?.map((m) => (
              <form className="mg-line" key={m.id} onSubmit={(e) => grant(e, m)}>
                <div className="mg-fill">
                  {m.username}
                  {m.admin && ' · 管理员'}
                  <small>{m.credits} 点</small>
                </div>
                <input
                  type="number"
                  name="amount"
                  required
                  min="1"
                  max="100000"
                  step="1"
                  aria-label="发放额度"
                  defaultValue="100"
                />
                <button disabled={busy}>发放</button>
              </form>
            ))
          : data?.jobs.map((job) => (
              <div className="mg-line" key={job.id}>
                <div className="mg-fill">
                  {job.label || kinds[job.type]} · {sources[job.source]}
                  <small>
                    {date(job.createdAt)} · {data.users.find((u) => u.id === job.userId)?.username || '访客'}
                  </small>
                  {job.error && <small className="mg-warn">{job.error}</small>}
                </div>
                <small>
                  {statuses[job.status]} · {job.progress}%
                </small>
              </div>
            ))}
      </div>
    </>
  )
}

const panels = { account: Account, team: Team, admin: Admin, models: Models }
export default function Management(props) {
  const { modal, record } = props
  const Panel = panels[modal]
  const path = { account: '/ledger', team: '/projects/' + record?.id + '/members', admin: '/admin' }[modal]
  const [result, setResult] = useState(null)
  const [version, update] = useState(0)
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    fail('')
    if (path)
      api(path)
        .then((data) => {
          if (live) setResult({ data, path })
        })
        .catch((e) => {
          if (live) fail(e.message)
        })
    return () => {
      live = false
    }
  }, [path, version])
  const refresh = () => {
    update((v) => v + 1)
    props.refresh?.().catch(props.notify)
  }
  const submit = async (action) => {
    if (busy) return
    fail('')
    setBusy(true)
    try {
      await action()
    } catch (e) {
      fail(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mg-stack mg-container">
      {error && (
        <span role="alert" className="mg-note mg-warn">
          <CircleAlert /> {error}
        </span>
      )}
      <Panel
        {...props}
        busy={busy}
        submit={submit}
        data={result?.path === path ? result?.data : null}
        refresh={refresh}
      />
    </div>
  )
}
