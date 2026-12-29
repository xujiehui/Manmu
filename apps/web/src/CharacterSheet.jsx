import { useState, useMemo, useRef } from 'react'
import { Check, ChevronRight, ImagePlus, Pin, Plus, RotateCcw, Save, Trash2, X } from 'lucide-react'
import { voiceOptions } from './voices'
import { characterVersion, inspectChange, updateAsset } from './character.mjs'
import { pad } from './data'
import './character.css'

function Portrait({ title, url, disabled, onChange, upload }) {
  const input = useRef()
  return (
    <div className="ch-portrait">
      <button disabled={disabled} aria-label={'上传' + title} onClick={() => input.current.click()}>
        {url ? <img alt={title} src={url} /> : <ImagePlus />}
        <span>{title}</span>
      </button>
      <input hidden type="file" ref={input} accept="image/png,image/jpeg,image/webp"
        onChange={e => {
          const file = e.target.files[0]
          e.target.value = ''
          if (file) upload(file, onChange)
        }} />
      {url && !disabled && <button title={'清除' + title} onClick={() => onChange('')}><X /></button>}
    </div>
  )
}

function Variants({ name, rows = [], active, change, upload, disabled }) {
  return (
    <div className="ch-set">
      <div className="lib-line">
        <h3>{name} <small>{rows.length}</small></h3>
        <button disabled={disabled || rows.length >= 20} onClick={() => {
          const id = crypto.randomUUID()
          change([...rows, { id, name: '', url: '' }], active || id)
        }}><Plus />添加{name}</button>
      </div>
      {rows.map((item, i) => {
        const update = patch => change(rows.map(r => r.id === item.id ? { ...r, ...patch } : r), active)
        return <div className="ch-option" key={item.id}>
          <Portrait title={name + '图 ' + (i + 1)} url={item.url} upload={upload}
            disabled={disabled} onChange={url => update({ url })} />
          <input aria-label={name + '名称 ' + (i + 1)} value={item.name} maxLength={80} readOnly={disabled}
            placeholder={name === '表情' ? '如：轻松微笑' : '如：蓝色校服'}
            onChange={e => update({ name: e.target.value })} />
          <button aria-pressed={active === item.id} disabled={disabled}
            onClick={() => change(rows, active === item.id ? '' : item.id)}>
            {active === item.id ? <><Check />默认</> : '设为默认'}
          </button>
          <button title={'移除' + name + ' ' + (i + 1)} disabled={disabled}
            onClick={() => change(rows.filter(r => r.id !== item.id), active === item.id ? '' : active)}>
            <Trash2 />
          </button>
        </div>
      })}
    </div>
  )
}

export function Impact({ rows, open }) {
  const hits = rows.filter(row => row.image || row.audio)
  return (
    <div className="ch-set">
      <h3>引用影响 <small>{new Set(rows.map(r => r.episode.id)).size} 集 · {rows.length} 镜</small></h3>
      <p>{hits.length} 镜参考或音色变化 · {rows.filter(r => r.pinned).length} 镜已固定 · 不替换已有素材</p>
      {rows.map(({ episode, shot, index, pinned, image, audio }) => (
        <div className="ch-impact" key={episode.id + ':' + shot.id}>
          {shot.image && <img src={shot.image} alt="" loading="lazy" />}
          <div><strong>{episode.name} · 镜头 {pad(index + 1)}</strong>
            <small>{shot.description || shot.dialogue || shot.scene}</small>
          </div>
          <small className={image || audio ? 'ch-warn' : ''}>
            {pinned && <Pin />}
            {image && audio ? '画面和音色' : image ? '画面参考' : audio ? '音色' : pinned ? '固定版本' : '跟随默认'}
          </small>
          {open && <button title={'定位 ' + episode.name + ' 镜头 ' + (index + 1)}
            onClick={() => open(episode.id, shot.id)}><ChevronRight /></button>}
        </div>
      ))}
    </div>
  )
}

const tabs = ['角色资料', '表情与服装', '引用影响', '历史版本']

