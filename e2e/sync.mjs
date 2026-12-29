import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'
import { sample } from '../apps/web/src/data.js'

const dir = await mkdtemp(join(tmpdir(), 'manmu-sync-'))
const app = await createApp({ env: { MANMU_DATA: dir } })
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  const baseURL = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, baseURL })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  const data = sample()
  const [ep] = data.episodes
  const original = ep.shots[0]
  await page.request.get('/api/me')
  const record = await (await page.request.post('/api/projects', { data: { data } })).json()
  const path = '/api/projects/' + record.id
  const saved = predicate => page.waitForResponse(response => response.url() === baseURL + path &&
    response.request().method() === 'PUT' && response.ok() &&
    predicate(response.request().postDataJSON().data.episodes[0])).then(res => res.json())
  const hit = name => page.getByRole('button', { name, exact: true }).first().click()
  const script = () => page.locator('.rail').getByText('剧本', { exact: true }).click()
  const open = () => hit('同步分镜')
  await page.goto('/')
  await script()
  await open()
  const linked = saved(current => current.scriptLinks?.length === ep.shots.length)
  await hit('确认同步')
  assert.deepEqual((await linked).data.episodes[0].shots, ep.shots)
  await script()
  await open()
  assert.equal(await page.getByRole('button', { name: '确认同步' }).isDisabled(), true)
  await hit('取消')
  const dialogue = '穿过南海，我们终于抵达了目的地。'
  const revised = ep.script.replace(original.dialogue, dialogue)
  await page.getByLabel('剧本正文').fill(revised)
  await open()
  assert.equal(await page.locator('.sync-item').filter({ hasText: '修改' }).count(), 1)
  await page.setViewportSize({ width: 390, height: 844 })
  const bounds = await page.locator('dialog[open]').boundingBox()
  assert.ok(bounds.x >= 0 && bounds.width + bounds.x <= 390)
  const updated = saved(current => current.shots[0].dialogue === dialogue)
  await hit('确认同步')
  const [next] = (await updated).data.episodes
  assert.equal(next.shots[0].id, original.id)
  assert.equal(next.shots[0].image, original.image)
  assert.deepEqual(next.shots.slice(1), ep.shots.slice(1))
  const restored = saved(current => current.script === revised && current.shots[0].dialogue === original.dialogue)
  await page.keyboard.press('Control+z')
  await restored
  assert.deepEqual(errors, [])
  console.log('Script sync: legacy pairing, repeat no-op, targeted update, narrow preview and single undo passed')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
