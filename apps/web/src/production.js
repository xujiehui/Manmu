import { seconds } from './data.js'
import { audioStatus, projectVoice } from '@manmu/core/audio'
import { isApproved, reviewStatus } from '@manmu/core/review'

export function episodeSummary(project, episode) {
  const { shots } = episode
  const voices = shots.filter((s) => s.dialogue?.trim())
  const pending = shots.filter((s) => !isApproved(project, episode, s))
  const missing = shots.filter((s) => !s.video && !s.image)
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
