import { seconds } from './data.js'
import { audioStatus, projectVoice } from '@manmu/core/audio'
import { isApproved, reviewStatus } from '@manmu/core/review'
import { costs, isLocalVoice } from '@manmu/core'
import { referenceChanged } from './character.mjs'
import { voiceProblem } from './voices.js'

export function productionCost(issues) {
  let points = 0, personal = 0, local = 0
  for (const item of issues) {
    points += item.points || 0
    if (item.source === 'personal') personal++
    if (item.source === 'local') local++
  }
  return { points, personal, local }
}

export function productionPlan(project, episode, defaults = {}, jobs = [], { remoteLock, capabilities } = {}) {
  const issues = []
  const stages = { 剧本: [], 分镜: [], 画面: [], 视频: [], 配音: [], 审片: [] }
  function stage(label, ok, item) {
    stages[label].push(ok)
    if (!ok) issues.push(item)
  }
  const scriptChanged = episode.syncedScript != null && episode.script !== episode.syncedScript
  stage('剧本', !!episode.script?.trim() && !scriptChanged,
    { label: scriptChanged ? '剧本有改动' : '待写剧本', page: 'script' })
  stage('分镜', episode.shots.length > 0, { label: '待拆镜', page: 'script' })
  const lastJobs = new Map()
  const active = new Set()
  // Local and cloud speech both write to the same audio track.
  const keyFor = (id, type) => id + ':' + (type === 'local-speech' ? 'speech' : type)
  for (const job of jobs) {
    if (job.episodeId !== episode.id || !job.shotId) continue
    const key = keyFor(job.shotId, job.type)
    if (['running', 'queued'].includes(job.status)) active.add(key)
    if (!lastJobs.has(key) || job.createdAt > lastJobs.get(key).createdAt) lastJobs.set(key, job)
  }
  for (const [index, shot] of episode.shots.entries()) {
    const item = { shot, index, scene: shot.scene || '未分场', locked: !!(shot.locked || remoteLock?.(shot.id)) }
    const changed = referenceChanged(project, shot)
    stage('画面', !!(shot.image || shot.video) && !changed,
      { ...item, label: changed ? '参考已变化' : '缺少画面', page: 'board', type: 'image' })
    if (shot.needsVideo || shot.video)
      stage('视频', !!shot.video, { ...item, label: '缺少视频', page: 'board', type: 'video' })
    if (shot.dialogue?.trim()) {
      const voice = projectVoice(project, shot)
      const state = audioStatus(shot, voice)
      stage('配音', state === 'matched', { ...item, label: state === 'stale' ? '配音已过期'
        : state === 'missing' ? '缺少配音' : '配音待核对', page: 'audio',
        voice,
        type: state === 'unverified' ? null : isLocalVoice(voice) ? 'local-speech' : 'speech' })
    }
    const state = reviewStatus(project, episode, shot)
    stage('审片', state === '已通过', { ...item, label: state || '待审片', page: 'review' })
  }
  for (const item of issues) {
    if (!item.type) continue
    const key = keyFor(item.shot.id, item.type)
    item.active = active.has(key)
    item.failed = !item.active && lastJobs.get(key)?.status === 'failed'
    if (item.active || item.locked) continue
    if (item.voice && capabilities?.localSpeech) {
      item.problem = voiceProblem(capabilities, item.voice, defaults?.speech)
      if (item.problem) continue
    }
    if (item.type === 'local-speech') item.source = 'local'
    else if (defaults?.[item.type]?.source === 'personal') item.source = 'personal'
    else item.points = costs[item.type]
  }
  const values = Object.values(stages).flat()
  const progress = Math.round(100 * values.filter(Boolean).length / values.length)
  const percent = !episode.shots.length ? 0 : issues.length ? Math.min(99, progress) : 100
  return { issues, ...productionCost(issues), stages, percent }
}

export function episodeSummary(project, episode) {
  const { shots } = episode
  const voices = shots.filter((s) => s.dialogue?.trim())
  const pending = shots.filter((s) => !isApproved(project, episode, s))
  const missing = shots.filter((s) => (!s.video && (!s.image || s.needsVideo)) || referenceChanged(project, s))
  const silent = voices.filter((s) => audioStatus(s, projectVoice(project, s)) !== 'matched')
  const changes = pending.filter((s) => project.reviews?.[s.id]?.status === '待修改')
  return {
    episode,
    count: shots.length,
    duration: seconds(shots),
    changes,
    sections: [
      {
        label: '画面',
        page: 'board',
        total: shots.length,
        done: shots.length - missing.length,
        next: missing[0],
      },
      {
        label: '配音',
        page: 'audio',
        total: voices.length,
        done: voices.length - silent.length,
        next: silent[0],
      },
      {
        label: '审片',
        page: 'review',
        total: shots.length,
        done: shots.length - pending.length,
        next: changes[0] || pending[0],
      },
    ],
  }
}

export function assignments(project, userId) {
  return project.episodes.flatMap((episode) =>
    episode.shots.flatMap((shot, index) => {
      const state = reviewStatus(project, episode, shot) || '待制作'
      if (shot.assignee !== userId || state === '已通过' || shot.locked) return []
      return [{ shot, index, episode, state }]
    }),
  )
}

export function taskTarget(project, job) {
  const episode = project.episodes.find((e) => e.id === job.episodeId)
  const shot = episode?.shots.find((s) => s.id === job.shotId)
  return { episode, shot }
}

export function taskName(job) {
  const name = job.label || job.type
  const extension = job.result?.url?.split('.').at(-1)
  return extension && !name.toLowerCase().endsWith('.' + extension) ? name + '.' + extension : name
}
