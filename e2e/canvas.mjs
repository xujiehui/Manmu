import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'
import { ffmpeg } from '@manmu/media/process'

const dir = await mkdtemp(join(tmpdir(), 'manmu-canvas-'))
const calls = []
const textResponse = Promise.withResolvers()
const app = await createApp({
  env: { MANMU_DATA: dir, OPENAI_API_KEY: 'mock-image', GEMINI_API_KEY: 'mock-video' },
  generate: async ({ kind, payload, outputDir }) => {
    calls.push({ kind, payload })
    if (kind === 'text') return textResponse.promise
    if (kind === 'image') {
      const path = join(outputDir, 'frame.jpg')
      await copyFile('apps/web/public/art/3.jpg', path)
      return { path }
    }
    const path = join(outputDir, 'scene.mp4')
    await ffmpeg(['-loop', '1', '-i', 'apps/web/public/art/3.jpg', '-vf', 'scale=320:180',
      '-t', '1', '-pix_fmt', 'yuv420p', path])
    return { path }
  },
})
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  page.setDefaultTimeout(12000)
  const errors = [], dialogs = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('dialog', dialog => {
    dialogs.push(dialog.message())
    return dialog.accept()
  })
  const node = id => page.locator('.react-flow__node[data-id="' + id + '"]')
  const inspector = page.locator('.canvas-inspector')
  const close = () => inspector.getByRole('button', { name: '关闭属性' }).click()
  const register = await page.request.post(origin + '/api/register', {
    data: { username: 'canvas-test', password: 'test-password' },
  })
  assert.ok(register.ok())
  await page.goto(origin)
  await page.locator('.rail').getByText('画布', { exact: true }).click()
  await node('idea').waitFor()
  const [project] = await (await page.request.get(origin + '/api/projects')).json()
  const url = origin + '/api/projects/' + project.id
  const saved = predicate => page.waitForResponse(res => res.url() === url && res.ok() &&
    res.request().method() === 'PUT' && predicate(res.request().postDataJSON().data)).then(res => res.json())
  const moved = saved(data => data.canvas.nodes.idea.x !== 0)
  const header = node('idea').locator('header')
  await header.hover()
  const { x, y, width, height } = await header.boundingBox()
  await page.mouse.down()
  await page.mouse.move(x + width / 2 + 48, y + height / 2 + 24, { steps: 12 })
  await page.mouse.up()
  const afterMove = await moved
  assert.equal(afterMove.data.canvas.nodes.frame.x, project.data.canvas.nodes.frame.x)
  const prompt = '清晨，阳光照亮港口的帆船。'
  await node('idea').click()
  const edited = saved(data => data.canvas.nodes.idea.prompt === prompt)
  await inspector.getByLabel('文本内容').fill(prompt)
  await edited
  await page.reload()
  await node('idea').click()
  assert.equal(await inspector.getByLabel('文本内容').inputValue(), prompt)
  await close()
  await node('frame').click()
  assert.equal(await inspector.locator('.ci-links button').count(), 2)
  const detached = saved(data => !data.canvas.edges.a)
  await inspector.locator('.ci-links').getByRole('button', { name: '断开连接' }).first().click()
  assert.equal(Object.keys((await detached).data.canvas.edges).length, 2)
  await close()
  const source = node('idea').locator('.react-flow__handle.source')
  const target = node('frame').locator('.react-flow__handle.target')
  await source.hover()
  const socket = await target.boundingBox()
  const attached = saved(data => Object.values(data.canvas.edges).some(edge =>
    edge.source === 'idea' && edge.target === 'frame'))
  await page.mouse.down()
  await page.mouse.move(socket.x + socket.width / 2, socket.y + socket.height / 2, { steps: 10 })
  await page.mouse.up()
  assert.equal(Object.keys((await attached).data.canvas.edges).length, 3)
  await node('frame').click()
  assert.equal(await inspector.locator('.ci-links button').count(), 2)
  assert.equal(calls.length, 0)

  const rendered = saved(data => data.canvas.nodes.frame.current !== 'original')
  await inspector.getByRole('button', { name: /生成图片/ }).click()
  const { frame, character } = (await rendered).data.canvas.nodes
  const image = frame.results.find(r => r.id === frame.current)
  assert.match(image.url, /^\/api\/files\//)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].kind, 'image')
  assert.equal(calls[0].payload.prompt, prompt + '\n' + frame.prompt)
  assert.equal(calls[0].payload.reference, character.results[0].url)
  assert.match(dialogs.at(-1), /OpenAI/)
  await close()
  await node('scene').click()
  const filmed = saved(data => !!data.canvas.nodes.scene.current)
  await inspector.getByRole('button', { name: /生成视频/ }).click()
  const { scene } = (await filmed).data.canvas.nodes
  const video = scene.results.find(r => r.id === scene.current)
  assert.match(video.url, /\.mp4$/)
  assert.equal(calls[1].kind, 'video')
  assert.equal(calls[1].payload.reference, image.url)
  assert.match(dialogs.at(-1), /Gemini/)
  await inspector.getByRole('button', { name: '应用到分镜' }).click()
  const shot = project.data.episodes[0].shots[0]
  await page.getByLabel('目标镜头').selectOption(shot.id)
  const applied = saved(data => data.episodes[0].shots[0].video === video.url)
  await page.getByRole('button', { name: '确认应用' }).click()
  assert.equal((await applied).data.episodes[0].shots[0].image, shot.image)
  await close()
  const added = saved(data => Object.keys(data.canvas.nodes).length === 5)
  await page.locator('.canvas-space').getByRole('button', { name: '添加文本', exact: true }).click()
  const withText = await added
  assert.equal(Object.values(withText.data.canvas.nodes).filter(n => n.kind === 'text').length, 2)
  await page.setViewportSize({ width: 390, height: 844 })
  await inspector.waitFor()
  const bounds = await inspector.boundingBox()
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)

  // Reload during generation. A recovered task must attach exactly once without a second charge.
  await page.setViewportSize({ width: 1440, height: 920 })
  await close()
  await page.locator('.canvas-space').getByRole('button', { name: '添加AI 文案', exact: true }).click()
  await inspector.getByLabel('提示词').fill('写一句开场白')
  await inspector.getByRole('button', { name: /生成文案/ }).click()
  await page.waitForFunction(() => Object.keys(localStorage).some(key =>
    key.endsWith(':pending') && Object.keys(JSON.parse(localStorage.getItem(key))).length))
  await page.reload()
  await node('frame').waitFor()
  const restored = saved(data => Object.values(data.canvas.nodes).some(n =>
    n.kind === 'copy' && n.results[0]?.text === '模拟文案'))
  textResponse.resolve({ text: '模拟文案' })
  const latest = await restored
  assert.equal(calls.filter(c => c.kind === 'text').length, 1)

  // Reload an isolated high-density fixture to exercise node rendering and edge geometry.
  await page.goto('about:blank')
  const canvas = { version: 1, nodes: {}, edges: {} }
  for (let i = 0; i < 100; i++) {
    const id = 'n' + i
    canvas.nodes[id] = { id, kind: 'copy', title: '节点 ' + i, prompt: '文案', results: [],
      x: (i % 10) * 330, y: Math.floor(i / 10) * 250 }
  }
  for (let i = 0; i < 150; i++) {
    const id = 'e' + i
    canvas.edges[id] = { id, source: 'n' + (i % 50), target: 'n' + (50 + Math.floor(i / 3)), order: i }
  }
  const replacement = await page.request.put(url, {
    data: { revision: latest.revision, data: { ...latest.data, canvas } },
  })
  assert.ok(replacement.ok())
  const baseline = await replacement.json()
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.goto(origin)
  await page.locator('.react-flow__node').nth(99).waitFor({ state: 'attached' })
  await page.locator('.react-flow__edge-path').nth(149).waitFor({ state: 'attached' })
  await page.getByRole('button', { name: '适配画布', exact: true }).click()
  await page.waitForFunction(() => {
    const pane = document.querySelector('.react-flow__pane').getBoundingClientRect()
    return [...document.querySelectorAll('.react-flow__node')].every(node => {
      const box = node.getBoundingClientRect()
      return box.left >= pane.left && box.right <= pane.right && box.top >= pane.top && box.bottom <= pane.bottom
    })
  })
  await page.getByRole('button', { name: '平移', exact: true }).click()
  const pane = page.locator('.react-flow__pane')
  await pane.hover({ position: { x: 60, y: 150 } })
  const start = await node('n0').boundingBox()
  const field = await pane.boundingBox()
  await page.mouse.down()
  await page.mouse.move(field.x + 115, field.y + 185, { steps: 8 })
  await page.mouse.up()
  const panned = await node('n0').boundingBox()
  assert.ok(panned.x - start.x > 35 && panned.y - start.y > 20)
  await page.locator('.cn-zoom').getByRole('button', { name: '放大', exact: true }).click()
  await page.waitForFunction(width =>
    document.querySelector('.react-flow__node[data-id=n0]').getBoundingClientRect().width > width, panned.width)
  assert.equal((await (await page.request.get(url)).json()).revision, baseline.revision)
  assert.equal(calls.length, 3)
  assert.deepEqual(errors, [])
  console.log('Canvas: drag, reconnect, autosave, manual generation, shot assignment, mobile and 100-node fit/pan/zoom passed')
} finally {
  textResponse.resolve({ text: '模拟文案' })
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
