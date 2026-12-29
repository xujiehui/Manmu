import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { createApp } from '@manmu/api'
import { _electron as electron } from 'playwright'

const executablePath = process.env.MANMU_TEST_EXECUTABLE || undefined
const artifacts = process.env.MANMU_TEST_ARTIFACTS
const dist = executablePath
  ? join(dirname(resolve(executablePath)), process.platform === 'darwin' ? '../Resources' : 'resources', 'app/web')
  : join(import.meta.dirname, '../web/dist')
await access(join(dist, 'index.html'))
if (artifacts) await mkdir(artifacts, { recursive: true })

const root = await mkdtemp(join(tmpdir(), 'manmu-workspaces-'))
const profile = join(root, 'profile')
const local = { name: 'local', dir: join(root, 'local') }
const remotes = []
const timeout = 15000
const prompt = '.inspector textarea.prompt'
const video = artifacts && process.env.MANMU_TEST_VIDEO === '1'
const fps = 6
let frame = 0

// Electron's built-in Playwright recorder can block packaged app startup.
// Sample just the latest window in this isolated app, never the host screen.
function record(client) {
  let pending, failure
  const timer = setInterval(() => {
    const page = client.windows().at(-1)
    if (pending || failure || !page || page.isClosed() || page.url() === 'about:blank') return
    pending = page.screenshot({ type: 'jpeg', quality: 90, scale: 'css', timeout: 2000 })
      .catch(error => {
        if (!page.isClosed() && page === client.windows().at(-1)) throw error
      })
      .then(buffer => {
        if (buffer) return writeFile(join(root, 'frame-' + frame++ + '.jpg'), buffer)
      })
      .catch(error => { failure = error })
      .finally(() => { pending = null })
  }, 1000 / fps)
  return async () => {
    clearInterval(timer)
    await pending
    if (failure) throw failure
  }
}

async function encodeVideo() {
  assert.ok(frame > 0, 'No Electron frames captured')
  const { default: ffmpeg } = await import('@ffmpeg-installer/ffmpeg')
  const output = join(artifacts, (process.platform === 'darwin' ? 'mac' : process.platform) + '-workspace.mp4')
  await promisify(execFile)(ffmpeg.path, [
    '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', join(root, 'frame-%d.jpg'),
    '-vf', 'scale=1440:900:force_original_aspect_ratio=decrease,pad=1440:900:(ow-iw)/2:(oh-ih)/2:color=0x111214,setsar=1',
    '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', output,
  ])
  console.log('Electron: ' + frame + ' frames captured in ' + output)
}

async function remote(name) {
  const app = await createApp({ dist, env: { HOST: '127.0.0.1', MANMU_DATA: join(root, name) } })
  let server
  const workspace = {
    name,
    async start() {
      server = app.listen(workspace.port || 0, '127.0.0.1')
      await once(server, 'listening')
      workspace.port = server.address().port
      workspace.origin = 'http://127.0.0.1:' + workspace.port
    },
    async stop() {
      if (!server?.listening) return
      const stopped = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await stopped
    },
    async close() {
      await workspace.stop()
      await app.locals.close()
    },
  }
  remotes.push(workspace)
  await workspace.start()
  return workspace
}

async function launch(run) {
  const client = await electron.launch({
    executablePath,
    args: ['--user-data-dir=' + profile, ...(executablePath ? [] : [import.meta.dirname])],
    timeout: 20000,
    env: {
      ...process.env, MANMU_DATA: local.dir, MANMU_STANDALONE: '', MANMU_SERVER_URL: '',
      MANMU_ADMIN_USERNAME: '', MANMU_ADMIN_PASSWORD: '', MANMU_SECURE_COOKIE: '',
      MANMU_INITIAL_CREDITS: '300', OPENAI_API_KEY: '', GEMINI_API_KEY: '',
    },
  })
  const stop = video ? record(client) : null
  try {
    client.context().setDefaultTimeout(timeout)
    const first = await client.firstWindow({ timeout })
    const userData = await client.evaluate(({ app }) => app.getPath('userData'))
    assert.equal(await realpath(userData), await realpath(profile))
    await run(client, first)
  } finally {
    try {
      await stop?.()
    } finally {
      await client.close()
    }
  }
}