export default function CharacterSheet({ t, asset, Popup, close, initial }) {
  const [base] = useState(() => characterVersion(asset))
  const [draft, update] = useState(() => initial || base)
  const [tab, show] = useState(initial ? 2 : 0)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const c = draft.character
  const change = fields => update({ ...draft, ...fields })
  const set = fields => change({ character: { ...c, ...fields } })
  const rows = useMemo(() => inspectChange(t.project, asset, draft), [asset, t.project, draft])
  const dirty = JSON.stringify(base) !== JSON.stringify(draft)
  const conflict = JSON.stringify(base) !== JSON.stringify(characterVersion(asset))
  const locked = busy || conflict || t.readOnly
  const invalid = !draft.name.trim() || [...(c.expressions || []), ...(c.outfits || [])].some(row => !row.name.trim())
  const upload = async (file, apply) => {
    if (locked) return
    try {
      wait(true)
      fail('')
      if (!file.type.startsWith('image/')) throw Error('请选择图片')
      apply(await t.upload(file))
    } catch (e) { fail(e.message) } finally { wait(false) }
  }
  const save = () => {
    if (locked || invalid || !dirty) return
    if (tab !== 2 && rows.some(row => row.image || row.audio)) return show(2)
    const next = { ...draft, name: draft.name.trim() }
    t.patch(updateAsset(t, asset, next, base.name))
    close()
    t.notify('已保存角色设定，原版本已归档')
  }
  const canExit = () => !busy && (!dirty || confirm('放弃尚未保存的角色设定？'))
  return (
    <Popup title={'角色设定 · ' + asset.name} wide close={() => canExit() && close()}
      buttons={!t.readOnly && <button className="lib-primary" disabled={locked || !dirty || invalid} onClick={save}>
        <Save />{tab !== 2 && rows.some(row => row.image || row.audio) ? '查看影响' : '保存设定'}
      </button>}>
      <div className="lib-filter">
        {tabs.map((label, i) => <button key={label} aria-pressed={tab === i}
          className={tab === i ? 'lib-active' : ''} onClick={() => show(i)}>{label}</button>)}
      </div>
      {tab === 0 && <>
        <div className="ch-grid">
          <label>名称<input value={draft.name} readOnly={locked} maxLength={120}
            onChange={e => change({ name: e.target.value })} /></label>
          <label>年龄<input value={c.age || ''} readOnly={locked} maxLength={40}
            onChange={e => set({ age: e.target.value })} /></label>
          <label>性格<input value={c.personality || ''} readOnly={locked} maxLength={240}
            onChange={e => set({ personality: e.target.value })} /></label>
          <label>配音音色<select value={draft.voice} disabled={locked}
            onChange={e => change({ voice: e.target.value })}>
            <option value="">默认音色</option>
            {voiceOptions(t.capabilities, draft.voice).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
        </div>
        <label>设定描述<textarea value={draft.description} rows={3} readOnly={locked} maxLength={2000}
          onChange={e => change({ description: e.target.value })} /></label>
        <h3>角色三视图</h3>
        <div className="ch-views">
          {Object.entries({ front: '正面', side: '侧面', back: '背面' }).map(([key, title]) =>
            <Portrait key={key} title={title} disabled={locked} url={c[key]} upload={upload}
              onChange={url => set({ [key]: url })} />)}
        </div>
      </>}
      {tab === 1 && <>
        <Variants name="表情" rows={c.expressions} active={c.expressionId} disabled={locked} upload={upload}
          change={(expressions, expressionId) => set({ expressions, expressionId })} />
        <hr />
        <Variants name="服装" rows={c.outfits} active={c.outfitId} disabled={locked} upload={upload}
          change={(outfits, outfitId) => set({ outfits, outfitId })} />
      </>}
      {tab === 2 && <Impact rows={rows} open={(episode, shot) => canExit() && t.go('board', shot, episode)} />}
      {tab === 3 && <>
        {!asset.characterVersions?.length && <small>暂无历史角色设定</small>}
        {asset.characterVersions?.map(version => <div key={version.id} className="ch-impact">
          {version.data.url && <img loading="lazy" alt="" src={version.data.url} />}
          <div>
            <strong>{version.label} · {new Date(version.date).toLocaleString()}</strong>
            <small>{[version.data.character.age, version.data.character.personality,
              version.data.description, version.data.voice].filter(Boolean).join(' · ')}</small>
          </div>
          <button disabled={locked} onClick={() => { update(version.data); show(0) }}><RotateCcw />恢复此版</button>
        </div>)}
      </>}
      {(error || conflict || busy || invalid) && <small className="ch-warn" role="status">
        {conflict ? '设定已被修改，请重新打开' : error || (busy ? '上传中' : '名称、表情及服装名称不能为空')}
      </small>}
    </Popup>
  )
}
