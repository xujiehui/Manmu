import { useEffect, useMemo, useRef, useState } from 'react'
import { Brush, Eraser, FlipHorizontal2, ImagePlus, Redo2, RotateCcw, Save, Sparkles, Undo2, Upload } from 'lucide-react'
import { costs, supportsMask } from '@manmu/core'
import { Icon, Modal, Select, attach } from './common'
import { routeInfo, RouteSelect, useRoute } from './Routes'
import './retouch.css'

const photo = async url => {
  const image = new Image()
  image.src = url
  await image.decode()
  return image
}

function paint(ctx, stroke) {
  const { width: w, height: h } = ctx.canvas
  const radius = Math.min(w, h) * stroke.size / 200
  const [first, ...points] = stroke.points
  ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over'
  ctx.beginPath()
  if (!points.length) {
    ctx.arc(first.x * w, first.y * h, radius, 0, Math.PI * 2)
    ctx.fill()
  } else {
    ctx.lineCap = ctx.lineJoin = 'round'
    ctx.lineWidth = radius * 2
    ctx.moveTo(first.x * w, first.y * h)
    for (const p of points) ctx.lineTo(p.x * w, p.y * h)
    ctx.stroke()
  }
}

function renderMask(canvas, source, strokes, invert) {
  canvas.width = source.width
  canvas.height = source.height
  const ctx = canvas.getContext('2d')
  for (const stroke of strokes) paint(ctx, stroke)
  if (!invert) {
    ctx.globalCompositeOperation = 'source-out'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  let selected = false, kept = false
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] === 0) selected = true
    if (pixels[i] === 255) kept = true
    if (selected && kept) return
  }
  throw Error('重绘需要同时包含选区和保留区域')
}

// Replay normalized brush paths at export resolution; the comparison split is preview-only.
function render(canvas, source, layer, color, strokes, invert, scale, compare = 0) {
  const w = Math.round(source.width * scale), h = Math.round(source.height * scale)
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')
  ctx.globalCompositeOperation = 'source-over'
  ctx.clearRect(0, 0, w, h)
  ctx.imageSmoothingQuality = 'high'
  for (const stroke of strokes) paint(ctx, stroke)
  ctx.globalCompositeOperation = invert ? 'source-out' : 'source-in'
  if (layer) {
    const zoom = Math.max(w / layer.width, h / layer.height)
    const dw = layer.width * zoom, dh = layer.height * zoom
    ctx.drawImage(layer, (w - dw) / 2, (h - dh) / 2, dw, dh)
  } else {
    ctx.fillStyle = color
    ctx.fillRect(0, 0, w, h)
  }
  ctx.globalCompositeOperation = 'destination-over'
  ctx.drawImage(source, 0, 0, w, h)
  if (compare) {
    ctx.globalCompositeOperation = 'source-over'
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, w * compare / 100, h)
    ctx.clip()
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(source, 0, 0, w, h)
    ctx.restore()
    if (compare < 100) {
      ctx.fillStyle = 'white'
      ctx.fillRect(w * compare / 100, 0, Math.max(2, w / 500), h)
    }
  }
}

