import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, readFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'
import { sample } from '../apps/web/src/data.js'

const dir = await mkdtemp(join(tmpdir(), 'manmu-series-'))
const calls = new Map()
// Fail the second image once, so retries and point reservations run through the real queue.
const app = await createApp({
  env: { MANMU_DATA: dir, OPENAI_API_KEY: 'fixture' },
  generate: async ({ kind, payload, outputDir }) => {
    assert.equal(kind, 'image')
    const previous = calls.get(payload.prompt) || 0
    calls.set(payload.prompt, previous + 1)
    if (!previous && payload.prompt.startsWith('第二处缺图')) throw Error('临时生成失败')
    const path = join(outputDir, 'result.jpg')
    await copyFile('apps/web/public/art/3.jpg', path)
    return { path }
  },
})
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const baseURL = 'http://127.0.0.1:' + server.address().port
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 }, baseURL })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(8500)
  const req = page.request
  const user = await (
    await req.post('/api/register', { data: { username: 'editor', password: crypto.randomUUID() } })
  ).json()
  const data = sample()
  const ep = data.episodes[0]
  const second = {
    ...ep,
    id: crypto.randomUUID(),
    name: '第 02 集 · 出航',
    shots: ep.shots.slice(1, 4).map((s) => ({ ...s, id: crypto.randomUUID() })),
  }
  second.shots[0].assetIds = []
  second.shots[1].assignee = user.id
  second.shots[1].image = ''
  second.shots[2].image = ''
  second.shots[2].description = '第二处缺图'
  data.budget = 500
  data.episodes.push(second)
  const record = await (await req.post('/api/projects', { data: { data } })).json()
  const key = '/api/projects/' + record.id
  await page.goto('/')
  const rail = (label) => page.locator('.rail').getByText(label, { exact: true }).click()
  const snap = async (name) => {
    if (process.env.CAPTURE_SERIES) await page.screenshot({ path: 'work/' + name + '.png' })
  }
  await rail('总览')
  await page.locator('.ov-balance').waitFor()
  assert.equal(await page.locator('.ov-episode').count(), 2)
  await snap('overview')
  await page.getByText('我的待办 · 1', { exact: true }).click()
  await page.locator('.ov-todo').first().click()
  await page.locator('.tile.selected[aria-label="镜头 02"]').waitFor()
  assert.equal(await page.locator('.epName span').innerText(), second.name)
  await rail('连续性')
  await page.locator('.ct-detail').waitFor()
  await snap('continuity')
  await page.getByLabel('选择剧集').selectOption(second.id)
  await page.getByLabel('检查状态').selectOption('待确认')
  await page.locator('.ct-actions input').check()
  await page.locator('.ct-actions .primary').click()
  await page.locator('dialog .primary').last().click()
  await page.locator('dialog').waitFor({ state: 'hidden' })
  const updated = await (await req.get(key)).json()
  assert.ok(updated.data.episodes[1].shots[0].assetIds.includes(data.assets[0].id))
  await page.locator('.appHeader [title="导出"]').click()
  await page.locator('.popup select').first().selectOption('stems')
  await page.getByText('开始导出', { exact: true }).click()
  const file = page.locator('.taskLine [download$=".stems.zip"]')
  await file.waitFor({ timeout: 30000 })
  const [download] = await Promise.all([page.waitForEvent('download'), file.click()])
  const zip = await readFile(await download.path())
  for (const name of ['mix.wav', 'narration.wav', 'dialogue.wav', 'music.wav', 'tracks.json', 'episode.srt'])
    assert.ok(zip.includes(name), name)
  await page.locator('.tc-primary').first().click()
  await snap('teamtasks')
  const episodeFilter = page.getByLabel('按剧集筛选')
  assert.equal(await episodeFilter.inputValue(), second.id)
  await episodeFilter.selectOption(ep.id)
  await page.getByText('暂无符合条件的任务').waitFor()
  await page.keyboard.press('Escape')
  await rail('总览')
  await page.getByText('用量统计', { exact: true }).click()
  await page.locator('.ov-report tbody tr').waitFor()
  assert.equal(await page.locator('.ov-report tbody tr td').first().innerText(), second.name)
  await page.getByLabel('统计维度').selectOption('types')
  assert.equal(await page.locator('.ov-report tbody tr td').first().innerText(), '导出')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByText('剧集进度', { exact: true }).click()
  await snap('overview-mobile')
  assert.ok(await page.locator('.rail').evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
  await page.locator('.ov-actions button').nth(2).click()
  await file.waitFor()
  await snap('tasks-mobile')
  assert.ok(await page.locator('dialog').evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1270, height: 800 })
  await page.locator('.ov-episode').nth(1).locator('.ov-stages button').first().click()
  await page.locator('.tile.selected[aria-label="镜头 02"]').waitFor()
  await page.locator('.bar [title="批量生成"]').click()
  await page.getByText('预计 20 点').waitFor()
  page.on('dialog', (d) => d.accept())
  await page.getByText('生成 2 个镜头').click()
  await page.getByText(/1 项失败/).waitFor({ timeout: 15000 })
  await rail('总览')
  await page.locator('.ov-episode').first().locator('.ov-ident').click()
  await page.locator('[title="任务中心"]').click()
  await page.getByLabel('按状态筛选').selectOption('failed')
  await page.locator('.tc-primary').first().click()
  await page.getByText('重试本批失败项 (1)').click()
  await page.getByText('暂无符合条件的任务').waitFor()
  await page.getByLabel('按任务类型筛选').selectOption('image')
  await page.getByLabel('按状态筛选').selectOption('success')
  const retried = page.locator('.taskLine').filter({ hasText: '镜头 03' })
  await retried.locator('.tc-primary').click()
  await retried.getByText('应用到原镜头').click()
  await page.locator('.tile.selected[aria-label="镜头 03"] img').waitFor()
  assert.equal(await page.locator('.epName span').innerText(), second.name)
  assert.deepEqual([...calls.values()].sort(), [1, 2])
  const usage = await (await req.get(key + '/production')).json()
  assert.equal(usage.totals.spent, 20)
  assert.equal(usage.totals.reserved, 0)
  assert.equal(usage.totals.platform, 2)
  assert.equal((await (await req.get('/api/me')).json()).credits, 280)
  assert.deepEqual(errors, [])
  console.log(
    'Series: progress, assignments, continuity, cross-episode tasks, failed batch retry, stems ZIP, costs and mobile passed',
  )
} catch (error) {
  console.log((await browser?.contexts()[0]?.pages()[0]?.locator('body').innerText())?.slice(-700))
  throw error
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
