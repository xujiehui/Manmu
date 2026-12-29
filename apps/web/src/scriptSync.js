import { createShots, shotCast } from '@manmu/core/script'

export const sourceFields = {
  scene: '场景', description: '画面', dialogue: '台词', speaker: '说话人',
  framing: '景别', motion: '运镜', duration: '时长',
}
const fields = Object.keys(sourceFields)

export function copyEpisode(episode) {
  const ids = new Map(episode.shots.map(shot => [shot.id, crypto.randomUUID()]))
  const copy = {
    ...episode, id: crypto.randomUUID(), name: episode.name + ' · 副本',
    shots: episode.shots.map(shot => ({ ...shot, id: ids.get(shot.id) })),
  }
  if (episode.scriptLinks) {
    copy.scriptLinks = episode.scriptLinks.filter(link => ids.has(link.shotId)).map(link =>
      ({ ...link, id: crypto.randomUUID(), shotId: ids.get(link.shotId) }))
  }
  return copy
}

const matches = (a, b) => !!(a.dialogue && a.dialogue === b.dialogue && a.speaker === b.speaker) ||
  !!(a.description && a.description === b.description)
const exact = (a, b) => a.dialogue === b.dialogue && a.speaker === b.speaker &&
  a.description === b.description

// Some existing storyboards use one action + one dialogue line per shot.
// Keep such pairs together only when a previous shot provides evidence.
function combine(rows, sources) {
  const result = []
  const paired = new Set()
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], next = rows[i + 1]
    if (!row.dialogue && next?.dialogue && next.scene === row.scene &&
        sources.some(({ row: s, paired }) => s.dialogue && (s.description === row.description &&
          (s.dialogue === next.dialogue || s.speaker === next.speaker) ||
          paired && s.dialogue === next.dialogue && s.speaker === next.speaker)) &&
        !sources.some(s => exact(row, s.row))) {
      paired.add(result.length)
      result.push({ ...next, description: row.description })
      i++
    } else result.push(row)
  }
  return { rows: result, paired }
}

export function previewSync(episode, input, mode = 'rules', locked = () => false) {
  const existing = episode.shots
  const byId = new Map(existing.map(shot => [shot.id, shot]))
  const links = (episode.scriptLinks || []).filter(l => byId.has(l.shotId))
  const tracked = new Set(links.map(l => l.shotId))
  const untracked = existing.filter(s => !tracked.has(s.id))
  const candidates = [...links, ...untracked.map(shot => ({ shotId: shot.id, row: shot }))]
  const { rows, paired } = mode === 'rules' ? combine(input, candidates) : { rows: input, paired: new Set() }
  const assigned = Array(rows.length).fill(null)
  const taken = new Set()
  function assign(index, link) {
    assigned[index] = link
    taken.add(link.shotId)
  }
  // Anchor unchanged passages first, even when a new paragraph moves later shots.
  for (const test of [exact, matches]) {
    rows.forEach((row, i) => {
      if (assigned[i]) return
      const choices = candidates.filter(l => !taken.has(l.shotId) && test(row, l.row))
      if (choices.length === 1 || (test === exact && choices.length)) {
        assign(i, choices.find(l => l.row.scene === row.scene) || choices[0])
      }
    })
  }
  // Only infer replacements in equal-sized gaps between ordered source anchors.
  // Never replace arbitrary, manually added shots on a first sync.
  let start = 0, previous = -1
  for (let end = 0; end <= rows.length; end++) {
    if (end < rows.length && !assigned[end]?.id) continue
    const boundary = end < rows.length ? links.indexOf(assigned[end]) : links.length
    if (boundary - previous - 1 === end - start) {
      for (let i = start; i < end; i++) {
        const link = links[previous + 1 + i - start]
        if (!assigned[i] && link?.mode === mode && !taken.has(link.shotId)) assign(i, link)
      }
    }
    previous = boundary
    start = end + 1
  }
  const available = existing.filter(s => !taken.has(s.id))
  const entries = rows.map((row, i) => {
    const link = assigned[i]
    const shot = link && byId.get(link.shotId)
    const protectedShot = shot && (shot.locked || !!locked(shot.id))
    const changed = link ? fields.filter(key => row[key] !== link.row[key]) : []
    const conflict = changed.some(k => shot[k] !== link.row[k] && shot[k] !== row[k])
    let action = 'keep'
    let status = '未变化'
    if (protectedShot) status = '已锁定'
    else if (!shot) {
      status = available.length ? '待匹配' : '新增'
      action = available.length ? 'keep' : 'add'
    } else if (!link.id) {
      status = '首次关联'
      action = 'link'
    } else if (changed.length) {
      status = conflict ? '手改冲突' : '修改'
      if (!conflict && mode === link.mode) action = 'update'
    }
    return { row, shot, link, paired: paired.has(i), changed, status, action, locked: protectedShot }
  })
  for (const link of links) {
    if (taken.has(link.shotId)) continue
    const shot = byId.get(link.shotId)
    const protectedShot = shot.locked || !!locked(shot.id)
    entries.push({ shot, link, status: protectedShot ? '已锁定' : '原文移除',
      action: 'keep', locked: protectedShot, changed: [] })
  }
  return { entries, mode, available: available.filter(s => !s.locked && !locked(s.id)) }
}

