export const duckGain = 0.3

// The focus point is a fraction of the available crop, never outside the source.
function cameraPoint(point, zoom) {
  const bounded = (v, min, max, fallback) => Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback
  return { zoom: bounded(point?.zoom, 1, 3, zoom), x: bounded(point?.x, 0, 1, 0.5), y: bounded(point?.y, 0, 1, 0.5) }
}

export function cameraPath(shot) {
  if (shot.video) return null
  const center = cameraPoint(null, 1), near = cameraPoint(null, 1.14)
  const left = { ...near, x: 0 }, right = { ...near, x: 1 }
  switch (shot.motion) {
    case '推近': return [center, near]
    case '拉远': return [near, center]
    case '左移': return [right, left]
    case '右移': return [left, right]
    case '关键帧': return [cameraPoint(shot.camera?.[0], 1), cameraPoint(shot.camera?.[1], 1.25)]
    default: return null
  }
}

export function cameraAt([from, to], progress) {
  const at = key => from[key] + (to[key] - from[key]) * Math.min(1, Math.max(0, progress))
  return { zoom: at('zoom'), x: at('x'), y: at('y') }
}
export const resolutions = [1440, 1080, 720, 540]
export const targetRates = [3, 8, 16, 24]
export const captionStyles = { classic: '经典白字', gold: '暖金描边', boxed: '深色底板' }
export const captionStyle = style => typeof style === 'string' && Object.hasOwn(captionStyles, style) ? style : 'classic'
export const captionFonts = ['PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Noto Sans SC', 'SimHei']

export function videoSize(ratio, height = 1080) {
  const width = Math.round(height * 16 / 9)
  return ratio === '16:9' ? { width, height }
    : ratio === '1:1' ? { width: height, height } : { width: height, height: width }
}

// Both the timeline and the rendered overlay use the same safe area and line breaks.
export function paintCaption(ctx, text, style, font = captionFonts.map(name => '"' + name + '"').join(',') + ',sans-serif') {
  const { width, height } = ctx.canvas
  ctx.clearRect(0, 0, width, height)
  text = text.trim().replace(/\s+/g, ' ')
  if (!text) return
  let size = Math.round(Math.min(width, height) * 0.052)
  const lines = []
  if (text.length > 600) throw new Error('字幕过长，请拆分镜头')
  for (; size >= Math.min(width, height) * 0.03; size -= 2) {
    ctx.font = 'bold ' + size + 'px ' + font
    lines.length = 0
    let line = ''
    for (const character of text) {
      if (ctx.measureText(line + character).width > width * 0.85) {
        lines.push(line)
        if (lines.length === 5) break
        line = ''
      }
      line += character
    }
    lines.push(line)
    if (lines.length <= 4) break
  }
  if (lines.length > 4) throw new Error('字幕超过画面安全区，请拆分镜头或关闭字幕烧录')
  ctx.textAlign = 'center'
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(3, size * 0.12)
  ctx.strokeStyle = '#000000e6'
  if (style === 'boxed') {
    const box = Math.max(...lines.map(line => ctx.measureText(line).width)) + size
    ctx.fillStyle = '#101216d9'
    ctx.fillRect((width - box) / 2, height * 0.87 - (lines.length * 1.4 - 0.25) * size,
      box, (lines.length * 1.4 + 0.2) * size)
  }
  ctx.fillStyle = style === 'gold' ? '#ffdc78' : '#fff'
  lines.forEach((line, index) => {
    const y = height * 0.87 - (lines.length - index - 1) * size * 1.4
    if (style !== 'boxed') ctx.strokeText(line, width / 2, y)
    ctx.fillText(line, width / 2, y)
  })
}
