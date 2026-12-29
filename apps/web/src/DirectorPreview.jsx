import { useState } from 'react'
import { ArrowLeft, Check, LoaderCircle, Sparkles, Undo2 } from 'lucide-react'
import { costs } from '@manmu/core'
import { Modal, Select } from './common'
import { api, pad } from './data'
import { RouteSelect, useRoute } from './Routes'
import { directorScenes, directorPrompt, parseDirector, directorChanges, framingOptions, motionOptions } from './directorScene.js'

function range(scene) {
  return scene.name + ' · ' + pad(scene.rows[0].number) + ' 至 ' + pad(scene.rows.at(-1).number) + ' 镜'
}

export default function DirectorPreview({ t, episode, close, back }) {
  const scenes = directorScenes(episode, t.remoteLock)
  const [sceneId, select] = useState(scenes[0]?.id)
  const scene = scenes.find(item => item.id === sceneId)
  const [note, setNote] = useState('')
  const [busy, wait] = useState('')
  const [error, fail] = useState('')
  const [preview, setPreview] = useState(null)
  const [applied, setApplied] = useState(null)
  const [tab, switchTab] = useState(0)
  const route = useRoute(t, 'text', episode.id)
  const current = preview?.proposals[tab]
  const count = current?.edits.filter(row => row.checked).length
  const skipped = scene?.rows.filter(row => row.locked).length
  const stale = preview && preview.revision !== t.currentRevision()
  const canUndo = applied && applied.revision === t.currentRevision() && t.hist.past.at(-1) === applied.before

  function dismiss(action) {
    if (!busy && (!preview || applied || confirm('放弃当前分镜方案？'))) action()
  }
  async function perform(label, fn) {
    if (busy || t.readOnly) return
    wait(label)
    fail('')
    try { await fn() }
    catch (e) { fail(e.message) }
    finally { wait('') }
  }
  function generate() {
    perform('正在生成方案', async () => {
      await t.flush()
      const revision = t.currentRevision()
      if (revision == null || revision !== t.record.revision) throw Error('项目已更新，请重新确认场景')
      const prompt = directorPrompt(scene, t.project.directorMemory, note)
      const { text } = await t.generate({
        type: 'text', route: route.value, label: '导演 · 场景分镜方案', input: { prompt, episodeId: episode.id },
      })
      setPreview({ revision, title: range(scene), proposals: parseDirector(text, scene) })
    })
  }
  function edit(id, patch) {
    const edits = current.edits.map(row => row.shot.id === id ? { ...row, ...patch } : row)
    setPreview({ ...preview, proposals: preview.proposals.map((p, i) => i === tab ? { ...p, edits } : p) })
  }
  function commit(undo) {
    perform(undo ? '正在撤销' : '正在应用', async () => {
      await t.flush()
      const path = '/projects/' + t.record.id
      const [latest, locks] = await Promise.all([api(path), api(path + '/locks')])
      const revision = undo ? applied.revision : preview.revision
      if (latest.revision !== revision || t.currentRevision() !== revision ||
          !['owner', 'editor'].includes(latest.role)) throw Error('项目或权限已更新，无法应用')
      const locked = id => locks.some(lock => lock.shotId === id && lock.userId !== t.user.id)
      if (undo) {
        if (t.hist.past.at(-1) !== applied.before || current.edits.some(row => row.checked && locked(row.shot.id)))
          throw Error('项目或镜头锁已更新，无法撤销')
        t.undo()
        await t.flush()
        close()
        return
      }
      const before = t.currentProject()
      const episodes = directorChanges(before, episode.id, current.edits, locked)
      t.patchStep({ episodes })
      await t.flush()
      setApplied({ before, revision: t.currentRevision() })
    })
  }
  return <Modal title="场景分镜方案" width={640} close={() => dismiss(close)} kind="ca-director ca-preview">
    {applied ? <>
      <strong>已应用分镜方案 {tab ? 'B' : 'A'}</strong>
      <div className="ca-line">
        <button className="btn" disabled={!!busy || !canUndo} onClick={() => commit(true)}>
          <Undo2 size={15} />撤销本次应用
        </button>
        <button className="primary" disabled={!!busy} onClick={close}>完成</button>
      </div>
    </> : preview ? <>
      <strong>{preview.title}</strong>
      <div className="ca-tabs">
        {preview.proposals.map((p, i) => <button key={i} disabled={!!busy} aria-pressed={tab === i}
          onClick={() => switchTab(i)}>方案 {i ? 'B' : 'A'}</button>)}
      </div>
      <strong>{current.name}</strong>
      <div className="ca-scene-edits" key={tab}>
        {current.edits.map(({ shot, number, values, checked }) => {
          const id = shot.id
          const modify = patch => edit(id, { values: { ...values, ...patch } })
          const name = '镜头 ' + pad(number)
          const locked = !!t.remoteLock(id)
          return <fieldset key={id} disabled={!!busy || stale}>
            <label className="ca-line">
              <input type="checkbox" aria-label={'应用' + name} checked={checked} disabled={locked && !checked}
                onChange={e => edit(id, { checked: e.target.checked })} />
              <strong>{name}</strong><small>{locked ? '已锁定' :
                [shot.framing, shot.motion, shot.duration + ' 秒'].join(' · ')}</small>
            </label>
            <small>{shot.description || '原镜头无画面描述'}</small>
            <textarea aria-label={name + '画面'} value={values.description} maxLength={500} rows={2}
              onChange={e => modify({ description: e.target.value })} />
            <div className="ca-scene-params">
              <Select aria-label={name + '景别'} options={framingOptions} value={values.framing}
                onChange={framing => modify({ framing })} />
              <Select aria-label={name + '运镜'} options={motionOptions} value={values.motion}
                onChange={motion => modify({ motion })} />
              <label className="ca-line"><input type="number" aria-label={name + '秒数'} min={0.5} max={300} step={0.1}
                value={values.duration} onChange={e => modify({ duration: e.target.value })} />秒</label>
            </div>
          </fieldset>
        })}
      </div>
      <small className={stale ? 'warn' : ''}>{stale ? '项目已更新，当前方案已失效。' :
        '保留原素材和台词，已通过的镜头修改后需重新审片。'}</small>
      <button className="primary" disabled={!!busy || !count || stale} onClick={() => commit(false)}>
        <Check size={16} />应用所选 {count} 镜
      </button>
    </> : <>
      <label className="ca-line"><strong className="flex">场景</strong>
        <Select aria-label="目标场景" options={scenes.map(s => [s.id, range(s)])}
          value={sceneId} onChange={select} disabled={!!busy} />
      </label>
      <textarea aria-label="导演要求" rows={3} maxLength={600} value={note} disabled={!!busy}
        placeholder="导演要求（选填）" onChange={e => setNote(e.target.value)} />
      <RouteSelect {...route.props} temporary={false} disabled={!!busy} />
      <small>发送本场分镜文字、项目创作记忆和导演要求。{skipped > 0 && '跳过 ' + skipped + ' 个锁定镜头。'}
        {route.value.source === 'platform' ? '预计 ' + costs.text + ' 点' : '个人密钥 1 次，由供应商计费'}</small>
      <button className="primary" disabled={!!busy || !scene || skipped === scene.rows.length} onClick={generate}>
        <Sparkles size={16} />生成两套方案
      </button>
    </>}
    {busy && <small className="ca-line"><LoaderCircle size={15} className="spin" />{busy}</small>}
    {error && <small className="danger" role="alert">{error}</small>}
    {!applied && <button className="textBtn" disabled={!!busy} onClick={() => dismiss(back)}>
      <ArrowLeft size={14} />返回 AI 导演
    </button>}
  </Modal>
}
