import { X, ChevronDown } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { selectAudio } from '@manmu/core/audio'
export function Icon({ icon: I, name, size = 17, active = false, className = '', ...props }) {
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      className={'ico ' + className + (active ? ' active' : '')}
      {...props}
    >
      <I size={size} />
    </button>
  )
}
export function Select({ value, options, onChange, className = '', ...props }) {
  return (
    <span className={'selector ' + className}>
      <select {...props} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        {options.map((v) =>
          Array.isArray(v) ? (
            <option key={v[0]} value={v[0]}>
              {v[1]}
            </option>
          ) : (
            <option key={v}>{v}</option>
          ),
        )}
      </select>
      <ChevronDown size={14} />
    </span>
  )
}
export function Modal({ title, width = 500, close, children, kind = '' }) {
  const ref = useRef()
  useEffect(() => {
    const node = ref.current
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      className={'popup ' + kind}
      ref={ref}
      style={{ width }}
      onCancel={(e) => {
        e.preventDefault()
        close?.()
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current && close) {
          const b = ref.current.getBoundingClientRect()
          if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) close()
        }
      }}
    >
      <div className="popHead">
        <strong>{title}</strong>
        {close && <Icon icon={X} name="关闭" onClick={close} />}
      </div>
      <div className="popBody">{children}</div>
    </dialog>
  )
}
export function Thumb({ shot }) {
  return shot.video ? (
    <video src={shot.video} muted preload="metadata" />
  ) : shot.image ? (
    <img draggable="false" alt="" src={shot.image} />
  ) : null
}
export const fieldKey = (type) => (type.endsWith('speech') ? 'audio' : type)
export function attach(shot, key, url, meta) {
  const versions = [...new Set([url, shot[key], ...(shot[key + 'Versions'] || [])].filter(Boolean))]
  return {
    [key]: url,
    [key + 'Versions']: versions,
    ...(key === 'audio' ? selectAudio(shot, url, meta) : key === 'video' ? { trim: 0 } : {}),
  }
}
