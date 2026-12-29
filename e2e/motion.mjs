import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'

const dir = await mkdtemp(join(tmpdir(), 'manmu-motion-'))
const app = await createApp({ env: { MANMU_DATA: dir, GEMINI_API_KEY: 'mock-only' },
  generate: async () => { throw new Error('No model requests expected') } })
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(8000)
  page.on('dialog', d => d.accept())
  await page.request.post(origin + '/api/register', { data: { username: 'motion-test', password: 'test-password' } })
  await page.goto(origin)
  await page.locator('.rail').getByText('分镜', { exact: true }).click()
  const [project] = await (await page.request.get(origin + '/api/projects')).json()
  const url = origin + '/api/projects/' + project.id
  const [first, second] = project.data.episodes[0].shots
  Object.assign(first, { motion: '左移', locked: false })
  Object.assign(second, { action: '怔在原地', videoMotion: '环绕', locked: false })
  project.data.episodes[0].shots = [first, second]
  assert.ok((await page.request.put(url, { data: project })).ok())
  await page.reload()
  const video = () => page.locator('.insTabs').getByText('视频').click()
  await video()
  const saved = page.waitForResponse(res => res.url() === url && res.request().method() === 'PUT' &&
    res.request().postDataJSON().data.episodes[0].shots[0].videoMotion === '跟拍' && res.ok())
  await page.getByLabel('视频描述').fill('走到门前')
  await page.getByLabel('视频运镜').selectOption('跟拍')
  assert.equal((await (await saved).json()).data.episodes[0].shots[0].motion, '左移')
  await page.reload()
  await video()
  assert.equal(await page.getByLabel('视频运镜').inputValue(), '跟拍')
  const jobs = origin + '/api/jobs'
  await page.route(jobs, route => route.request().method() === 'POST'
    ? route.fulfill({ status: 400, json: { error: 'mock' } }) : route.continue())
  const get = id => page.waitForRequest(r => r.url() === jobs && r.method() === 'POST' && r.postDataJSON().shotId === id)
    .then(r => r.postDataJSON())
  const single = get(first.id)
  await page.locator('.genFooter').getByRole('button', { name: /生成视频/ }).click()
  const { input } = await single
  assert.match(input.prompt, /走到门前.*跟拍/)
  assert.doesNotMatch(input.prompt, /左移/)
  await page.getByTitle('批量生成', { exact: true }).click()
  await page.getByLabel('生成类型').selectOption('video')
  const batch = Promise.all([get(first.id), get(second.id)])
  await page.getByRole('button', { name: '生成 2 个镜头' }).click()
  const [a, b] = await batch
  assert.ok(a.batchId && a.batchId === b.batchId)
  assert.equal(a.input.prompt, input.prompt)
  assert.match(b.input.prompt, /怔在原地.*环绕/)
  console.log('Storyboard video motion persisted and matched single and batch prompts')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
