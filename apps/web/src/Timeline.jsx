import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  Captions,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  FileMusic,
  Film,
  Focus,
  ImageOff,
  LockKeyhole,
  Maximize,
  Minimize,
  Minus,
  Music2,
  Pause,
  Play,
  Plus,
  Repeat1,
  Scissors,
  SkipBack,
  SkipForward,
  Trash2,
  TriangleAlert,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { pad, stamp, uid } from './data'
import { cameraAt, cameraPath, captionStyle, captionStyles, duckGain, paintCaption, videoSize } from '@manmu/core/post'
import {
  audioBounds,
  audioOverflows,
  audioStatus,
  projectVoice,
  splitShot,
  splitBlocker,
  fitAudio,
  trimAudio,
} from '@manmu/core/audio'
import './timeline.css'

const clamp = (v, min, max) => Math.max(min, Math.min(v, max))
const tenth = (value) => Math.round(value * 10) / 10
const tracks = { visual: '画面', dialogue: '字幕', audio: '配音' }

function Action({ title, icon: Icon, onClick, active, disabled, size = 16, ...props }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      disabled={disabled}
      className={'tl-action' + (active ? ' tl-on' : '')}
      {...props}
    >
      <Icon size={size} />
    </button>
  )
}

function Numeric({ label, value, onChange, min = 0, max = 300 }) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  return (
    <label>
      <span>{label}</span>
      <div className="tl-value">
        <input
          type="number"
          min={min}
          max={max}
          step={0.1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          onBlur={() => {
            const seconds = draft === '' ? value : clamp(tenth(Number(draft)), min, max)
            setDraft(String(seconds))
            if (seconds !== value) onChange(seconds)
          }}
        />
        <span>秒</span>
      </div>
    </label>
  )
}

function Volume({ label, value, onChange }) {
  return (
    <label className="tl-volume">
      <span>{label}</span>
      <input
        type="range"
        min="0"
        max="100"
        value={Math.round(value * 100)}
        onChange={(e) => onChange(+e.target.value / 100)}
      />
      <span>{Math.round(value * 100)}%</span>
    </label>
  )
}

function motionStyle(shot, progress) {
  const path = cameraPath(shot)
  if (!path) return {}
  const { zoom, x, y } = cameraAt(path, progress)
  const shift = focus => (0.5 - focus) * (zoom - 1) * 100 + '%'
  return { transform: 'translate(' + shift(x) + ', ' + shift(y) + ') scale(' + zoom + ')' }
}

function CameraControls({ shot, update, jump }) {
  const [index, setIndex] = useState(0)
  const path = cameraPath(shot)
  function change(key, value) {
    jump(index)
    update({ camera: path.map((p, i) => i === index ? { ...p, [key]: value / 100 } : p) })
  }
  return <div className="tl-camera">
    <div className="tl-pair">
      {['起始帧', '结束帧'].map((label, i) => <button type="button" key={label} aria-pressed={index === i}
        onClick={() => { setIndex(i); jump(i) }}>{label}</button>)}
    </div>
    {Object.entries({ zoom: '缩放', x: '水平', y: '垂直' }).map(([key, label]) => {
      const value = Math.round(path[index][key] * 100)
      return <label className="tl-volume" key={key}>
        <span>{label}</span>
        <input type="range" aria-label={'关键帧' + label} min={key === 'zoom' ? 100 : 0}
          max={key === 'zoom' ? 300 : 100} value={value} onChange={e => change(key, +e.target.value)} />
        <span>{value}%</span>
      </label>
    })}
  </div>
}

