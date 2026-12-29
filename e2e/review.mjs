import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'
import { sample } from '../apps/web/src/data.js'

const dir = await mkdtemp(join(tmpdir(), 'manmu-review-'))
const app = await createApp({ env: { MANMU_DATA: dir } })
const server = app.listen(0, '127.0.0.1')
let browser, page
try {
  await once(server, 'listening')
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const baseURL = 'http://127.0.0.1:' + server.address().port
  const errors = []
  async function account(username) {
    const client = await browser.newPage({ baseURL, viewport: { width: 1320, height: 860 } })
    client.setDefaultTimeout(7000)
    client.on('pageerror', (e) => errors.push(e.message))
    const res = await client.request.post('/api/register', {
      data: { username, password: crypto.randomUUID() },
    })
    assert.ok(res.ok())
    return client
  }
  const owner = await account('owner')
  const reviewer = await account('reviewer')
  const data = sample()
  const episode = data.episodes[0]
  const shot = episode.shots[0]
  shot.duration = 1
  episode.shots = [shot]
  const record = await (await owner.request.post('/api/projects', { data: { data } })).json()
  const path = '/api/projects/' + record.id
  const latest = async () => (await owner.request.get(path)).json()
  const save = async (updated) => {
    const response = await owner.request.put(path, { data: updated })
    assert.equal(response.status(), 200)
    return response.json()
  }
  assert.ok(
    (await owner.request.post(path + '/members', { data: { username: 'reviewer', role: 'reviewer' } })).ok(),
  )
  const rail = (label) => page.locator('.rail').getByText(label, { exact: true }).click()
  const untilSaved = () =>
    page.waitForResponse((r) => r.url() === baseURL + path && r.request().method() === 'PUT' && r.ok())
  page = reviewer
  await page.goto('/')
  await rail('审片')
  const decision = page.locator('.props select')
  await decision.waitFor()
  await page.locator('.props textarea').fill('复核意见')
  // Create a concurrent comment during the debounce window.
  await page.getByText('提交批注', { exact: true }).click()
  const concurrent = await latest()
  concurrent.data.reviews[shot.id] = {
    comments: [{ id: crypto.randomUUID(), time: '00:00', text: '制片意见' }],
  }
  await save(concurrent)
  await page.getByText('保留批注并载入新版').click()
  await page.getByText('制片意见', { exact: true }).waitFor()
  await page.getByText('复核意见', { exact: true }).waitFor()
  assert.equal((await latest()).data.reviews[shot.id].comments.length, 2)
  await Promise.all([untilSaved(), decision.selectOption('已通过')])
  await page.locator('.reviewLog summary').click()
  await page.locator('.reviewLog img').waitFor()
  if (process.env.CAPTURE_REVIEW) await page.screenshot({ path: 'work/review.png' })
  const approved = await latest()
  assert.ok(approved.data.reviews[shot.id].approved.snapshot)
  approved.data.episodes[0].shots[0].dialogue = '重新录音'
  const changed = await save(approved)
  assert.equal(changed.data.reviews[shot.id].status, '待复核')
  page = owner
  await page.route('**/api/capabilities', (r) =>
    r.fulfill({
      json: { platform: 'linux', localSpeech: { available: false, voices: [], reason: '本地语音不可用' } },
    }),
  )
  await page.goto('/')
  await rail('配音')
  await page.getByText('本地语音不可用', { exact: true }).waitFor()
  assert.ok(await page.locator('.genFooter button').isDisabled())
  await page.locator('.appHeader [title="导出"]').click()
  await page.getByText('团队项目需全镜通过审片').waitFor()
  assert.ok(await page.getByRole('button', { name: '开始导出' }).isDisabled())
  assert.equal(await page.getByLabel('确认以未审版本导出').count(), 0)
  await page.getByText('未审预览', { exact: true }).click()
  await page.locator('.previewPane').waitFor()
  await page.keyboard.press('Escape')
  await rail('审片')
  const status = page.locator('.props select')
  assert.equal(await status.inputValue(), '待复核')
  await Promise.all([untilSaved(), status.selectOption('已通过')])
  await page.locator('.appHeader [title="导出"]').click()
  await page.getByRole('button', { name: '开始导出' }).click()
  await page.locator('.taskLine [download$=".mp4"]').waitFor({ timeout: 20000 })
  assert.deepEqual(errors, [])
  console.log(
    'Review: conflicting comments, version history, changed content, team MP4 gate, preview, reapproval and unavailable speech passed',
  )
} catch (err) {
  console.log((await page?.locator('body').innerText())?.slice(-700))
  throw err
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
