import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'

const dir = await mkdtemp(join(tmpdir(), 'manmu-snapshots-'))
const app = await createApp({ env: { MANMU_DATA: dir } })
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1300, height: 850 } })
  page.setDefaultTimeout(8000)
  const errors = [], confirms = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('dialog', async d => {
    confirms.push(d.message())
    await d.accept()
  })
  const button = name => page.getByRole('button', { name, exact: true }).first()
  const panel = page.locator('.snap-panel')
  const named = panel.getByRole('button', { name: /版本甲/ })
  await page.goto(origin)
  await page.locator('.rail').getByText('总览', { exact: true }).click()
  await button('项目快照').click()
  await panel.getByLabel('快照名称').fill('版本甲')
  await panel.getByText('保存快照').click()
  await named.waitFor()
  await panel.getByText('未发现内容差异').waitFor()
  await page.keyboard.press('Escape')
  const [project] = await (await page.request.get(origin + '/api/projects')).json()
  const url = origin + '/api/projects/' + project.id
  const [first, second] = project.data.episodes[0].shots
  first.description = '只恢复这一镜'
  second.description = '保留相邻镜头'
  assert.ok((await page.request.put(url, { data: project })).ok())
  await page.reload()
  await button('项目快照').click()
  await named.click()
  await page.locator('.snap-panel[aria-busy=false]').waitFor()
  await panel.getByText('镜头 01', { exact: false }).first().waitFor()
  await panel.getByLabel('恢复范围').selectOption('shot')
  await panel.getByLabel('快照镜头').selectOption(first.id)
  await page.setViewportSize({ width: 360, height: 760 })
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  const restore = () => page.waitForResponse(r => r.url().endsWith('/restore') && r.ok()).then(r => r.json())
  const firstResponse = restore()
  await button('恢复单个镜头').click()
  const restored = await firstResponse
  assert.notEqual(restored.data.episodes[0].shots[0].description, first.description)
  assert.equal(restored.data.episodes[0].shots[1].description, second.description)
  await panel.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1300, height: 850 })
  await button('项目快照').click()
  await panel.getByText('恢复前备份', { exact: false }).first().waitFor()
  const backupResponse = restore()
  await button('恢复整个项目').click()
  const recovered = await backupResponse
  assert.equal(recovered.data.episodes[0].shots[0].description, first.description)
  assert.equal(confirms.length, 2)
  assert.deepEqual(errors, [])
  console.log('Snapshots: named save, reload, compare, mobile shot restore and full safety backup passed')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
