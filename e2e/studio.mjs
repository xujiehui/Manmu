import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '@manmu/api'
import { blankEpisode, sample, uid } from '../apps/web/src/data.js'

function studioProject() {
  const project = sample()
  const source = project.episodes[0]
  project.episodes = Array.from({ length: 3 }, (_, episode) => ({
    ...blankEpisode(episode + 1),
    script: source.script,
    shots: Array.from({ length: 20 }, (_, i) => ({
      ...source.shots[i % source.shots.length],
      id: uid(),
      duration: 5,
    })),
  }))
  project.episodes[0].shots[1].image = ''
  project.episodes[0].shots[6].image = ''
  return project
}

async function checkGrid(page, ratio, width, height, columns) {
  await page.setViewportSize({ width, height })
  const frames = page.locator('.tile .still')
  await frames.first().waitFor()
  const sizes = await frames.evaluateAll((nodes) =>
    nodes.map((node) => {
      const { top, width, height } = node.getBoundingClientRect()
      return { top, width, height }
    }),
  )
  const label = width + 'px · ' + ratio
  assert.equal(sizes.length, 20, label + ' shot count')
  assert.equal(sizes.filter((s) => Math.abs(s.top - sizes[0].top) < 1).length, columns, label + ' columns')
  const [w, h] = ratio.split(':').map(Number)
  for (const size of sizes) {
    assert.ok(size.width > 0 && Math.abs(size.height - (size.width * h) / w) < 1, label + ' frame ratio')
  }
}

async function checkCompact(page, width, height) {
  await page.setViewportSize({ width, height })
  const nav = page.locator('.rail')
  await nav.getByText('分镜', { exact: true }).waitFor()
  assert.ok(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), width + 'px navigation')
  await page.locator('.tile').first().click()
  const inspector = page.locator('.showPanel .inspector')
  await inspector.waitFor()
  const box = await inspector.boundingBox()
  assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
  await inspector.locator('[title="收起属性"]').click()
  await inspector.waitFor({ state: 'hidden' })
  if (width === 390) {
    await nav.getByText('更多', { exact: true }).click()
    await page.getByRole('dialog', { name: '更多工作区' }).getByText('剧本', { exact: true }).click()
  } else {
    await nav.getByText('剧本', { exact: true }).click()
  }
  await page.getByPlaceholder('输入小说或剧本正文…').waitFor()
  await nav.getByText('分镜', { exact: true }).click()
  await page.locator('.tile').first().waitFor()
}

const dir = await mkdtemp(join(tmpdir(), 'manmu-studio-'))
const app = await createApp({ env: { MANMU_DATA: dir } })
const server = app.listen(0, '127.0.0.1')
let browser
try {
  await once(server, 'listening')
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
  const page = await browser.newPage({
    baseURL: 'http://127.0.0.1:' + server.address().port,
    viewport: { width: 1440, height: 900 },
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(9000)
  const auth = await page.request.post('/api/register', {
    data: { username: 'creator', password: crypto.randomUUID() },
  })
  assert.ok(auth.ok())
  const created = await page.request.post('/api/projects', { data: { data: studioProject() } })
  assert.ok(created.ok())
  await page.goto('/')
  await page.locator('.rail').getByText('分镜', { exact: true }).click()

  for (const [ratio, wide, compact] of [
    ['16:9', 3, 3],
    ['1:1', 4, 4],
    ['9:16', 6, 5],
  ]) {
    if (ratio !== '16:9') {
      await page.locator('.rail [title="项目设置"]').click()
      const settings = page.getByRole('dialog', { name: '项目设置' })
      await settings.locator('input[name="ratio"][value="' + ratio + '"]').check()
      await settings.getByText('保存设置', { exact: true }).click()
      await settings.waitFor({ state: 'hidden' })
    }
    await checkGrid(page, ratio, 1440, 900, wide)
    await checkGrid(page, ratio, 1280, 800, compact)
  }

  const bar = (title) => page.locator('.bar [title="' + title + '"]')
  await page.locator('.tile[aria-label="镜头 03"]').click()
  await bar('单镜精修').click()
  await page.locator('.focusStage').waitFor()
  await bar('故事板').click()
  await page.locator('.tile.selected[aria-label="镜头 03"]').waitFor()
  await page.locator('.tile[aria-label="镜头 18"]').click()
  const scrollTop = () => page.locator('.boardScroll').evaluate((el) => el.scrollTop)
  const before = await scrollTop()
  assert.ok(before > 0)
  await bar('单镜精修').click()
  await page.locator('.focusStage').getByText('原素材').click()
  await page.locator('.sourceFrame img').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.tile.selected[aria-label="镜头 18"]').waitFor()
  assert.equal(await scrollTop(), before)
  await bar('筛选').click()
  await page.getByRole('dialog').getByText('缺少画面', { exact: true }).click()
  assert.equal(await page.locator('.tile').count(), 2)
  await bar('批量生成').click()
  const batch = page.getByRole('dialog', { name: '批量生成' })
  await batch.waitFor()
  assert.deepEqual(await batch.locator('.checkList button').allTextContents(), ['02', '07'])
  // Including previously generated shots must not widen the storyboard filter.
  await batch.locator('select').nth(1).selectOption('全部')
  await batch.getByText('生成 2 个镜头', { exact: true }).waitFor()
  await batch.getByText('手动选择').click()
  const zero = batch.getByRole('button', { name: '生成 0 个镜头' })
  assert.ok(await zero.isDisabled())
  const second = batch.locator('.checkList').getByText('02', { exact: true })
  await second.click()
  await batch.getByText('生成 1 个镜头', { exact: true }).waitFor()
  await second.click()
  assert.ok(await zero.isDisabled())
  await batch.getByText('本集全部').click()
  await batch.getByText('生成 20 个镜头', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.reload()
  await checkCompact(page, 900, 600)
  await checkCompact(page, 390, 844)
  assert.deepEqual(errors, [])
  console.log('Studio: three aspect ratios, focus mode, filtered batch and compact navigation passed')
} finally {
  await browser?.close()
  await new Promise((resolve) => server.close(resolve))
  await app.locals.close()
  await rm(dir, { recursive: true, force: true })
}
