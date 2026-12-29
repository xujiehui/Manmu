import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'
import { costs } from '@manmu/core'
import { ffmpeg } from '@manmu/media/process'

const dir = await mkdtemp(join(tmpdir(), 'manmu-workflow-'))
const calls = []
const app = await createApp({
  env: { MANMU_DATA: dir, OPENAI_API_KEY: 'fixture', GEMINI_API_KEY: 'fixture' },
  generate: async ({ kind, payload, outputDir }) => {
    calls.push({ kind, payload })
    const path = join(outputDir, kind === 'image' ? 'frame.jpg' : 'scene.mp4')
    const image = 'apps/web/public/art/3.jpg'
    if (kind === 'image') await copyFile(image, path)
    else await ffmpeg(['-loop', '1', '-i', image, '-vf', 'scale=320:180', '-t', '1', '-pix_fmt', 'yuv420p', path])
    return { path }
  },
})
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  const baseURL = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, baseURL })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  const hit = name => page.getByRole('button', { name, exact: true }).first().click()
  const node = id => page.locator('.react-flow__node[data-id="' + id + '"]')
  const registration = await page.request.post('/api/register', {
    data: { username: 'workflow-test', password: 'test-password' },
  })
  assert.ok(registration.ok())
  await page.goto('/')
  await page.locator('.rail').getByText('画布', { exact: true }).click()
  await node('scene').click()
  await node('frame').click({ modifiers: ['ControlOrMeta'] })
  await hit('运行工作流')
  const plan = page.getByRole('dialog', { name: '运行工作流' })
  await plan.getByText('0 / 2 项 · 预计 ' + (costs.image + costs.video) + ' 点').waitFor()
  assert.match(await plan.innerText(), /OpenAI[\s\S]+Gemini/)
  assert.equal(calls.length, 0)
  await hit('确认运行 2 项')
  await plan.getByRole('button', { name: '完成', exact: true }).waitFor()
  assert.deepEqual(calls.map(call => call.kind), ['image', 'video'])
  const [project] = await (await page.request.get('/api/projects')).json()
  const { frame, scene } = project.data.canvas.nodes
  assert.equal(calls[1].payload.reference, frame.results[0].url)
  assert.equal(frame.current, frame.results[0].id)
  assert.match(frame.results[0].url, /^\/api\/files\//)
  assert.match(scene.results[0].url, /\.mp4$/)
  await hit('完成')
  await hit('适配画布')
  await node('idea').click()
  await node('frame').click({ modifiers: ['ControlOrMeta'] })
  await hit('画布工作流')
  await page.getByText('已选 2 个节点', { exact: true }).waitFor()
  await hit('新建分组')
  await page.getByLabel('分组名称').fill('场景分组')
  await page.getByLabel('分组便签').fill('分组备注')
  await hit('标记色 3')
  await hit('保存')
  await hit('折叠分组')
  await node('frame').waitFor({ state: 'hidden' })
  await hit('展开分组')
  await node('frame').waitFor()
  await hit('分组存为模板')
  await hit('保存')
  await hit('使用模板')
  await page.getByLabel('查找角色或提示词').fill('港口')
  await page.getByLabel('替换为').fill('森林')
  const saved = page.waitForResponse(res => res.request().method() === 'PUT' &&
    res.url().includes('/api/projects/') && res.ok() && res.request().postDataJSON()?.data?.canvasGroups?.length === 2)
  await hit('插入工作流')
  const { data } = await (await saved).json()
  assert.equal(data.canvasTemplates.length, 1)
  assert.equal(Object.keys(data.canvas.edges).length, 4)
  assert.equal(Object.keys(data.canvas.nodes).length, 6)
  assert.equal(data.canvasGroups[0].note, '分组备注')
  assert.ok(Object.values(data.canvas.nodes).some(n => n.title.includes('森林')))
  await page.reload()
  await hit('画布工作流')
  await hit('结果对比')
  await hit('滑动对比')
  assert.equal(await page.locator('.cw-slider img').count(), 2)
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.deepEqual(errors, [])
  assert.equal(calls.length, 2)
  console.log('Workflow: quote, execution, dependencies, fold, templates, substitutions, comparison and mobile passed')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