// A single playhead drives all tracks. Seek on user input, otherwise let media play naturally.
function SyncedMedia({ video, url, cursor, playing, muted, volume = 1, loop, onBlocked, onDuration }) {
  const ref = useRef(null)
  const sync = () => {
    const el = ref.current
    if (!el?.readyState) return
    el.volume = volume
    const position = loop && el.duration ? cursor % el.duration : Math.min(cursor, el.duration || cursor)
    if (Math.abs(el.currentTime - position) > (playing ? 0.16 : 0.02)) el.currentTime = position
    if (!playing) el.pause()
    else if (el.paused && position < el.duration && !el.error && !el.dataset.blocked) {
      el.play().catch((error) => {
        if (error.name === 'NotAllowedError') {
          el.dataset.blocked = 'true'
          onBlocked()
        }
      })
    }
  }
  useEffect(() => {
    if (!playing) delete ref.current.dataset.blocked
    sync()
  }, [cursor, playing, volume, url])
  const Tag = video ? 'video' : 'audio'
  return (
    <Tag
      ref={ref}
      src={url}
      muted={video || muted}
      preload="auto"
      loop={loop}
      playsInline
      onLoadedMetadata={e => {
        onDuration?.(e.currentTarget.duration)
        sync()
      }}
    />
  )
}

function Caption({ ratio, text, style }) {
  const ref = useRef(null)
  const [warning, warn] = useState('')
  useEffect(() => {
    try {
      paintCaption(ref.current.getContext('2d'), text, style)
      warn('')
    } catch (err) {
      warn(err.message)
    }
  }, [ratio, text, style])
  return <>
    <canvas className="tl-sub" {...videoSize(ratio)} ref={ref} aria-label={text}>{text}</canvas>
    {warning && <span className="tl-sub-warning" role="alert">{warning}</span>}
  </>
}