async function capture(page, name) {
  if (artifacts) await page.screenshot({ path: join(artifacts, name + '.png'), animations: 'disabled' })
  if (video) await delay(900)
}

async function check(client, page, workspace, name) {
  await page.locator('.projectName').waitFor()
  if (await page.locator('.ov-root').count()) await page.locator('.rail').getByText('分镜', { exact: true }).click()
  const { origin, host } = new URL(page.url())
  const source = page.locator('button.workspaceSource')
  await source.waitFor()
  assert.equal(await source.locator('span').textContent(), workspace === local ? '本机工作区' : host)
  assert.equal(await source.getAttribute('title'), '切换工作区 · ' + origin)
  const win = await client.browserWindow(page)
  const partition = await win.evaluate(window => window.webContents.session.storagePath)
  await win.dispose()
  assert.ok(partition, 'Workspace must use a persistent session')
  const storage = await realpath(partition)
  assert.equal(dirname(storage), join(await realpath(profile), 'Partitions'))
  if (workspace === local) {
    await access(join(local.dir, 'studio.sqlite'))
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.ok(remotes.every(remote => origin !== remote.origin))
  } else {
    assert.equal(origin, workspace.origin)
  }
  if (!await page.locator(prompt).isVisible()) await page.locator('.tile').first().click()
  const state = await page.evaluate(async () => {
    const projects = await (await fetch('/api/projects')).json()
    const me = await (await fetch('/api/me')).json()
    const [{ id, data }] = projects
    return {
      count: projects.length, project: id, user: me.id, title: data.name,
      description: data.episodes[0].shots[0].description,
      node: typeof window.require, picker: typeof window.workspace,
    }
  })
  assert.equal(state.node, 'undefined')
  assert.equal(state.picker, 'undefined')
  assert.equal(state.count, 1)
  state.storage = storage
  assert.equal(state.title, await page.locator('.projectName span').innerText())
  assert.equal(state.description, await page.locator(prompt).inputValue())
  if (workspace.expected) {
    assert.deepEqual(state, workspace.expected, workspace.name + ': session or saved project changed')
  } else {
    for (const other of [local, ...remotes]) {
      if (!other.expected) continue
      assert.equal(state.title, other.expected.title)
      assert.notEqual(state.project, other.expected.project)
      assert.notEqual(state.user, other.expected.user)
      assert.notEqual(state.storage, other.expected.storage)
      assert.notEqual(state.description, other.expected.description)
    }
    workspace.expected = state
  }
  await capture(page, name)
  console.log('Electron: ' + name + ' OK', origin, storage)
}

async function verifyFailedSave(client, page, workspace) {
  const description = '潮水漫过码头，船帆收起。断线时修改。'
  await workspace.stop()
  await page.locator(prompt).fill(description)
  const [picker] = await Promise.all([
    client.waitForEvent('window', { timeout }),
    page.locator('button.workspaceSource').click(),
  ])
  await picker.locator('#cancel').waitFor()
  assert.equal(await picker.evaluate(async () => (await window.workspace.context()).canCancel), true)
  await picker.locator('#local').check()
  await picker.locator('#connect').click()
  await picker.locator('#message').filter({ hasText: '原项目未能保存' }).waitFor()
  assert.equal(page.isClosed(), false)
  assert.equal(new URL(page.url()).origin, workspace.origin)
  assert.equal(await page.locator(prompt).inputValue(), description)
  await capture(picker, '02a-switch-blocked')
  await Promise.all([picker.waitForEvent('close', { timeout }), picker.locator('#cancel').click()])
  assert.equal(await page.locator(prompt).inputValue(), description)
  await capture(page, '02b-unsaved')
  await workspace.start()
  const url = workspace.origin + '/api/projects/' + workspace.expected.project
  const [saved] = await Promise.all([
    page.waitForResponse(response => response.url() === url && response.request().method() === 'PUT'),
    page.locator('.synced').click(),
  ])
  assert.ok(saved.ok(), 'Saving after reconnection failed: HTTP ' + saved.status())
  await page.locator('.synced').filter({ hasText: '已保存' }).waitFor()
  workspace.expected.description = description
  await check(client, page, workspace, '02c-save-retried')
}