export function applySync(project, episode, plan, decisions) {
  const { entries, mode } = plan
  const mapped = new Set()
  const actions = entries.map((entry, i) => {
    const choice = decisions[i] || entry.action
    if (choice.startsWith('map:')) {
      const id = choice.slice(4)
      if (!plan.available.some(s => s.id === id) || mapped.has(id))
        throw Error('同一镜头只能关联一个来源，请重新选择')
      mapped.add(id)
    }
    return choice
  })
  const pending = entries.filter((_, i) => ['update', 'add'].includes(actions[i]))
  const newNames = shotCast(pending.map(e => e.row)).filter(name =>
    !project.assets.some(a => a.type === '角色' && a.name === name))
  const assets = [...project.assets, ...newNames.map(name =>
    ({ id: crypto.randomUUID(), name, type: '角色', description: '', url: '' }))]
  const retained = new Map(episode.shots.map(shot => [shot.id, shot]))
  const scriptLinks = []
  const additions = []
  for (let i = 0; i < entries.length; i++) {
    const { row, shot, link, changed, locked } = entries[i]
    const action = actions[i]
    if (locked && action !== 'keep') throw Error('锁定镜头无法同步')
    if (!row && mapped.has(shot.id)) {
      if (action === 'delete') throw Error('不能删除已重新关联的镜头')
      continue
    }
    if (action === 'keep') {
      if (link?.id) scriptLinks.push(link)
      continue
    }
    if (action === 'delete' && !row) {
      retained.delete(shot.id)
      continue
    }
    let shotId = shot?.id
    if (action.startsWith('map:')) shotId = action.slice(4)
    if (action === 'update' || action === 'add') {
      const [fresh] = createShots([row], assets)
      if (action === 'add') {
        shotId = fresh.id
        additions.push(fresh)
      } else {
        const updated = { ...shot }
        for (const key of changed) updated[key] = row[key]
        updated.assetIds = [...new Set([...(shot.assetIds || []), ...fresh.assetIds])]
        retained.set(shot.id, updated)
      }
    }
    scriptLinks.push({ id: link?.id || crypto.randomUUID(), shotId, row, mode, paired: entries[i].paired })
  }
  // Insert near the next retained source shot, without reordering hand-edited shots.
  const shots = [...retained.values()]
  const fresh = new Map(additions.map(shot => [shot.id, shot]))
  let insert = shots.length
  for (let i = scriptLinks.length - 1; i >= 0; i--) {
    const id = scriptLinks[i].shotId
    if (fresh.has(id)) shots.splice(insert, 0, fresh.get(id))
    else if (retained.has(id)) insert = shots.indexOf(retained.get(id))
  }
  return {
    assets,
    episodes: project.episodes.map(ep => ep.id === episode.id
      ? { ...ep, shots, scriptLinks, syncedScript: episode.script || '' } : ep),
  }
}
