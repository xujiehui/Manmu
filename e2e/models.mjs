import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'

const dir = await mkdtemp(join(tmpdir(), 'manmu-models-'))
const calls = []
const app = await createApp({
  env: { MANMU_DATA: dir },
  generate: async ({ kind, payload, profile, apiKey, outputDir }) => {
    calls.push([kind, profile.id, payload.model, apiKey])
    if (kind === 'text') return { text: '模拟模型返回的画面描述' }
    const path = join(outputDir, 'image.jpg')
    await copyFile('apps/web/public/art/1.jpg', path)
    return { path }
  },
})
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1260, height: 782 } })
  page.setDefaultTimeout(9000)
  const dialogs = [], errors = [], submissions = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('dialog', dialog => {
    dialogs.push(dialog.message())
    return dialog.accept()
  })
  page.on('request', request => {
    if (request.url() === origin + '/api/jobs' && request.method() === 'POST')
      submissions.push(request.postDataJSON())
  })
  const click = text => page.getByText(text, { exact: true }).first().click()
  const select = (scope, kind) => page.locator(scope).getByLabel(kind + '模型', { exact: true })
  const writing = select('.inspector', '剧本')
  const art = select('.inspector', '画面')
  const registered = await page.request.post(origin + '/api/register', {
    data: { username: 'model-test', password: 'test-password' },
  })
  assert.ok(registered.ok())
  await page.goto(origin)
  await page.locator('.rail').getByText('分镜', { exact: true }).click()
  await page.locator('.inspector [title="模型设置"]').first().click()
  await click('服务管理')
  await click('添加服务')
  await page.getByLabel('服务名称').fill('个人方舟')
  await page.getByLabel('API Key', { exact: true }).fill('mock-ark-key')
  await page.getByLabel('剧本模型 ID').fill('ep-default, ep-override')
  await page.getByLabel('画面模型 ID').fill('ep-art, ep-batch')
  const added = page.waitForResponse(res => res.url().endsWith('/api/model-profiles') && res.ok())
  await click('保存服务')
  const profile = await (await added).json()
  await page.getByLabel('编辑 个人方舟').waitFor()
  await click('默认模型')
  await select('.mg-defaults', '剧本').selectOption({ label: '个人方舟 · ep-default' })
  await select('.mg-defaults', '画面').selectOption({ label: '个人方舟 · ep-art' })
  await click('保存偏好')
  await page.locator('.mg-defaults').waitFor({ state: 'hidden' })
  await page.reload()
  await writing.locator('option:checked').filter({ hasText: 'ep-default' }).waitFor({ state: 'attached' })
  assert.equal(await art.locator('option:checked').textContent(), '个人方舟 · ep-art')

  await writing.selectOption({ label: '个人方舟 · ep-override' })
  await click('AI 优化')
  await page.locator('.inspector .prompt').filter({ visible: true }).first().waitFor()
  await writing.locator('option:checked').filter({ hasText: 'ep-default' }).waitFor({ state: 'attached' })
  assert.equal(await page.locator('.inspector .prompt').first().inputValue(), '模拟模型返回的画面描述')
  assert.match(dialogs[0], /个人方舟 · ep-override.*个人密钥/)

  await page.locator('[title="批量生成"]').click()
  await page.getByLabel('已有素材').selectOption('全部')
  await click('手动选择')
  await page.locator('.checkList button:enabled').nth(0).click()
  await page.locator('.checkList button:enabled').nth(1).click()
  await select('.popup', '画面').selectOption({ label: '个人方舟 · ep-batch' })
  await page.getByText('个人密钥 2 次').waitFor()
  await click('生成 2 个镜头')
  await page.getByText('生成完成，已保存至任务中心').waitFor()
  assert.match(dialogs.at(-1), /个人方舟 · ep-batch.*2 个任务.*个人密钥/)
  assert.equal(await art.locator('option:checked').textContent(), '个人方舟 · ep-art')
  assert.deepEqual(calls, [
    ['text', profile.id, 'ep-override', 'mock-ark-key'],
    ['image', profile.id, 'ep-batch', 'mock-ark-key'],
    ['image', profile.id, 'ep-batch', 'mock-ark-key'],
  ])
  assert.equal(submissions.length, 3)
  assert.ok(submissions.every(row => row.profileId === profile.id && row.profileVersion === profile.version &&
    row.source === 'personal'))
  assert.ok(submissions[1].batchId && submissions[1].batchId === submissions[2].batchId)
  const defaults = await (await page.request.get(origin + '/api/model-defaults')).json()
  assert.equal(defaults.text.model, 'ep-default')
  assert.equal(defaults.image.model, 'ep-art')
  assert.doesNotMatch(JSON.stringify(submissions), /mock-ark-key/)
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /mock-ark-key/)

  for (const name of ['剧本', '资产']) {
    await page.locator('.rail').getByText(name, { exact: true }).click()
    const picker = page.locator('.lib-properties .route-picker').first()
    await picker.waitFor()
    assert.ok(await picker.evaluate(el => el.scrollWidth <= el.clientWidth &&
      el.querySelector('.route-model').clientWidth >= 100))
  }
  await page.locator('.rail').getByText('分镜', { exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.tile').first().click()
  await page.locator('.inspector [title="模型设置"]').first().click()
  await page.locator('.mg-defaults').waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.ok(await page.locator('.mg-defaults select').evaluateAll(fields =>
    fields.every(field => field.getBoundingClientRect().left >= 0 && field.getBoundingClientRect().right <= innerWidth)))
  assert.deepEqual(errors, [])
  console.log('Browser acceptance passed: personal model setup, defaults, single and batch routing, mobile settings')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
