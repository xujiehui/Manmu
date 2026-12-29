const chapter = /^(?:第[\d零〇一二三四五六七八九十百千万两]+[集章回卷]|(?:chapter|episode)\s*\d+)/i
const heading =
  /^(?:#{1,6}\s+|第[\d零〇一二三四五六七八九十百千万两]+场|场景\s*[\d一二三四五六七八九十]*\s*[：:·.、\s]|场次\s*\d+|【.*】$|\d+[-－]\d+[ .、\s]|(?:INT|EXT)\.)/i
const character = /^([\p{L}\p{N}·_]{1,12})(?:[（(]([^）)]{1,20})[）)])?\s*[：:]\s*(.+)$/u
const action = /^(?:画面|场景|动作|环境|音效|描述|镜头\s*\d*)\s*[：:]\s*|^[△▲★]\s*/
const duration = (text) => Math.max(2, Math.min(12, Math.ceil([...text].length / 4.5)))

export function scriptSections(text, chaptersOnly = false) {
  const sections = []
  for (const match of text.matchAll(/^.+$/gm)) {
    const line = match[0].trim()
    const name = line.replace(/^#+\s+/, '')
    if (chapter.test(name) || (!chaptersOnly && heading.test(line))) {
      sections.push({ name, start: match.index, end: match.index + match[0].length })
    }
  }
  if (!sections.length || text.slice(0, sections[0].start).trim()) {
    sections.unshift({ name: '正文', start: 0, end: 0 })
  }
  return sections
}

// Split on semantic boundaries where possible, preserving punctuation and spacing.
function segments(text, limit) {
  const spans = []
  let buffer = ''
  for (const { segment } of new Intl.Segmenter('zh', { granularity: 'sentence' }).segment(text)) {
    if (buffer && buffer.length + segment.length > limit) {
      spans.push(buffer)
      buffer = ''
    }
    buffer += segment
    while (buffer.length > limit) {
      let boundary = Math.max(buffer.lastIndexOf('，', limit - 1), buffer.lastIndexOf(' ', limit - 1)) + 1
      if (boundary < limit * 0.6) boundary = limit
      if (/[\uD800-\uDBFF]/.test(buffer[boundary - 1])) boundary--
      spans.push(buffer.slice(0, boundary))
      buffer = buffer.slice(boundary)
    }
  }
  if (buffer) spans.push(buffer)
  return spans
}

export function splitEpisodes(text, byChapter, seconds = 90) {
  const headings = scriptSections(text, true)
  if (byChapter) {
    return headings.map(({ name, start }, i) => ({
      name,
      script: text.slice(i === 0 ? 0 : start, headings[i + 1]?.start),
    }))
  }
  return segments(text, Math.round(seconds * 4.5))
    .filter((s) => s.trim())
    .map((script) => ({
      name:
        script
          .trim()
          .split(/[。\n]/)[0]
          .slice(0, 14) || '新剧集',
      script,
    }))
}

export function parseScript(text) {
  const shots = []
  const sections = scriptSections(text)
  let index = 0
  for (const line of text.matchAll(/^.+$/gm)) {
    const content = line[0].trim().replace(/\*\*/g, '')
    if (sections[index + 1]?.start === line.index) index++
    const current = sections[index]
    if (!content || line.index < current.end) continue
    const isAction = action.test(content)
    const match = !isAction && content.match(character)
    const speaker = isAction ? '' : match?.[1] || '旁白'
    const body = (match?.[3] || content.replace(action, '')).trim()
    for (const sentence of body.length > 52 ? segments(body, 52) : [body]) {
      if (!sentence.trim()) continue
      const dialogue = isAction ? '' : sentence.trim()
      const isSpeech = speaker && speaker !== '旁白'
      shots.push({
        scene: current.name === '正文' ? '场景 1' : current.name,
        description: isSpeech ? speaker + (match[2] || '说话') + '：' + dialogue : sentence.trim(),
        speaker,
        dialogue,
        motion: '固定',
        duration: dialogue ? duration(dialogue) : 3,
        framing: isSpeech ? '近景' : '全景',
      })
    }
  }
  return shots
}

export function readBoard(text) {
  const rows = JSON.parse(
    text
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, ''),
  )
  if (!Array.isArray(rows) || !rows.length || rows.length > 300) throw Error('分镜数量异常')
  return rows.map((row) => {
    if (typeof row?.description !== 'string' || !row.description.trim()) throw Error('缺少画面描述')
    const dialogue = typeof row.dialogue === 'string' ? row.dialogue : ''
    return {
      scene: (typeof row.scene === 'string' && row.scene) || '场景 1',
      description: row.description,
      dialogue,
      speaker: typeof row.speaker === 'string' ? row.speaker : '',
      duration: Number(row.duration) > 0 && Number(row.duration) <= 30 ? +row.duration : duration(dialogue),
      motion: ['推近', '拉远', '左移', '右移'].includes(row.motion) ? row.motion : '固定',
      framing: ['远景', '全景', '近景', '特写'].includes(row.framing) ? row.framing : '中景',
    }
  })
}

export function shotCast(shots) {
  return [...new Set(shots.map((shot) => shot.speaker).filter((name) => name && name !== '旁白'))]
}

export function createShots(rows, assets) {
  return rows.map((row) => {
    const references = assets.filter(
      (asset) =>
        ['角色', '场景', '道具'].includes(asset.type) &&
        asset.name &&
        (asset.name === row.speaker ||
          row.description.includes(asset.name) ||
          row.scene.includes(asset.name)),
    )
    return {
      ...row,
      id: crypto.randomUUID(),
      assetIds: references.map((a) => a.id),
      volume: 1,
      transition: '无',
      trim: 0,
    }
  })
}

export function versionHistory(episode, label) {
  const versions = episode.scriptHistory || []
  const text = episode.script || ''
  if (!text.trim() || versions[0]?.text === text) return versions
  return [{ label, text, date: Date.now() }, ...versions].slice(0, 10)
}

export function assetVersions(asset) {
  const versions = asset.versions || []
  if (!asset.url || versions.some((v) => v.url === asset.url)) return versions
  return [{ name: '原始版本', url: asset.url, description: asset.description }, ...versions]
}

export function assetUsage(project, asset) {
  const urls = new Set(assetVersions(asset).map((v) => v.url))
  return project.episodes.flatMap((ep) => {
    const uses = ep.shots.filter(
      (shot) =>
        shot.assetIds?.includes(asset.id) ||
        ['image', 'video', 'audio'].some(
          (field) => urls.has(shot[field]) || shot[field + 'Versions']?.some((url) => urls.has(url)),
        ),
    ).length
    const track = !!ep.music && urls.has(ep.music)
    return uses || track ? [{ name: ep.name, uses, track }] : []
  })
}
