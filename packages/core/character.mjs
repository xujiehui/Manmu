const selected = (sheet, collection, id) => sheet?.[collection]?.find(entry => entry.id === sheet[id])

// Freeze only the active look for each shot, not the full wardrobe or the asset's history.
export function pinAsset(asset) {
  const { name, url = '', description = '', voice = '', character } = asset
  const ref = { name, url, description }
  if (asset.type === '角色') {
    const expression = selected(character, 'expressions', 'expressionId')
    const outfit = selected(character, 'outfits', 'outfitId')
    ref.voice = voice
    ref.character = character ? {
      ...character, expressions: expression ? [expression] : [], outfits: outfit ? [outfit] : [],
    } : null
  }
  return ref
}

export function boundAsset(asset, shot) {
  const binding = shot.bindings?.[asset.id]
  if (!binding) return asset
  // Old pins predate character sheets: never leak newly added defaults into their prompts.
  return { ...asset, url: '', description: '', character: null, voice: '', ...binding }
}

export function promptDescription(asset) {
  const c = asset.character
  if (!c) return asset.description || ''
  const expression = selected(c, 'expressions', 'expressionId')
  const outfit = selected(c, 'outfits', 'outfitId')
  return [asset.description, c.age && '年龄：' + c.age, c.personality && '性格：' + c.personality,
    expression && '表情：' + expression.name, outfit && '服装：' + outfit.name].filter(Boolean).join('，')
}

export function referenceImages(assets) {
  const sheets = assets.map(a => a.character).filter(Boolean)
  // Preserve the primary reference for every asset before adding extra viewpoints.
  return [...new Set([
    ...assets.map(a => a.url || a.character?.front),
    ...sheets.flatMap(c => [selected(c, 'expressions', 'expressionId')?.url, selected(c, 'outfits', 'outfitId')?.url]),
    ...sheets.flatMap(c => [c.front, c.side, c.back]),
  ].filter(Boolean))].slice(0, 5)
}

export function shotReferenceKey(project, shot) {
  const assets = project.assets.filter(a => shot.assetIds?.includes(a.id)).map(a => boundAsset(a, shot))
  const content = JSON.stringify([assets.map(a => [a.id, a.name, promptDescription(a)]), referenceImages(assets)])
  let hash = 2166136261
  for (let i = 0; i < content.length; i++) hash = Math.imul(hash ^ content.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(36) + '-' + content.length.toString(36)
}

export function referenceChanged(project, shot) {
  return !!(shot.image && shot.image === shot.referenceImage && shot.imageReferenceKey &&
    shot.imageReferenceKey !== shotReferenceKey(project, shot))
}