export default function Retouch({ t, shot, close }) {
  const [base] = useState({ id: shot.id, episode: t.episode.id, image: shot.image })
  const [source, load] = useState(null)
  const [layer, replace] = useState(null)
  const [replacement, choose] = useState('')
  const [color, fill] = useState('#62e6bd')
  const [erase, setErase] = useState(false)
  const [size, setSize] = useState(8)
  const [compare, setCompare] = useState(0)
  const [invert, setInvert] = useState(false)
  const [scale, setScale] = useState(1)
  const [ai, setAI] = useState(false)
  const [prompt, describe] = useState('')
  const route = useRoute(t, 'image', base.id)
  const info = routeInfo(t, 'image', route.value)
  const supported = supportsMask(route.value.profileId, route.value.model, info.profile)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [strokes, draw] = useState([])
  const canGenerate = supported && info.available && prompt.trim() && strokes.some(s => !s.erase)
  const [future, redo] = useState([])
  const canvas = useRef(), file = useRef(), pending = useRef()
  const images = useMemo(() => t.project.assets.filter(a => a.url && !['视频','音频'].includes(a.type)), [t.project.assets])
  const stale = shot.id !== base.id || t.episode.id !== base.episode || shot.image !== base.image
  const dirty = strokes.length > 0 || scale !== 1 || invert || !!prompt.trim()
  const disabled = busy || stale || !source || t.readOnly || shot.locked || !!t.remoteLock(shot.id)
  const fits = factor => source && Math.max(source.width, source.height) * factor <= 8192 &&
    source.width * source.height * factor * factor <= 16777216
  const exit = () => { if (!busy && (!dirty || confirm('放弃本次精修？'))) close() }
  useEffect(() => {
    let active = true
    photo(base.image).then(image => { if (active) load(image) }).catch(() => fail('无法加载原图'))
    return () => { active = false }
  }, [base])
  useEffect(() => {
    if (!source) return
    const frame = requestAnimationFrame(() => {
      render(canvas.current, source, ai ? null : layer, ai ? '#62e6bd99' : color, strokes, invert,
        Math.min(1, 1600 / Math.max(source.width, source.height)), compare)
    })
    return () => cancelAnimationFrame(frame)
  }, [source, layer, color, strokes, invert, compare, ai])
  async function setLayer(value, upload) {
    wait(true)
    fail('')
    const url = upload ? URL.createObjectURL(upload) : value
    try {
      replace(url ? await photo(url) : null)
      choose(value)
      setCompare(0)
    } catch { fail('无法读取替换图片') }
    finally {
      if (upload) URL.revokeObjectURL(url)
      wait(false)
    }
  }
  function stroke(e, begin) {
    if (disabled || !e.isPrimary || (begin && e.button !== 0)) return
    if (begin) {
      canvas.current.setPointerCapture(e.pointerId)
      redo([])
      setCompare(0)
      pending.current = { erase, size, points: [] }
    } else if (!pending.current) return
    const rect = canvas.current.getBoundingClientRect()
    const path = pending.current
    path.points.push({ x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height })
    draw(previous => [...(begin ? previous : previous.slice(0, -1)), path])
  }
  const saveDisabled = disabled || !fits(ai ? 1 : scale) ||
    (ai ? !canGenerate : !strokes.length && scale === 1 && !invert)
  async function save() {
    if (saveDisabled) return
    wait(true)
    fail('')
    try {
      const output = document.createElement('canvas')
      if (ai) renderMask(output, source, strokes, invert)
      else render(output, source, layer, color, strokes, invert, scale)
      const blob = await new Promise(resolve => output.toBlob(resolve, 'image/png'))
      if (!blob) throw Error('精修图片编码失败，请降低放大倍率')
      let url
      if (ai) {
        if (blob.size >= 4 * 1024 * 1024) throw Error('蒙版过大，请简化选区')
        const input = { prompt: prompt.trim(), reference: base.image, ratio: t.project.ratio }
        const approved = t.authorize('image', 1, route.value, [input])
        input.mask = await t.upload(blob)
        const result = await t.generate({ type: 'image', input, label: '局部重绘', shotId: base.id }, approved)
        url = result.url
        if (!url) throw Error('模型未返回重绘图片')
      } else url = await t.upload(blob)
      const episode = t.currentProject().episodes.find(ep => ep.id === base.episode)
      const current = episode?.shots.find(s => s.id === base.id)
      if (!current || current.image !== base.image || current.locked || t.remoteLock(base.id))
        throw Error('原镜头已变化，未替换画面')
      t.change(base.id, s => ({
        ...attach(s, 'image', url),
        ...(s.referenceImage === base.image && { referenceImage: url }),
      }), base.episode)
      close()
      t.notify('精修画面已应用，原图已保留')
    } catch (err) { if (err.message !== '已取消生成') fail(err.message) }
    finally { wait(false) }
  }
  return (
    <Modal title="画面精修" width={980} close={busy ? null : exit} kind="retouch-dialog">
      <div className="rt-editor">
        <div className="rt-view">
          <canvas aria-label="精修画面" ref={canvas}
            onPointerDown={e => stroke(e, true)} onPointerMove={e => stroke(e, false)}
            onLostPointerCapture={() => { pending.current = null }} />
        </div>
        <fieldset disabled={disabled} className="rt-side">
          <div className="rt-mode">
            <button aria-pressed={!ai} onClick={() => { setAI(false); fail(''); setCompare(0) }}>本地填充</button>
            <button aria-pressed={ai} onClick={() => { setAI(true); fail(''); setCompare(0) }}>
              <Sparkles size={14} />AI 重绘
            </button>
          </div>
          <div className="row">
            <Icon icon={Brush} name="画笔" active={!erase} onClick={() => setErase(false)} />
            <Icon icon={Eraser} name="橡皮" active={erase} onClick={() => setErase(true)} />
            <span className="spacer" />
            <Icon icon={Undo2} name="撤销笔画" disabled={!strokes.length}
              onClick={() => { redo([...future, strokes.at(-1)]); draw(strokes.slice(0, -1)) }} />
            <Icon icon={Redo2} name="重做笔画" disabled={!future.length}
              onClick={() => { draw([...strokes, future.at(-1)]); redo(future.slice(0, -1)) }} />
            <Icon icon={RotateCcw} name="清空选区" onClick={() => { draw([]); redo([]); setInvert(false) }} />
          </div>
          <label>笔刷大小 · {size}%
            <input type="range" min="1" max="50" value={size} onChange={e => setSize(+e.target.value)} />
          </label>
          <label className="row"><input type="checkbox" checked={invert}
            onChange={e => setInvert(e.target.checked)} />反选区域</label>
          {ai ? <>
            <label>重绘描述
              <textarea aria-label="重绘描述" placeholder="选区内的内容、颜色与细节" rows={4}
                maxLength={4000} value={prompt} onChange={e => describe(e.target.value)} />
            </label>
            <RouteSelect {...route.props} temporary={false} />
            {!supported ? <small className="warn">该模型未启用蒙版重绘</small>
              : !info.available ? <small className="warn">当前服务或计费方式不可用</small>
              : <small>原图、蒙版和描述 · {route.value.source === 'personal'
                ? '服务商计费' : costs.image + ' 点平台额度'}</small>}
          </> : <>
          <div className="row">
            <Select aria-label="填充素材" value={replacement} onChange={v => setLayer(v)}
              options={[['', '纯色填充'], ...images.map(a => [a.url, a.name]),
                ...(replacement === 'upload' ? [['upload','本地图片']] : [])]} />
            {layer ? <ImagePlus size={18} /> :
              <input type="color" aria-label="填充颜色" value={color} onChange={e => fill(e.target.value)} />}
          </div>
          <input type="file" hidden ref={file} accept="image/png,image/jpeg,image/webp"
            onChange={e => {
              const selected = e.target.files[0]
              e.target.value = ''
              if (selected) setLayer('upload', selected)
            }} />
          <button className="btn" onClick={() => file.current.click()}><Upload size={15} />上传替换图</button>
          <label>输出尺寸
            <Select aria-label="放大倍率" value={String(scale)} onChange={v => setScale(+v)}
              options={(fits(2) ? [1,2] : [1]).map(n =>
                [String(n), n + 'x · ' + (source?.width || 0) * n + ' × ' + (source?.height || 0) * n])} />
          </label>
          </>}
        </fieldset>
      </div>
      <div className="row rt-compare"><FlipHorizontal2 size={16} />原图
        <input type="range" aria-label="原图对照" min="0" max="100" value={compare}
          onChange={e => setCompare(+e.target.value)} />{ai ? '选区' : '精修'}
      </div>
      {(error || stale || (source && !fits(ai ? 1 : scale))) && <small role="alert" className="danger">
        {stale ? '原镜头已变化，请重新打开' : error || '原图尺寸超出本地精修上限'}
      </small>}
      <button className="primary" disabled={saveDisabled} onClick={save}>
        {ai ? <Sparkles size={16} /> : <Save size={16} />}{busy ? '处理中' : ai ? '重绘为新版本' : '保存为新版本'}
      </button>
    </Modal>
  )
}