function Director({ studio, item, time, seek, playing, toggle, muted, mute, loop, repeat, total, preview,
  expanded, expand }) {
  const { episode, project } = studio
  const { shot, index, start, end } = item
  const local = clamp(time - start, 0, shot.duration)
  const opacity = shot.transition === '淡入淡出' ? Math.min(1, local / 0.3, (end - time) / 0.3) : 1
  const [voice, setVoice] = useState(null)
  const range = audioBounds(shot, voice?.url === shot.audio ? voice?.duration : undefined)
  const duck = episode.musicDuck === true && shot.audio && (shot.volume ?? 1) > 0 && local < range.duration
  const [w, h] = project.ratio.split(':').map(Number)
  const media = { playing, muted, onBlocked: () => playing && toggle() }
  const [captions, setCaptions] = useState(true)
  const [noVoice, setNoVoice] = useState(false)
  useEffect(() => {
    if (!studio.rehearsalVoice || !playing || muted || shot.audio || !shot.dialogue?.trim()) return
    const speech = window.speechSynthesis
    const speak = () => {
      const voice = speech.getVoices().find(v => v.localService && /^(zh|cmn)/i.test(v.lang))
      setNoVoice(!voice)
      if (!voice) return
      speech.removeEventListener('voiceschanged', speak)
      const line = new SpeechSynthesisUtterance(shot.dialogue)
      line.voice = voice
      line.rate = shot.speed || 1
      speech.speak(line)
    }
    speech.addEventListener('voiceschanged', speak)
    speak()
    return () => {
      speech.removeEventListener('voiceschanged', speak)
      speech.cancel()
    }
  }, [playing, muted, studio.rehearsalVoice, shot.id, shot.audio, shot.dialogue, shot.speed])
  return (
    <div className="tl-director">
      {studio.rehearsalVoice && noVoice && <small className="warn">未找到本机中文试读音色</small>}
      <div className="tl-screen">
        <div
          className="tl-frame"
          aria-label={project.ratio + ' 监看画面'}
          style={{ aspectRatio: w + '/' + h, width: 'min(100cqw,' + (100 * w) / h + 'cqh)' }}
        >
          <div className="tl-picture" style={{ ...motionStyle(shot, local / shot.duration), opacity }}>
            {shot.video ? (
              <SyncedMedia
                {...media}
                key={shot.id}
                video
                cursor={(shot.trim || 0) + local}
                url={shot.video}
              />
            ) : shot.image ? (
              <img src={shot.image} alt={shot.description} draggable={false} />
            ) : (
              <div className="tl-missing">
                <ImageOff size={28} />
                {shot.description || '暂无画面'}
              </div>
            )}
          </div>
          {captions && shot.dialogue && <Caption ratio={project.ratio} text={shot.dialogue} style={episode.captionStyle} />}
          {shot.audio && (
            <SyncedMedia
              {...media}
              key={shot.id + ':voice'}
              cursor={range.from + local}
              playing={playing && local < range.duration}
              url={shot.audio}
              onDuration={duration => setVoice({ url: shot.audio, duration })}
              volume={shot.volume ?? 1}
            />
          )}
          {episode.music && (
            <SyncedMedia
              {...media}
              cursor={time}
              url={episode.music}
              volume={(episode.musicVolume ?? 0.2) * (duck ? duckGain : 1)}
              loop
            />
          )}
        </div>
      </div>
      {(preview || expanded) && (
        <input
          className="tl-scrub"
          aria-label="预览进度"
          type="range"
          min={0}
          max={total}
          step={0.01}
          value={time}
          aria-valuetext={stamp(time)}
          onChange={(e) => seek(+e.target.value)}
        />
      )}
      <div className="tl-transport">
        <div className="tl-meta">
          <time>
            <b>{stamp(time)}</b>
            <span>{stamp(total)}</span>
          </time>
          <span className="tl-ratio">{project.ratio}</span>
        </div>
        <div className="tl-playback">
          <Action
            title="上一镜"
            icon={SkipBack}
            disabled={!index && !local}
            onClick={() => seek(index ? start - episode.shots[index - 1].duration : 0)}
          />
          <Action
            title={playing ? '暂停' : '播放'}
            icon={playing ? Pause : Play}
            onClick={toggle}
            size={20}
          />
          <Action
            title="下一镜"
            icon={SkipForward}
            disabled={index >= episode.shots.length - 1}
            onClick={() => seek(end)}
          />
        </div>
        <div className="tl-options">
          <Action title="单镜循环" icon={Repeat1} active={loop} onClick={repeat} />
          <Action title="预览字幕" icon={Captions} active={captions} onClick={() => setCaptions(!captions)} />
          <Action title={muted ? '取消静音' : '预览静音'} icon={muted ? VolumeX : Volume2} onClick={mute} />
          {!preview && (
            <Action
              title={expanded ? '恢复剪辑布局' : '放大监看'}
              icon={expanded ? Minimize : Maximize}
              onClick={expand}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function VoiceControls({ shot, update, length, issue }) {
  const range = audioBounds(shot, length ?? Infinity)
  const overflow = length && audioOverflows(range.duration, shot.duration)
  return (
    <>
      <Volume label="配音" value={shot.volume ?? 1} onChange={(volume) => update({ volume })} />
      {issue && (
        <small className={'tl-notice ' + (overflow ? 'danger' : 'warn')}>
          <TriangleAlert size={14} />
          {issue}
        </small>
      )}
      {length && Number.isFinite(range.duration) ? (
        <small className={overflow ? 'warn' : 'muted'}>
          配音区间 {range.from.toFixed(2)} 至 {range.to.toFixed(2)} 秒
          {overflow ? '，超出镜头 ' + (range.duration - shot.duration).toFixed(2) + ' 秒' : ''}
        </small>
      ) : null}
      {overflow ? <div className="row wrap">
        <button type="button" className="textBtn" disabled={range.duration > 300}
          onClick={() => update(fitAudio(shot, length))}>延长镜头</button>
        <button type="button" className="textBtn" onClick={() => {
          if (confirm('裁去当前配音超出镜头的部分？原始文件会保留。')) update(trimAudio(shot, length))
        }}><Scissors size={14}/>裁剪配音</button>
      </div> : null}
    </>
  )
}

function ShotControls({ studio, item, locked, upload, loading, audioLength, issue, jump }) {
  const { change, episode, patchEpisode, readOnly, go } = studio
  const { shot, index } = item
  const update = (fields) => !locked && change(shot.id, fields)
  return (
    <div className="tl-inspector">
      <div className="tl-head">
        <Film size={16} /> 镜头 {pad(index + 1)}
        <button type="button" onClick={() => go('board', shot.id)}>
          分镜 <ChevronRight size={14} />
        </button>
      </div>
      {locked && (
        <div className="tl-notice tl-locked">
          <LockKeyhole size={14} />
          {lockReason(studio, shot)}
        </div>
      )}
      <fieldset key={shot.id} disabled={locked}>
        <div className="tl-pair">
          <Numeric
            label="镜头时长"
            value={shot.duration}
            min={0.2}
            onChange={(duration) => update({ duration })}
          />
          {shot.video ? (
            <Numeric
              label="视频入点"
              value={shot.trim || 0}
              max={3600}
              onChange={(trim) => update({ trim })}
            />
          ) : (
            <label>
              运镜
              <select value={shot.motion} onChange={(e) => update({ motion: e.target.value })}>
                {['固定', '推近', '拉远', '左移', '右移', '关键帧'].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
          )}
        </div>
        {!shot.video && shot.motion === '关键帧' && <CameraControls {...{shot, update, jump}} />}
        <label>
          转场
          <select value={shot.transition || '无'} onChange={(e) => update({ transition: e.target.value })}>
            <option>无</option>
            <option>淡入淡出</option>
          </select>
        </label>
        <label>
          字幕 · {shot.speaker || '旁白'}
          <textarea
            rows={2}
            placeholder="暂无字幕"
            value={shot.dialogue || ''}
            onChange={(e) => update({ dialogue: e.target.value })}
          />
        </label>
        {shot.audio && (
          <VoiceControls key={shot.audio} shot={shot} update={update} length={audioLength} issue={issue} />
        )}
      </fieldset>
      <fieldset disabled={readOnly}>
        <label>
          本集字幕样式
          <select value={captionStyle(episode.captionStyle)} onChange={e => patchEpisode({ captionStyle: e.target.value })}>
            {Object.entries(captionStyles).map(([style, name]) => <option key={style} value={style}>{name}</option>)}
          </select>
        </label>
      </fieldset>
      <div className="tl-head">
        <Music2 size={16} /> 背景音乐
        <button type="button" disabled={readOnly || loading} onClick={upload}>
          <Upload size={14} />
          {loading ? '上传中' : episode.music ? '替换' : '导入'}
        </button>
      </div>
      {episode.music && (
        <fieldset disabled={readOnly}>
          <div className="tl-filename">
            <FileMusic size={15} />
            <span>{episode.musicName || '背景音乐'}</span>
            <Action
              title="移除背景音乐"
              icon={Trash2}
              onClick={() => patchEpisode({ music: '', musicName: '' })}
            />
          </div>
          <Volume
            label="音量"
            value={episode.musicVolume ?? 0.2}
            onChange={(musicVolume) => patchEpisode({ musicVolume })}
          />
          <label className="tl-duck">
            <input type="checkbox" checked={episode.musicDuck === true}
              onChange={e => patchEpisode({ musicDuck: e.target.checked })} />
            配乐自动避让人声
          </label>
        </fieldset>
      )}
    </div>
  )
}

function lockReason(studio, shot) {
  if (shot.locked) return '镜头已锁定'
  const other = studio.remoteLock(shot.id)
  if (other) return other.username + ' 正在编辑此镜头'
  return studio.readOnly ? '只读' : ''
}

function audioIssue(project, shot, length) {
  if (!shot.audio) return ''
  if (length === 0) return '无法读取配音'
  if (length && audioOverflows(audioBounds(shot, length).duration, shot.duration)) return '配音超长'
  const status = audioStatus(shot, projectVoice(project, shot))
  return status === 'stale' ? '台词或配音设置已修改' : status === 'unverified' ? '录音待核对' : ''
}

function Sequence({ studio, items, item, time, seek, total, upload, isLocked, pause, audioLength,
  issues, expanded, setVisibleAudio }) {
  const { episode, readOnly, patchEpisode, go } = studio
  const [zoom, setZoom] = useState(42)
  const [drop, setDrop] = useState(-1)
  const scroll = useRef(null)
  const ruler = useRef(null)
  const dragging = useRef(null)
  const { shot, index, start } = item
  const x = time * zoom
  const edit = !isLocked(shot)
  const offset = tenth(time - start)
  const step = [0.5, 1, 2, 5, 10, 20].find((s) => s * zoom >= 72)
  // Probe only visible takes. A long episode may contain hundreds of separate files.
  useEffect(() => {
    const visible = new Set()
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) visible.add(target)
        else visible.delete(target)
      }
      setVisibleAudio([...visible].map((el) => el.dataset.audio))
    }, { root: scroll.current })
    scroll.current.querySelectorAll('[data-audio]').forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [items, setVisibleAudio])
  useEffect(() => {
    if (expanded) return
    const wrap = scroll.current
    if (x < wrap.scrollLeft || x > wrap.scrollLeft + wrap.clientWidth - 24)
      wrap.scrollLeft = x - wrap.clientWidth / 3
  }, [x, expanded])
  function commit(shots, id) {
    pause()
    patchEpisode({ shots })
    go('cut', id)
  }
  function move(from, to) {
    const shots = [...episode.shots]
    if (!shots[from] || !shots[to] || isLocked(shots[from]) || isLocked(shots[to]) || from === to) return
    const [moving] = shots.splice(from, 1)
    shots.splice(to, 0, moving)
    commit(shots, moving.id)
  }
  function split() {
    const blocker = splitBlocker(shot, audioLength)
    if (blocker) {
      pause()
      studio.notify(blocker)
      return
    }
    const shots = [...episode.shots]
    const [first, next] = splitShot(shot, offset, uid())
    shots.splice(index, 1, first, next)
    commit(shots, next.id)
  }
  function scrub(e) {
    seek((e.clientX - ruler.current.getBoundingClientRect().left) / zoom)
  }
  return (
    <div className="tl-sequence">
      <div className="tl-tools">
        <Clapperboard size={16} /> 时间线
        <span className="tl-count">{items.length} 镜</span>
        <i />
        <Action
          title="在播放头处分割"
          icon={Scissors}
          disabled={!edit || offset < 0.2 || shot.duration - offset < 0.199}
          onClick={split}
        />
        <Action
          title="镜头前移"
          icon={ChevronLeft}
          disabled={!edit || !index || isLocked(items[index - 1].shot)}
          onClick={() => move(index, index - 1)}
        />
        <Action
          title="镜头后移"
          icon={ChevronRight}
          disabled={!edit || !items[index + 1] || isLocked(items[index + 1].shot)}
          onClick={() => move(index, index + 1)}
        />
        <div className="tl-zoom">
          <Action
            title="适应时间线"
            icon={Focus}
            onClick={() => setZoom(clamp((scroll.current.clientWidth - 16) / total, 4, 150))}
          />
          <Action title="缩小时间线" icon={Minus} onClick={() => setZoom(Math.max(4, zoom / 1.25))} />
          <input
            type="range"
            min="4"
            max="150"
            value={zoom}
            onChange={(e) => setZoom(+e.target.value)}
            aria-label="时间线缩放"
          />
          <Action title="放大时间线" icon={Plus} onClick={() => setZoom(Math.min(150, zoom * 1.25))} />
        </div>
      </div>
      <div className="tl-tracks">
        <div className="tl-labels">
          <div>
            <Film size={15} />
            画面
          </div>
          <div>
            <Captions size={15} />
            字幕
          </div>
          <div>
            <AudioLines size={15} />
            配音
          </div>
          <div>
            <Music2 size={15} />
            音乐
          </div>
        </div>
        <div ref={scroll} className="tl-scroll">
          <div className="tl-rows" style={{ width: total * zoom }}>
            <div
              className="tl-ruler"
              ref={ruler}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                scrub(e)
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e)
              }}
            >
              {Array.from({ length: Math.ceil(total / step) }, (_, i) => (
                <span key={i} style={{ width: step * zoom }}>
                  {stamp(i * step)}
                </span>
              ))}
            </div>
            {Object.keys(tracks).map((track) => (
              <div key={track} className={'tl-track tl-' + track}>
                {items.map(({ shot: s, index: i, start: at }) => {
                  const lock = track === 'visual' && lockReason(studio, s)
                  const issue = track === 'audio' && issues.get(s.id)
                  const label = [tracks[track] + ' ' + pad(i + 1), lock, issue].filter(Boolean).join(' · ')
                  return (
                    <button
                      type="button"
                      key={s.id}
                      title={[label, track === 'dialogue' ? s.dialogue : s.description].filter(Boolean).join(' · ')}
                      aria-label={label}
                      aria-current={i === index ? 'true' : undefined}
                      data-audio={track === 'audio' && s.audio ? s.audio : undefined}
                      className={
                        'tl-clip' +
                        (i === index ? ' tl-current' : '') +
                        (i === drop ? ' tl-drop' : '') +
                        (issue ? ' tl-issue' : '') +
                        (track !== 'visual' && !s[track] ? ' tl-blank' : '')
                      }
                      style={{ width: s.duration * zoom }}
                      onClick={(e) => {
                        const local = e.detail
                          ? (e.clientX - e.currentTarget.getBoundingClientRect().left) / zoom
                          : 0
                        seek(at + clamp(local, 0, s.duration - 0.01))
                      }}
                      draggable={track === 'visual' && !isLocked(s)}
                      onDragStart={(e) => {
                        dragging.current = i
                        e.dataTransfer.setData('text/plain', s.id)
                      }}
                      onDragOver={(e) => {
                        if (dragging.current !== null && !isLocked(s)) {
                          e.preventDefault()
                          setDrop(i)
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        move(dragging.current, i)
                      }}
                      onDragEnd={() => {
                        dragging.current = null
                        setDrop(-1)
                      }}
                    >
                      {track === 'visual' ? (
                        <>
                          {s.image ? (
                            <img draggable={false} src={s.image} alt="" />
                          ) : (
                            s.video && <video muted preload="metadata" src={s.video} />
                          )}
                          <b>{lock && <LockKeyhole size={12} />}{pad(i + 1)}</b>
                        </>
                      ) : track === 'dialogue' ? (
                        <span>{s.dialogue}</span>
                      ) : (
                        s.audio && (
                          <>
                            {issue ? <TriangleAlert size={14} /> : <AudioLines size={14} />}
                            <span>{issue || s.speaker || '旁白'}</span>
                          </>
                        )
                      )}
                    </button>
                  )
                })}
              </div>
            ))}
            <button
              type="button"
              className={'tl-music' + (episode.music ? ' tl-added' : '')}
              onClick={upload}
              disabled={readOnly}
            >
              {episode.music ? (
                <>
                  <FileMusic size={14} />
                  {episode.musicName || '背景音乐'}
                </>
              ) : (
                <>
                  <Plus size={14} /> 导入背景音乐
                </>
              )}
            </button>
            <div className="tl-headline" style={{ transform: 'translateX(' + x + 'px)' }} />
          </div>
        </div>
      </div>
    </div>
  )
}

