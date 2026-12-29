import { useMemo, useState } from 'react'
import { audioStatus, projectVoice } from '@manmu/core/audio'
import Timeline from './Timeline'

export default function Rehearsal({ t }) {
  const [still, setStill] = useState(true)
  const [read, setRead] = useState(false)
  const episode = useMemo(() => !still ? t.episode : {
    ...t.episode,
    shots: t.episode.shots.map(shot => shot.image && shot.video ? { ...shot, video: '' } : shot),
  }, [t.episode, still])
  const stale = episode.shots.filter(shot => shot.audio && audioStatus(shot, projectVoice(t.project, shot)) === 'stale')
  return <>
    <div className="row wrap">
      <label className="row"><input type="checkbox" checked={still}
        onChange={e => setStill(e.target.checked)} />静帧优先</label>
      <label className="row"><input type="checkbox" checked={read}
        disabled={!window.speechSynthesis || !window.SpeechSynthesisUtterance}
        onChange={e => setRead(e.target.checked)} />缺失台词本机试读</label>
      {stale.length > 0 && <small className="warn">{stale.length} 镜配音已过期</small>}
      <small>预演 · 不消耗点数</small>
    </div>
    <div className="previewPane">
      <Timeline studio={{ ...t, episode, shot: episode.shots[0], rehearsalVoice: read }} preview />
    </div>
  </>
}
