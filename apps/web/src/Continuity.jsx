import { useMemo, useState } from 'react'
import {
  ArrowUpRight,
  Box,
  Check,
  ChevronDown,
  CircleAlert,
  EyeOff,
  Images,
  Layers,
  LockKeyhole,
  MapPin,
  Mic,
  Pin,
  RotateCcw,
  Search,
  UserRound,
} from 'lucide-react'
import { Modal, Select, Thumb } from './common'
import { pad } from './data'
import { promptDescription } from './character.mjs'
import { applyDecision, protection, referencesFor, traceProject } from './continuity.mjs'
import './continuity.css'

function RefImage({ asset }) {
  const Icon = { 角色: UserRound, 场景: MapPin, 道具: Box }[asset.type] || Images
  return (
    <span className="ct-ref">
      {asset.url ? <img loading="lazy" src={asset.url} alt={asset.name} /> : <Icon size={20} />}
    </span>
  )
}

function Comparison({ asset, row }) {
  return (
    <details className="ct-comparison">
      <summary>
        <ChevronDown size={14} /> 对照版本
      </summary>
      <div className="ct-pair">
        {[
          ['项目默认', asset.missing ? null : asset],
          ['当前镜头', row.bound ? row.active : null],
        ].map(([label, ref]) => (
          <div key={label}>
            <small>{label}</small>
            {ref ? (
              <>
                <RefImage asset={ref} />
                <strong>{ref.name}</strong>
                {asset.type === '角色' && <span><Mic size={13} /> {ref.voice || 'Tingting'}</span>}
                <p>{promptDescription(ref) || '暂无设定描述'}</p>
              </>
            ) : (
              <span className="warn">{label === '项目默认' ? row.reasons.join(' · ') : '未绑定'}</span>
            )}
          </div>
        ))}
      </div>
    </details>
  )
}

function Confirm({ studio, track, action, rows, close, done }) {
  const [source] = useState(studio.project)
  const [version, choose] = useState(0)
  const [candidateId, select] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const { asset, candidates } = track
  const ambiguous = !!candidates?.length
  const pin = action === 'pin'
  const versions = referencesFor(track)
  const title = pin ? '绑定并固定参考' : action === 'ignore' ? '忽略本次差异' : '重新检查差异'
  const changed = source !== studio.project || rows.some((r) => protection(studio, r.shot))
  const commit = async () => {
    if (changed || busy) return
    try {
      const updates = applyDecision(studio, {
        trackId: asset.id,
        keys: rows.map((r) => r.key),
        action,
        version,
        candidateId,
      })
      wait(true)
      studio.patch(updates)
      await studio.flush()
      studio.notify('已更新 ' + rows.length + ' 个镜头')
      done()
    } catch (err) {
      wait(false)
      fail(err.message)
    }
  }
  return (
    <Modal title={title} close={busy ? null : close} kind="ct-dialog">
      <div className="stack">
        <strong>
          {asset.name} · 已选 {rows.length} 镜
        </strong>
        <div className="ct-scope">
          {rows.map(({ key, episode, index }) => (
            <div key={key}>
              {episode.name} · 镜头 {pad(index + 1)}
            </div>
          ))}
        </div>
        {pin && (
          <>
            {asset.missing && !ambiguous && <p>将新建角色「{asset.name}」，使用默认音色 Tingting。</p>}
            {ambiguous && <strong>选择同名角色</strong>}
            {(!asset.missing || ambiguous) && (
              <div className="ct-versions">
                {(ambiguous ? candidates.map((ref) => ({ label: ref.name, ref })) : versions).map(
                  ({ label, ref }, i) => (
                    <button
                      key={i}
                      aria-pressed={ambiguous ? candidateId === ref.id : version === i}
                      onClick={() => (ambiguous ? select(ref.id) : choose(i))}
                    >
                      <RefImage asset={ref} />
                      <span className="flex">
                        {label}
                        {asset.type === '角色' && ' · ' + (ref.voice || 'Tingting')}
                        {promptDescription(ref) && <small>{promptDescription(ref)}</small>}
                      </span>
                      {(ambiguous ? candidateId === ref.id : version === i) && <Check size={16} />}
                    </button>
                  ),
                )}
              </div>
            )}
            <small>
              仅更新所选镜头的参考设定{asset.type === '角色' ? '和配音音色' : ''}。已有画面和录音保持不变。
            </small>
          </>
        )}
        {action === 'ignore' && <small>保留原设定，台词或参考版本变化后重新检查。</small>}
        {changed && !busy && <span className="warn">项目或权限已变化，请关闭后重新选择。</span>}
        {error && (
          <span role="alert" className="danger">
            {error}
          </span>
        )}
        <button
          className="primary"
          disabled={busy || changed || (pin && ambiguous && !candidateId)}
          onClick={commit}
        >
          {busy ? '保存中' : '确认' + title}
        </button>
      </div>
    </Modal>
  )
}

