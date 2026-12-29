import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'

const dir = await mkdtemp(join(tmpdir(), 'manmu-links-'))
const app = await createApp({ env: { MANMU_DATA: dir } })
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ baseURL: 'http://127.0.0.1:' + server.address().port })
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.setDefaultTimeout(8000)
  const hit = name => page.getByRole('button', { name, exact: true }).first().click()
  const saved = test => page.waitForResponse(res => res.request().method() === 'PUT' &&
    res.url().includes('/api/projects/') && res.ok() && test(res.request().postDataJSON().data))
  await page.goto('/')
  await hit('整集预演')
  await page.getByLabel('静帧优先').uncheck()
  await page.keyboard.press('Escape')
  await hit('视频计划')
  await page.locator('.pd-todo input').first().check()
  await page.keyboard.press('Escape')
  await page.locator('.rail').getByText('画布', { exact: true }).click()
  await hit('小地图')
  await page.locator('.react-flow__minimap').waitFor()
  await hit('分镜联动')
  await page.getByLabel('镜头 01', { exact: true }).check()
  await page.getByLabel('镜头 02', { exact: true }).check()
  const added = saved(data => Object.keys(data?.shotLinks || {}).length === 5)
  await hit('导入 2 个镜头')
  const { data } = await (await added).json()
  assert.equal(Object.keys(data.canvas.nodes).length, 9)
  assert.equal(Object.keys(data.canvas.edges).length, 6)
  const before = data.episodes[0].shots
  assert.ok(before[0].needsVideo)
  const description = '清晨的港口亮起灯光'
  await page.getByLabel('文本内容', { exact: true }).fill(description)
  await hit('分镜联动')
  assert.ok(await page.getByLabel('镜头 01', { exact: true }).isDisabled())
  await hit('对比并回填')
  const diff = page.locator('.cn-link-diff')
  assert.equal(await diff.count(), 1)
  assert.equal(await diff.locator('p').first().innerText(), before[0].description)
  assert.equal(await diff.locator('p').last().innerText(), description)
  await page.getByLabel('全选无冲突项').check()
  const changed = saved(d => d?.episodes[0].shots[0].description === description)
  await hit('确认回填 1 项')
  const updated = (await (await changed).json()).data
  assert.deepEqual(updated.episodes[0].shots.slice(1), before.slice(1))
  const undone = saved(d => d?.episodes[0].shots[0].description === before[0].description)
  await page.locator('.cn-tools').getByLabel('撤销').click()
  await undone
  await page.reload()
  await hit('分镜联动')
  await hit('对比并回填')
  await page.setViewportSize({ width: 375, height: 812 })
  assert.equal(await diff.locator('p').last().innerText(), description)
  assert.ok(await page.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth))
  assert.deepEqual(errors, [])
  console.log('Production preview, video plan, shot links, field comparison, undo, reload and mobile passed')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