async function switchTo(client, page, target, edit) {
  // Switch immediately, without clicking save or waiting for the 450 ms debounce.
  if (edit) {
    const description = '海上晨光，帆船正在靠岸。' + edit.name
    await page.locator(prompt).fill(description)
    edit.expected.description = description
  }
  const [picker] = await Promise.all([
    client.waitForEvent('window', { timeout }),
    client.evaluate(({ Menu }) => {
      Menu.getApplicationMenu().getMenuItemById('switch-workspace').click()
    }),
  ])
  await picker.locator(target === local ? '#local' : '#remote').check()
  if (target !== local) await picker.locator('#address').fill(target.origin)
  if (!edit) await capture(picker, 'picker-' + target.name)
  const [next] = await Promise.all([
    client.waitForEvent('window', { timeout }),
    page.waitForEvent('close', { timeout }),
    picker.locator('#connect').click(),
  ])
  return next
}

async function offlinePage(client) {
  // A failed navigation may close the original firstWindow before the error UI opens.
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const page of client.windows()) {
      if (await page.locator('#retry').isVisible().catch(() => false)) return page
    }
    await delay(100)
  }
  assert.fail('Expected an offline page, not an automatic fallback to a different workspace')
}

async function verifyNavigationFailure(workspace) {
  // Reuse the remembered test origin. Only the startup probe can reach its HTML.
  await workspace.stop()
  let requests = 0
  const server = createServer((req, res) => {
    if (++requests > 1) return req.socket.destroy()
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end('<!doctype html><title>漫幕 Manmu Studio</title>')
  })
  server.listen(workspace.port, '127.0.0.1')
  await once(server, 'listening')
  try {
    await launch(async client => {
      const failure = await offlinePage(client)
      assert.ok(requests >= 2, 'Expected a real navigation after the startup probe')
      assert.equal(await failure.locator('#origin').innerText(), workspace.origin)
      await failure.locator('#choose').waitFor()
      await capture(failure, '11-navigation-failed')
      await failure.locator('#choose').click()
      await failure.locator('#local').check()
      const [restored] = await Promise.all([
        client.waitForEvent('window', { timeout }),
        failure.locator('#connect').click(),
      ])
      await check(client, restored, local, '12-recovered-local')
    })
  } finally {
    const stopped = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await stopped
  }
}

try {
  const a = await remote('remote-a')
  const b = await remote('remote-b')
  await launch(async (client, first) => {
    await check(client, first, local, '01-local')
    const remoteA = await switchTo(client, first, a, local)
    await check(client, remoteA, a, '02-remote-a')
    await verifyFailedSave(client, remoteA, a)
  })
  await launch(async (client, first) => {
    await check(client, first, a, '03-restart-a')
    await check(client, await switchTo(client, first, b, a), b, '04-remote-b')
  })
  await b.stop()
  await launch(async client => {
    const failure = await offlinePage(client)
    await failure.locator('#choose').waitFor()
    assert.equal(await failure.evaluate(async () => (await window.workspace.context()).canCancel), false)
    assert.equal(await failure.locator('#cancel').isVisible(), false)
    assert.equal(await failure.locator('#origin').innerText(), b.origin)
    assert.equal(await failure.locator('.projectName').count(), 0)
    await capture(failure, '05-offline-b')
    await b.start()
    const [restored] = await Promise.all([
      client.waitForEvent('window', { timeout }),
      failure.locator('#retry').click(),
    ])
    await check(client, restored, b, '06-reconnected-b')
    await check(client, await switchTo(client, restored, local, b), local, '07-back-to-local')
  })
  await launch(async (client, first) => {
    await check(client, first, local, '08-restart-local')
    const remoteA = await switchTo(client, first, a)
    await check(client, remoteA, a, '09-saved-a')
    await check(client, await switchTo(client, remoteA, b), b, '10-saved-b')
  })
  await verifyNavigationFailure(b)
  if (video) await encodeVideo()
  console.log('Electron: local and two remote workspaces, pending edits, three restarts and recovery OK')
} finally {
  try {
    await Promise.all(remotes.map(workspace => workspace.close()))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