function Detail({ studio, track }) {
  const [episodeId, episode] = useState('')
  const [status, filter] = useState('')
  const [checked, change] = useState([])
  const [dialog, show] = useState(null)
  const { asset, rows, pending } = track
  const ids = new Set(rows.map((r) => r.episode.id))
  const episodes = studio.project.episodes.filter((e) => ids.has(e.id))
  const visible = rows.filter(
    (r) => (!episodeId || r.episode.id === episodeId) && (!status || r.status === status),
  )
  const editable = visible.filter((r) => !protection(studio, r.shot))
  const selected = editable.filter((r) => checked.includes(r.key))
  const all = !!selected.length && selected.length === editable.length
  const hasUnbound = selected.some((r) => !r.bound)
  const clear = () => {
    change([])
    show(null)
  }
  return (
    <div className="ct-detail">
      <div className="ct-intro row">
        <RefImage asset={asset} />
        <div className="flex">
          <strong>{asset.name}</strong>
          <div className="row wrap">
            <small>{asset.missing ? '未绑定角色' : asset.type + ' · 项目默认'}</small>
            {asset.type === '角色' && !asset.missing && (
              <small>
                <Mic size={13} /> {asset.voice || 'Tingting'}
              </small>
            )}
            <small>
              {ids.size} 集 · {rows.length} 镜
            </small>
            {!!pending && <small className="warn">{pending} 待确认</small>}
          </div>
          {asset.description && <p title={asset.description}>{asset.description}</p>}
        </div>
      </div>
      <div className="ct-filters row">
        <Select
          aria-label="选择剧集"
          value={episodeId}
          onChange={(v) => {
            episode(v)
            clear()
          }}
          options={[['', '全部剧集'], ...episodes.map((ep) => [ep.id, ep.name])]}
        />
        <Select
          aria-label="检查状态"
          value={status}
          onChange={(v) => {
            filter(v)
            clear()
          }}
          options={[['', '全部状态'], '待确认', '一致', '已忽略', '已确认']}
        />
        <small>{visible.length} / {rows.length} 镜</small>
      </div>
      <div className="ct-actions row wrap">
        <label>
          <input
            type="checkbox"
            checked={all}
            disabled={!editable.length}
            onChange={() => change(all ? [] : editable.map((r) => r.key))}
          />
          {selected.length ? '已选 ' + selected.length + ' 镜' : '全选可编辑'}
        </label>
        <div className="spacer" />
        <div className="row">
          {selected.length > 0 && selected.every((r) => ['已忽略', '已确认'].includes(r.status)) ? (
            <button className="btn" onClick={() => show({ action: 'reset', rows: selected })}>
              <RotateCcw size={15} />
              重查
            </button>
          ) : (
            <button
              className="btn"
              disabled={!selected.length || !selected.every((r) => r.status === '待确认')}
              onClick={() => show({ action: 'ignore', rows: selected })}
            >
              <EyeOff size={15} />
              忽略
            </button>
          )}
          <button
            className="primary"
            disabled={!selected.length}
            onClick={() => show({ action: 'pin', rows: selected })}
          >
            <Pin size={15} />
            {hasUnbound ? '绑定并固定' : '固定版本'}
          </button>
        </div>
      </div>
      <div className="ct-rows">
        {!visible.length && (
          <div className="ct-empty">{rows.length ? '没有符合条件的镜头' : '暂无引用镜头'}</div>
        )}
        {visible.map((r, i) => {
          const { episode: ep, key, shot, index, active } = r
          const reason = protection(studio, shot)
          const on = !reason && checked.includes(key)
          const label = ep.name + ' · 镜头 ' + pad(index + 1)
          return (
            <div key={key}>
              {visible[i - 1]?.episode.id !== ep.id && <div className="ct-episode">{ep.name}</div>}
              <div className={'ct-row' + (on ? ' selected' : '')}>
                <input
                  type="checkbox"
                  aria-label={label}
                  checked={!!on}
                  disabled={!!reason}
                  onChange={() => change(on ? checked.filter((k) => k !== key) : [...checked, key])}
                />
                <button
                  className="ct-shot"
                  title={'定位 ' + label}
                  onClick={() => studio.go('board', shot.id, ep.id)}
                >
                  <span className="ct-frame">
                    {shot.image || shot.video ? <Thumb shot={shot} /> : <Images size={18} />}
                  </span>
                  <span className="flex">
                    <b>
                      镜头 {pad(index + 1)} <ArrowUpRight size={14} />
                    </b>
                    <small title={shot.description}>
                      {shot.scene} · {shot.description || '无画面描述'}
                    </small>
                    {shot.dialogue && (
                      <div title={shot.dialogue}>
                        {shot.speaker}：{shot.dialogue}
                      </div>
                    )}
                  </span>
                </button>
                <div className="ct-current row">
                  {r.bound && <RefImage asset={active} />}
                  <div title={active.description}>
                    <span>{!r.bound ? '未绑定' : r.pinned ? '固定版本' : '跟随默认'}</span>
                    {active.voice && <small>{active.voice}</small>}
                  </div>
                </div>
                <div className="ct-status">
                  {r.status === '待确认' ? (
                    <span className="warn"><CircleAlert size={13} /> {r.reasons.join(' · ')}</span>
                  ) : (
                    <span className={r.status === '一致' ? 'mint' : 'muted'}>{r.status}</span>
                  )}
                  {reason && (
                    <small>
                      <LockKeyhole size={12} /> {reason}
                    </small>
                  )}
                </div>
                {!!r.reasons.length && <Comparison asset={asset} row={r} />}
              </div>
            </div>
          )
        })}
      </div>
      {dialog && <Confirm studio={studio} track={track} {...dialog} close={() => show(null)} done={clear} />}
    </div>
  )
}

