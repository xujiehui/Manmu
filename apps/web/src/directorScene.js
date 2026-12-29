export const framingOptions = ['远景', '全景', '中景', '近景', '特写']
export const motionOptions = ['固定', '推近', '拉远', '左移', '右移']

export function directorScenes(episode, remoteLock) {
  const scenes = []
  for (const [index, shot] of episode.shots.entries()) {
    const name = shot.scene || '未分场'
    let scene = scenes.at(-1)
    if (!scene || scene.name !== name || scene.rows.length === 12) {
      scene = { name, id: shot.id, rows: [] }
      scenes.push(scene)
    }
    scene.rows.push({ shot, number: index + 1, locked: !!(shot.locked || remoteLock?.(shot.id)) })
  }
  return scenes
}

export function directorPrompt(scene, memory, note) {
  const shots = scene.rows.filter(row => !row.locked).map(({ shot, number }) => ({
    number, description: shot.description?.slice(0, 1000), dialogue: shot.dialogue?.slice(0, 600),
    speaker: shot.speaker, motion: shot.motion, framing: shot.framing, duration: shot.duration,
  }))
  if (!shots.length) throw Error('本场没有可调整的镜头')
  return [
    '为以下场景提供两套不同的分镜方案。A 侧重叙事连贯，B 强化视觉张力。保留剧情、人物、台词和镜号。',
    '只返回 JSON：{"proposals":[{"name":"方案名","shots":[{"number":1,"description":"画面","framing":"中景","motion":"固定","duration":4}]}]}。',
    'proposals 恰好两项，每项包含输入中所有镜头各一次，不增加镜头。description 不超过 500 字。',
    'framing 限 ' + framingOptions.join('/') + '，motion 限 ' + motionOptions.join('/') + '，duration 为 0.5 到 300 秒的数字。',
    JSON.stringify({ scene: scene.name, memory, note, shots }),
  ].join('\n')
}

function fields(value) {
  const { description, framing, motion, duration } = value || {}
  if (typeof description !== 'string' || !description.trim() || description.length > 500 ||
      !framingOptions.includes(framing) || !motionOptions.includes(motion) ||
      !Number.isFinite(duration) || duration < 0.5 || duration > 300) throw Error('分镜描述或镜头参数无效')
  return { description: description.trim(), framing, motion, duration }
}

export function parseDirector(text, scene) {
  let result
  try { result = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) }
  catch { throw Error('模型未返回有效的分镜 JSON') }
  const rows = scene.rows.filter(row => !row.locked)
  if (!Array.isArray(result?.proposals) || result.proposals.length !== 2) throw Error('未收到两套分镜方案')
  const proposals = result.proposals.map(({ name, shots }) => {
    if (!Array.isArray(shots) || shots.length !== rows.length) throw Error('方案中的镜头数量不符')
    return {
      name: typeof name === 'string' ? name.slice(0, 60) : '',
      // Bind by the original number; never accept model-provided project IDs, media or checkboxes.
      edits: rows.map(row => {
        const entry = shots.find(item => item?.number === row.number)
        if (!entry) throw Error('方案中的镜号与场景不符')
        return { ...row, checked: false, values: fields(entry) }
      }),
    }
  })
  if (JSON.stringify(proposals[0].edits) === JSON.stringify(proposals[1].edits)) throw Error('两套分镜方案内容相同')
  return proposals
}

export function directorChanges(project, episodeId, edits, locked) {
  const episode = project.episodes.find(e => e.id === episodeId)
  const updates = new Map()
  for (const { shot, number, values, checked } of edits) {
    if (!checked) continue
    const current = episode?.shots[number - 1]
    if (!current || current.id !== shot.id || JSON.stringify(current) !== JSON.stringify(shot))
      throw Error('分镜已更新，方案已失效')
    if (current.locked || locked(current.id)) throw Error('镜头已锁定，请取消勾选后再应用')
    const next = fields({ ...values, duration: Number(values.duration) })
    if (Object.keys(next).some(k => next[k] !== current[k])) updates.set(current.id, next)
  }
  if (!updates.size) throw Error('没有可应用的更改')
  return project.episodes.map(ep => ep !== episode ? ep : {
    ...ep, shots: ep.shots.map(shot => updates.has(shot.id) ? { ...shot, ...updates.get(shot.id) } : shot),
  })
}