export default function Timeline({ studio, preview = false }) {
  const { episode, readOnly, go, remoteLock, notify, patchEpisode } = studio
  const items = useMemo(() => {
    let cursor = 0
    return episode.shots.map((shot, index) => {
      const start = cursor
      cursor += Number(shot.duration)
      return { shot, index, start, end: cursor }
    })
  }, [episode.shots])
  const total = items.at(-1)?.end || 0
  const [playing, setPlaying] = useState(preview)
  const [muted, mute] = useState(false)
  const [loop, repeat] = useState(false)
  const [time, setTime] = useState(() => items.find((item) => item.shot.id === studio.shot?.id)?.start || 0)
  const [loading, setLoading] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [visibleAudio, setVisibleAudio] = useState([])
  const [measured, measure] = useState(() => new Map())
  const input = useRef(null)
  const item = items.find((i) => i.end - time > 0.0001) || items.at(-1)
  const audioUrl = item?.shot.audio
  const audioLength = measured.get(audioUrl)
  const pending = useMemo(
    () => [...new Set([audioUrl, ...visibleAudio])].filter((url) => url && !measured.has(url)),
    [audioUrl, visibleAudio, measured],
  )
  const issues = useMemo(() => {
    const result = new Map()
    if (!preview) {
      for (const { shot } of items) {
        const issue = audioIssue(studio.project, shot, measured.get(shot.audio))
        if (issue) result.set(shot.id, issue)
      }
    }
    return result
  }, [preview, items, studio.project, measured])
  const active = item?.shot.id
  const anchor = useRef({ time, now: performance.now() })
  const seek = (value) => {
    const next = clamp(value, 0, total)
    setTime(next)
    anchor.current = { time: next, now: performance.now() }
    if (!preview) {
      const target = items.find((i) => i.end - next > 0.0001) || items.at(-1)
      if (target && target.shot.id !== studio.shot?.id) go('cut', target.shot.id)
    }
  }
  useEffect(() => {
    if (preview) return
    const selected = items.find((entry) => entry.shot.id === studio.shot?.id)
    if (selected && active !== selected.shot.id) seek(selected.start)
    else if (time > total) seek(total)
  }, [studio.shot?.id, items])
  useEffect(() => {
    if (!preview && studio.modal) setPlaying(false)
  }, [studio.modal, preview])
  useEffect(() => {
    if (!playing || !item) return
    let frame
    anchor.current = { time, now: performance.now() }
    function tick(now) {
      const position = anchor.current.time + Math.max(0, now - anchor.current.now) / 1000
      if (loop && position >= item.end) {
        seek(item.start)
      } else if (position >= total) {
        seek(total)
        setPlaying(false)
        return
      } else {
        setTime(position)
        if (!preview && position >= item.end) go('cut', items[item.index + 1]?.shot.id)
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, loop, active, total, items])
  const toggle = () => {
    if (time >= total) seek(loop ? item.start : 0)
    setPlaying(!playing)
  }
  useEffect(() => {
    const key = (event) => {
      if (event.key === 'Escape' && expanded && !studio.modal) setExpanded(false)
      if (
        event.code !== 'Space' ||
        event.repeat ||
        (!preview && studio.modal) ||
        event.target.closest('input, textarea, select, button, [contenteditable]')
      )
        return
      event.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  async function addMusic(e) {
    const file = e.target.files?.[0]
    if (!file || loading || readOnly) return
    e.target.value = ''
    setLoading(true)
    try {
      const music = await studio.upload(file)
      patchEpisode({ music, musicName: file.name })
    } catch (error) {
      notify(error)
    } finally {
      setLoading(false)
    }
  }
  const upload = () => !loading && input.current?.click()
  const isLocked = (shot) => readOnly || !!shot.locked || !!remoteLock(shot.id)
  if (!item) return <div className="tl-empty">当前剧集没有镜头</div>
  return (
    <div className={'tl-editor' + (preview ? ' tl-preview' : expanded ? ' tl-expanded' : '')}>
      <div className="tl-upper">
        <Director
          {...{ studio, item, time, seek, playing, toggle, muted, loop, total, preview, expanded }}
          expand={() => setExpanded(!expanded)}
          mute={() => mute(!muted)}
          repeat={() => repeat(!loop)}
        />
        {!preview && (
          <ShotControls
            {...{ studio, item, upload, loading, audioLength }}
            jump={index => { setPlaying(false); seek(index ? item.end - 0.001 : item.start) }}
            locked={isLocked(item.shot)}
            issue={issues.get(active)}
          />
        )}
      </div>
      {!preview && (
        <>
          <input type="file" hidden ref={input} accept="audio/*" onChange={addMusic} />
          {pending.map((url) => (
            <audio
              key={url}
              preload="metadata"
              hidden
              src={url}
              onLoadedMetadata={(e) => {
                const length = e.currentTarget.duration
                measure((prev) => new Map(prev).set(url, Number.isFinite(length) ? length : 0))
              }}
              onError={() => measure((prev) => new Map(prev).set(url, 0))}
            />
          ))}
          <Sequence
            {...{ studio, items, item, time, seek, total, upload, isLocked, audioLength, issues, expanded, setVisibleAudio }}
            pause={() => setPlaying(false)}
          />
        </>
      )}
    </div>
  )
}