export default function Continuity({ studio }) {
  const [query, search] = useState('')
  const [type, filter] = useState('')
  const [id, select] = useState('')
  const tracks = useMemo(() => traceProject(studio.project), [studio.project])
  const pending = tracks.reduce((n, t) => n + t.pending, 0)
  const shown = tracks.filter(
    ({ asset }) =>
      (!type || asset.type === type) && asset.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const track = shown.find((t) => t.asset.id === id) || shown[0]
  return (
    <section className="ct-root" data-ratio={studio.project.ratio}>
      <div className="ct-title row">
        <Layers size={19} />
        <strong>连续性</strong>
        <small className={pending ? 'warn' : 'muted'}>{pending} 项待确认</small>
        <div className="spacer" />
        <button className="btn" onClick={() => studio.go('assets')}>
          <Images size={15} />
          项目资产
        </button>
      </div>
      <div className="ct-content">
        <div className="ct-library">
          <div className="ct-controls">
            <label>
              <Search size={15} />
              <input
                type="search"
                aria-label="搜索设定"
                placeholder="搜索设定"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <div className="ct-types">
              {['', '角色', '场景', '道具'].map((v) => (
                <button key={v} aria-pressed={type === v} onClick={() => filter(v)}>
                  {v || '全部'}
                </button>
              ))}
            </div>
            {track && (
              <Select
                aria-label="选择资产"
                value={track.asset.id}
                onChange={select}
                options={shown.map((t) => [
                  t.asset.id,
                  t.asset.name + (t.pending ? ' · ' + t.pending + ' 待确认' : ''),
                ])}
              />
            )}
          </div>
          <div className="ct-catalog">
            {shown.map(({ asset, rows, pending }) => (
              <button
                key={asset.id}
                aria-pressed={track.asset.id === asset.id}
                onClick={() => select(asset.id)}
              >
                <RefImage asset={asset} />
                <span className="flex">
                  {asset.name}
                  <small>
                    {asset.type} · {rows.length} 镜
                  </small>
                </span>
                {!!pending && <small className="warn">{pending} 待确认</small>}
              </button>
            ))}
          </div>
        </div>
        {track ? (
          <Detail key={track.asset.id} studio={studio} track={track} />
        ) : (
          <div className="ct-empty">{tracks.length ? '没有匹配的设定' : '暂无角色、场景和道具'}</div>
        )}
      </div>
    </section>
  )
}
