import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createCanvas } from '@napi-rs/canvas'
import { createApp } from '@manmu/api'

const dir = await mkdtemp(join(tmpdir(), 'manmu-characters-'))
const calls = []
const app = await createApp({
  env: { MANMU_DATA: dir, OPENAI_API_KEY: 'mock-retouch' },
  generate: async ({ payload, outputDir }) => {
    calls.push(payload)
    const path = join(outputDir, 'output.png')
    const tiny = createCanvas(31, 17)
    const ctx = tiny.getContext('2d')
    ctx.fillStyle = '#d53345'
    ctx.fillRect(0, 0, tiny.width, tiny.height)
    await writeFile(path, tiny.toBuffer('image/png'))
    return { path }
  },
})
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.setDefaultTimeout(9000)
  const origin = 'http://127.0.0.1:' + server.address().port
  assert.ok((await page.request.post(origin + '/api/register', {
    data: { username: 'retouch-test', password: 'test-password' },
  })).ok())
  await page.goto(origin)
  const hit = name => page.getByRole('button', { name, exact: true }).first().click()
  const saved = check => page.waitForResponse(res => res.request().method() === 'PUT' &&
    res.ok() && check(res.request().postDataJSON().data)).then(res => res.json())
  await page.locator('.rail').getByText('资产', { exact: true }).click()
  await hit('角色设定')
  const dialog = page.getByRole('dialog')
  const age = dialog.getByLabel('年龄')
  await age.fill('25')
  await dialog.getByLabel('性格').fill('沉稳')
  await dialog.locator('.ch-views input').first().setInputFiles('apps/web/public/art/1.jpg')
  await dialog.locator('.ch-views img').first().waitFor()
  await hit('表情与服装')
  await hit('添加表情')
  await dialog.getByLabel('表情名称 1').fill('微笑')
  await page.setViewportSize({ width: 340, height: 780 })
  assert.equal(await dialog.evaluate(el => el.scrollWidth - el.clientWidth), 0)
  await hit('查看影响')
  assert.ok(await dialog.locator('.ch-impact').count() > 0)
  const updates = saved(data => data?.assets[0].character?.age === '25')
  await hit('保存设定')
  const { data } = await updates
  assert.equal(data.assets[0].character.expressions[0].name, '微笑')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.reload()
  await hit('角色设定')
  assert.equal(await age.inputValue(), '25')
  await hit('历史版本')
  await hit('恢复此版')
  assert.equal(await age.inputValue(), '')
  page.once('dialog', d => d.accept())
  await hit('取消')
  await page.locator('.rail').getByText('分镜', { exact: true }).click()
  await hit('画面精修')
  const canvas = dialog.locator('canvas')
  await page.waitForFunction(() => document.querySelector('.rt-view canvas')?.width > 300)
  const center = () => canvas.evaluate(el =>
    Array.from(el.getContext('2d').getImageData(el.width / 2, el.height / 2, 1, 1).data))
  const original = await center()
  const stroke = [98, 230, 189, 255]
  const expectPixel = pixel => page.waitForFunction(expected => {
    const el = document.querySelector('.rt-view canvas')
    const actual = el.getContext('2d').getImageData(el.width / 2, el.height / 2, 1, 1).data
    return expected.every((v, i) => v === actual[i])
  }, pixel)
  await canvas.click()
  await expectPixel(stroke)
  await hit('撤销笔画')
  await expectPixel(original)
  await hit('重做笔画')
  await expectPixel(stroke)
  await dialog.getByLabel('原图对照').press('End')
  await expectPixel(original)
  const version = saved(p => p?.episodes[0].shots[0].image.startsWith('/api/files/'))
  await hit('保存为新版本')
  const shot = (await version).data.episodes[0].shots[0]
  assert.equal(shot.imageVersions[1], data.episodes[0].shots[0].image)
  const savedPixel = await page.evaluate(async url => {
    const image = new Image()
    image.src = url
    await image.decode()
    const context = document.createElement('canvas').getContext('2d')
    context.drawImage(image, -Math.floor(image.width / 2), -Math.floor(image.height / 2))
    return Array.from(context.getImageData(0, 0, 1, 1).data)
  }, shot.image)
  assert.deepEqual(savedPixel, stroke)
  const sent = []
  page.on('request', req => {
    if (req.method() === 'POST' && /\/(jobs|files)$/.test(req.url())) sent.push(req.url())
  })
  await hit('画面精修')
  await page.waitForFunction(() => document.querySelector('.rt-view canvas')?.width > 300)
  await hit('AI 重绘')
  await canvas.click()
  await dialog.getByLabel('重绘描述').fill('水面的波纹')
  assert.ok(await dialog.getByRole('button', { name: '重绘为新版本' }).isEnabled(), await dialog.innerText())
  const declined = page.waitForEvent('dialog').then(d => d.dismiss())
  await hit('重绘为新版本')
  await declined
  assert.deepEqual(sent, [])
  page.once('dialog', async d => {
    assert.match(d.message(), /10 点/)
    await d.accept()
  })
  const generated = saved(p => p?.episodes[0].shots[0].imageVersions?.[1] === shot.image)
  await hit('重绘为新版本')
  const result = (await generated).data.episodes[0].shots[0]
  assert.equal(result.imageVersions[2], shot.imageVersions[1])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].reference, shot.image)
  assert.equal(calls[0].prompt, '水面的波纹')
  const check = await page.evaluate(async urls => {
    const [source, mask, output] = await Promise.all(urls.map(async url => {
      const image = new Image()
      image.src = url
      await image.decode()
      const el = document.createElement('canvas')
      el.width = image.width
      el.height = image.height
      const ctx = el.getContext('2d')
      ctx.drawImage(image, 0, 0)
      return ctx.getImageData(0, 0, el.width, el.height)
    }))
    let protectedChanges = 0
    for (let i = 0; i < mask.data.length; i += 4) {
      if (mask.data[i + 3] !== 255) continue
      for (let j = i; j < i + 4; j++) if (source.data[j] !== output.data[j]) protectedChanges++
    }
    const index = (Math.floor(source.height / 2) * source.width + Math.floor(source.width / 2)) * 4
    return {
      sameSize: source.width === output.width && source.height === output.height,
      alpha: [mask.data[3], mask.data[index + 3]], protectedChanges,
      center: [...output.data.slice(index, index + 4)],
    }
  }, [shot.image, calls[0].mask, result.image])
  assert.deepEqual(check, { sameSize: true, alpha: [255, 0], protectedChanges: 0, center: [213, 51, 69, 255] })
  assert.deepEqual(errors, [])
  console.log('Character center: versioning, references, mobile, local retouch and confirmed mask editing passed')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
