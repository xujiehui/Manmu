import { isDeepStrictEqual as equal } from 'node:util'
import { isApproved, reviewSnapshot } from '@manmu/core/review'
import { check } from './store.mjs'

const passed = '已通过'
const outdated = '待复核'
const allowed = ['待制作', '制作中', '待审核', '待修改', passed, outdated]
const object = item => item && typeof item === 'object' && !Array.isArray(item)
const event = (status, author, revision, at = Date.now()) => ({ status, author, revision, at })
function index(data) {
  const map = new Map()
  for (const episode of data.episodes || []) {
    for (const shot of episode.shots || []) if (shot?.id) map.set(shot.id, { episode, shot })
  }
  return map
}

// Read old approvals conservatively; the next ordinary save persists the conversion.
export function normalizeLegacy(data, revision, updatedAt) {
  if (!data.reviews) return
  const shots = index(data)
  for (const [id, review] of Object.entries(data.reviews)) {
    if (review?.status !== passed && review?.status !== 'approved') continue
    const ref = shots.get(id)
    if (ref && isApproved(data, ref.episode, ref.shot)) continue
    const history = Array.isArray(review.history) ? [...review.history] : []
    if (history.at(-1)?.status !== passed) history.push(event(passed, '历史记录', revision, updatedAt))
    review.status = outdated
    review.history = history
    delete review.approved
  }
}

export function resetApprovals(data) {
  for (const review of Object.values(data.reviews || {})) {
    check(object(review), 400, '审片记录无效')
    if (review.status === passed || review.status === 'approved' || review.approved) review.status = outdated
    delete review.approved
    delete review.history
  }
}

function appendComments(previous, proposed, author, revision) {
  check(Array.isArray(proposed) && equal(proposed.slice(0, previous.length), previous),
    403, '不能删除或篡改已有批注')
  const ids = new Set(previous.map(c => c.id))
  const comments = [...previous]
  for (const item of proposed.slice(previous.length)) {
    check(typeof item?.id === 'string' && item.id && !ids.has(item.id) &&
      typeof item.text === 'string' && item.text.trim(), 400, '批注格式无效')
    ids.add(item.id)
    const rev = Number.isInteger(item.rev) && item.rev > 0 && item.rev <= revision ? item.rev : revision
    comments.push({ ...item, author, rev })
  }
  return comments
}

export function saveReviews(project, data, author) {
  const old = project.data.reviews || {}
  const proposed = data.reviews || {}
  if (!Object.keys(old).length && !Object.keys(proposed).length) return
  const previous = index(project.data)
  const current = index(data)
  const reviews = { ...old }
  for (const id of new Set([...Object.keys(old), ...Object.keys(proposed)])) {
    const before = Object.hasOwn(old, id) ? old[id] : {}
    const next = Object.hasOwn(proposed, id) ? proposed[id] : before
    check(object(next), 400, '审片记录无效')
    const ref = current.get(id)
    if (!ref) {
      check(equal(before, next), 400, '镜头不存在')
      if (before.status === passed) {
        const { approved, ...rest } = before
        reviews[id] = {
          ...rest, status: outdated,
          history: [...(before.history || []), event(outdated, author, project.revision + 1)],
        }
      }
      continue
    }
    for (const field of ['history', 'approved']) {
      check(next[field] === undefined || equal(before[field], next[field]), 403, '审核历史由服务端维护')
    }
    const review = { ...before }
    if (next.comments !== undefined) {
      review.comments = appendComments(before.comments || [], next.comments, author, project.revision)
    }
    let status = next.status ?? before.status
    if (status !== before.status && [passed, '待修改'].includes(status)) {
      check(['owner', 'reviewer'].includes(project.role), 403, '仅项目所有者或审核者可通过或驳回审片')
    }
    const wasApproved = before.status === passed
    if (wasApproved && !isApproved({ ...data, reviews: old }, ref.episode, ref.shot)) status = outdated
    if (status !== before.status) {
      check(allowed.includes(status), 400, '无效的审片状态')
      const change = event(status, author, project.revision + 1)
      if (status === passed) {
        const prev = previous.get(id)
        const snapshot = reviewSnapshot(data, ref.episode, ref.shot)
        check(prev && equal(reviewSnapshot(project.data, prev.episode, prev.shot), snapshot),
          409, '请先保存镜头修改，再确认审片')
        change.snapshot = snapshot
        review.approved = change
      } else {
        delete review.approved
      }
      review.status = status
      review.history = [...(before.history || []), change]
    }
    reviews[id] = review
  }
  data.reviews = reviews
}

export function checkMovie(project, input, live = project) {
  if ((input.format || 'mp4') !== 'mp4') return
  const episode = project.episodes?.find(ep => ep.id === input.episodeId)
  check(episode, 400, '导出所需的剧集不存在，请先保存')
  if (project.teamReview || live.teamReview) {
    const current = live.episodes?.find(ep => ep.id === episode.id)
    check(current && current.shots.length === episode.shots.length && episode.shots.every((shot, i) => {
      const now = current.shots[i]
      return now.id === shot.id && isApproved(project, episode, shot) && isApproved(live, current, now) &&
        equal(reviewSnapshot(project, episode, shot), reviewSnapshot(live, current, now))
    }), 422, '团队成片必须全部通过审片，请核对最新镜头后重新导出')
  } else if (input.confirmUnreviewed !== true) {
    check(episode.shots.every(shot => isApproved(project, episode, shot)), 422, '请明确确认导出未通过审片的镜头')
  }
}
