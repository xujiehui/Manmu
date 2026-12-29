import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'
import { inspectMedia } from '@manmu/media/process'

const dir = await mkdtemp(join(tmpdir(), 'manmu-e2e-'))
const app = await createApp({ env: { MANMU_DATA: dir } })
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1260, height: 782 } })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(9000)
  const hit = (v) => page.getByText(v, { exact: true }).first().click()
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.locator('.rail').getByText('分镜', { exact: true }).click()
  await page.locator('.tile').nth(3).click()
  const saved = page.waitForResponse((res) => res.request().method() === 'PUT' && res.ok())
  await page.locator('.prompt').fill('镜头测试：单镜修改。')
  await saved
  await page.reload()
  assert.equal(await page.locator('.prompt').inputValue(), '镜头测试：单镜修改。')
  for (const name of ['审片', '剪辑', '配音', '资产', '剧本', '分镜']) {
    await page.locator('.rail').getByText(name, { exact: true }).click()
  }
  await page.locator('.appHeader [title="预览"]').click()
  await page.locator('.previewPane').waitFor()
  await page.keyboard.press('Escape')
  if (process.platform === 'darwin') {
    await page.locator('.insTabs').getByText('配音').click()
    await hit('生成配音')
    await page.locator('.props audio').waitFor({ timeout: 20000 })
  }
  const preflight = page.waitForResponse((res) => res.url().includes('/preflight?format=mp4&fps=24'))
  await hit('导出')
  assert.equal((await preflight).status(), 200)
  await page.locator('.preflight [aria-expanded="false"]').click()
  assert.ok((await page.locator('.preflightIssues li').count()) > 3)
  assert.ok(await page.getByRole('button', { name: '开始导出' }).isDisabled())
  await page.getByLabel('确认以未审版本导出').check()
  await hit('开始导出')
  const file = page.locator('.taskLine [download$=".mp4"]')
  await file.waitFor({ timeout: 120000 })
  const [download] = await Promise.all([page.waitForEvent('download'), file.click()])
  const info = await inspectMedia(await download.path())
  assert.equal(info.streams[0].width, 1920)
  assert.equal(info.streams[0].height, 1080)
  assert.equal(info.streams[1].codec_name, 'aac')
  assert.ok(Math.abs(+info.format.duration - 48) < 0.1)
  await page.keyboard.press('Escape')
  if (process.platform === 'darwin') {
    const dialogue = page.locator('.props textarea.prompt')
    const original = await dialogue.inputValue()
    const audio = page.locator('.props audio')
    const first = await audio.getAttribute('src')
    await dialogue.fill('换一句新的台词。')
    await page.getByText('台词或配音设置已修改').waitFor()
    await hit('生成配音')
    await page.locator('.props audio:not([src="' + first + '"])').waitFor({ timeout: 20000 })
    await page.locator('.insHead [title="历史版本"]').click()
    await page.locator('.audioTake').getByText(original, { exact: true }).waitFor()
    await hit('使用此版')
    await page.getByText('台词或配音设置已修改').waitFor()
    assert.equal(await audio.getAttribute('src'), first)
    await dialogue.fill(original)
    await page.getByText('台词或配音设置已修改').waitFor({ state: 'hidden' })
    const file = await page.request.get(new URL(first, page.url()).href)
    await page
      .locator('input[accept="audio/*"]')
      .setInputFiles({ name: 'offline.mp3', mimeType: 'audio/mpeg', buffer: await file.body() })
    await page.getByText('录音内容待核对').waitFor()
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.request().postData()?.includes('"confirmed"') && r.ok(),
    )
    await hit('已试听，确认匹配')
    await saved
    await page.reload()
    await page.locator('.insTabs').getByText('配音').click()
    await audio.waitFor()
    assert.equal(await page.getByText('录音内容待核对').count(), 0)
    const uploaded = await audio.getAttribute('src')
    const submitted = page.waitForResponse(
      (r) => r.url().endsWith('/api/jobs') && r.request().method() === 'POST' && r.ok(),
    )
    await hit('生成配音')
    await submitted
    await dialogue.fill('录音提交后临时改词。')
    await page.locator('.genFooter button:enabled').waitFor({ timeout: 20000 })
    assert.equal(await audio.getAttribute('src'), uploaded)
    await page.getByText('台词或配音设置已修改').waitFor()
  }
  await page.locator('.rail').getByText('项目').click()
  await hit('新建项目')
  await page.getByPlaceholder('输入漫剧名称').fill('漫幕测试')
  await hit('创建项目')
  await page
    .getByPlaceholder('输入小说或剧本正文…')
    .fill('【书房】\n△晨光从窗子照进来。\n小明：这就是传说中的魔法吗？')
  await hit('转为分镜')
  await hit('创建分镜')
  await page.locator('.tile').first().waitFor()
  await page.locator('input[type=file][accept="image/*"]').setInputFiles('apps/web/public/art/1.jpg')
  await page.locator('.tile img').first().waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.appHeader [title="导出"]').click()
  const missing = page.getByText('第 2 镜：缺少画面', { exact: true })
  await missing.waitFor()
  const submit = page.getByRole('button', { name: '开始导出' })
  assert.equal(await submit.isDisabled(), true)
  await missing.click()
  await page.locator('.tile.selected[aria-label="镜头 02"]').waitFor()
  await page.locator('.appHeader [title="导出"]').click()
  await page.locator('.popup select').first().selectOption('srt')
  await page.getByText('检查通过', { exact: true }).waitFor()
  assert.equal(await submit.isEnabled(), true)
  await submit.click()
  await page.locator('.taskLine [download$=".srt"]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.tile').first().click()
  await page.locator('.showPanel .insHead').waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.deepEqual(errors, [])
  console.log(
    'Browser acceptance passed: autosave, navigation, preview, preflight, MP4, script, upload, SRT, mobile inspector',
  )
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
