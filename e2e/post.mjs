import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'
import { ffmpeg } from '../packages/media/media-process.mjs'

const dir = await mkdtemp(join(tmpdir(), 'manmu-post-'))
const app = await createApp({ env: { MANMU_DATA: dir } })
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1366, height: 845 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(origin)
  const cut = page.locator('.rail').getByText('剪辑', { exact: true })
  await cut.waitFor()
  const [project] = await (await page.request.get(origin + '/api/projects')).json()
  const url = origin + '/api/projects/' + project.id
  await writeFile(join(dir, 'silence.pcm'), Buffer.alloc(48000 * 2))
  await ffmpeg(['-f', 's16le', '-ac', '2', '-ar', '48000', '-i', 'silence.pcm', 'test.wav'], { cwd: dir })
  const audio = await page.request.post(url + '/files', {
    headers: { 'Content-Type': 'audio/wav' }, data: await readFile(join(dir, 'test.wav')),
  })
  const episode = project.data.episodes[0]
  episode.music = (await audio.json()).url
  episode.musicVolume = 0.5
  const shot = episode.shots[0]
  Object.assign(shot, { dialogue: '字幕预览', audio: episode.music, volume: 1 })
  assert.ok((await page.request.put(url, { data: project })).ok())
  await page.reload()
  await cut.click()
  await page.getByLabel('运镜').selectOption('关键帧')
  await page.getByText('结束帧', { exact: true }).click()
  await page.getByLabel('关键帧缩放').press('End')
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.tl-picture')).transform.startsWith('matrix(2.99'))
  await page.getByText('起始帧', { exact: true }).click()
  assert.equal(await page.getByLabel('关键帧缩放').inputValue(), '100')
  const caption = page.locator('canvas.tl-sub')
  await caption.waitFor()
  await page.getByLabel('本集字幕样式').selectOption('gold')
  await page.waitForFunction(() => {
    const ctx = document.querySelector('canvas.tl-sub')?.getContext('2d')
    return ctx?.fillStyle === '#ffdc78' && ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data.some(v => v)
  })
  const saved = page.waitForResponse(res => res.url() === url && res.ok() && res.request().method() === 'PUT' &&
    res.request().postDataJSON().data.episodes[0].musicDuck)
  await page.getByLabel('配乐自动避让人声').check()
  await page.waitForFunction(() => document.querySelector('.tl-frame audio[loop]')?.volume === 0.15)
  await saved
  await page.locator('.exportBtn').click()
  const panel = page.locator('.exportFlow')
  await panel.getByLabel('分辨率').selectOption('540')
  await panel.getByLabel('目标码率').selectOption('3')
  await panel.getByLabel('封面镜头').selectOption(shot.id)
  await page.setViewportSize({ width: 375, height: 765 })
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await panel.getByLabel('确认以未审版本导出').check()
  const submitted = page.waitForRequest(req => req.url() === origin + '/api/jobs' && req.method() === 'POST')
  await panel.getByRole('button', { name: '开始导出' }).click()
  const { input } = (await submitted).postDataJSON()
  assert.deepEqual([input.height, input.bitrate, input.coverShotId], [540, 3, shot.id])
  assert.deepEqual(errors, [])
  console.log('Timeline caption pixels, ducking, saved settings and mobile MP4 controls passed')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
