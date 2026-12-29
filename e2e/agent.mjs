import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'

const dir = await mkdtemp(join(tmpdir(), 'manmu-agent-'))
const calls = []
const app = await createApp({
  env: { MANMU_DATA: dir, OPENAI_API_KEY: 'mock-agent' },
  generate: async ({ kind, outputDir, payload }) => {
    calls.push({ kind, payload })
    if (kind === 'image') {
      const path = join(outputDir, 'frame.jpg')
      await copyFile('apps/web/public/art/3.jpg', path)
      return { path }
    }
    const actions = calls.length === 1 ? [
      { tool: 'create_nodes', nodes: [{ id: 'newImage', kind: 'image', title: '测试结果', prompt: '海边' }] },
      { tool: 'generate_node', nodeId: 'newImage' },
    ] : [{ tool: 'delete_nodes', nodeIds: ['idea'] }]
    return { text: JSON.stringify({ reply: '海边场景', actions }) }
  },
})
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  page.setDefaultTimeout(10000)
  const errors = [], actions = [], dialogs = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('dialog', dialog => {
    dialogs.push(dialog.message())
    return dialog.accept()
  })
  page.on('request', req => {
    if (req.url().includes('/api/agent/actions/')) actions.push(req.url().split('/').at(-1))
  })
  assert.ok((await page.request.post(origin + '/api/register', {
    data: { username: 'agent-test', password: 'test-password' },
  })).ok())
  await page.goto(origin)
  await page.locator('.rail').getByText('画布', { exact: true }).click()
  const idea = page.locator('.react-flow__node[data-id="idea"]')
  await idea.waitFor()
  const project = async () => (await (await page.request.get(origin + '/api/projects')).json())[0]
  const before = await project()
  const button = name => page.getByRole('button', { name, exact: true })
  const panel = page.locator('.canvas-agent')
  const send = async text => {
    await panel.getByLabel('画布指令').fill(text)
    await button('发送消息').click()
  }
  await button('AI Agent').click()
  await send('创建海边图片节点，建议生成')
  const generate = button('生成 测试结果')
  await generate.waitFor()
  const created = await project()
  const matches = Object.values(created.data.canvas.nodes).filter(n => n.title === '测试结果')
  assert.equal(matches.length, 1)
  assert.equal(created.revision, before.revision + 1)
  assert.deepEqual(actions, ['confirm'])
  assert.deepEqual(calls.map(c => c.kind), ['text'])

  await send('删除创意节点')
  await button('确认应用').waitFor()
  assert.equal((await project()).revision, created.revision)
  await button('取消操作').click()
  await panel.getByText('已取消', { exact: true }).waitFor()
  assert.equal((await project()).revision, created.revision)
  await send('确认删除创意节点')
  await button('确认应用').click()
  await idea.waitFor({ state: 'detached' })
  assert.ok(!(await project()).data.canvas.nodes.idea)
  const saved = () => page.waitForResponse(res => res.url() === origin + '/api/projects/' + before.id &&
    res.request().method() === 'PUT' && res.ok()).then(res => res.json())
  const undone = saved()
  await button('撤销更改').click()
  assert.deepEqual((await undone).data.canvas, created.data.canvas)
  assert.deepEqual(actions, ['confirm', 'cancel', 'confirm'])
  assert.deepEqual(calls.map(c => c.kind), ['text', 'text', 'text'])

  const generated = saved()
  await generate.click()
  await generate.waitFor({ state: 'hidden' })
  assert.equal((await generated).data.canvas.nodes[matches[0].id].results.length, 1)
  assert.equal(calls.at(-1).payload.prompt, '海边')
  assert.ok(dialogs.some(message => message.includes('10 点')))

  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await idea.waitFor()
  if (!await panel.isVisible()) await button('AI Agent').click()
  await panel.locator('.ca-turn').nth(2).waitFor()
  const bounds = await panel.boundingBox()
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 844)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.equal(await generate.count(), 0)
  assert.deepEqual(actions, ['confirm', 'cancel', 'confirm'])
  assert.deepEqual(calls.map(c => c.kind), ['text', 'text', 'text', 'image'])
  assert.deepEqual(errors, [])
  console.log('Agent: auto-apply once, confirm/cancel, undo, manual generation and mobile history passed')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
