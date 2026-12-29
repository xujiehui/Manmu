import assert from 'node:assert/strict'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright'

const executablePath = process.env.MANMU_TEST_EXECUTABLE
// The portable Mac checker runs this script with the packaged Electron's Node.
delete process.env.ELECTRON_RUN_AS_NODE
await access(executablePath || new URL('../web/dist/index.html', import.meta.url))
const profile = await mkdtemp(join(tmpdir(), 'manmu-desktop-'))

async function launch(check) {
  const client = await electron.launch({
    executablePath,
    args: ['--user-data-dir=' + profile, ...(executablePath ? [] : [import.meta.dirname])],
    timeout: 20000,
    env: {
      ...process.env, MANMU_STANDALONE: '1', MANMU_DATA: join(profile, 'studio'),
      MANMU_SERVER_URL: '', OPENAI_API_KEY: '', GEMINI_API_KEY: '',
      MANMU_ADMIN_USERNAME: '', MANMU_ADMIN_PASSWORD: '', MANMU_SECURE_COOKIE: '',
    },
  })
  try {
    const page = await client.firstWindow({ timeout: 15000 })
    await page.waitForSelector('.projectName', { timeout: 10000 })
    if (await page.locator('.ov-root').count()) await page.locator('.rail').getByText('分镜', { exact: true }).click()
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
    const info = await client.evaluate(({ app }) => ({
      version: app.getVersion(), arch: process.arch, electron: process.versions.electron,
      local: app.getPath('userData'), translated: app.runningUnderARM64Translation,
    }))
    if (process.platform === 'darwin') {
      const { realpath } = await import('node:fs/promises')
      assert.equal(await realpath(info.local), await realpath(profile))
    }
    console.log('Manmu', info.version, 'Electron', info.electron, info.arch, info.translated ? 'Rosetta' : 'native')
    return await check(page)
  } finally {
    await client.close()
  }
}

async function editShot(page) {
  if (!await page.locator('.insTabs').isVisible()) await page.locator('.tile').first().click()
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#131416'
    ctx.fillRect(0, 0, 640, 360)
    ctx.fillStyle = '#62e6bd'
    ctx.fillRect(160, 90, 320, 180)
    return canvas.toDataURL().split(',')[1]
  })
  const description = '漫幕本机兼容性测试'
  await page.locator('.inspector textarea.prompt').fill(description)
  const saved = page.waitForResponse(r =>
    r.request().method() === 'PUT' && /\/api\/projects\/[^/]+$/.test(r.url()) &&
    r.request().postDataJSON().data.episodes[0].shots[0].image?.startsWith('/api/'),
  )
  await page.locator('.inspector input[type=file]').setInputFiles({
    name: 'check.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64'),
  })
  const result = await saved
  assert.ok(result.ok())
  const { id, data } = await result.json()
  const shot = data.episodes[0].shots[0]
  assert.equal(shot.description, description)
  console.log('PASS: 分镜编辑、画面上传与保存')
  return { id, image: shot.image, description }
}

async function recordSpeech(page) {
  const speech = await page.evaluate(async () => (await (await fetch('/api/capabilities')).json()).localSpeech)
  const voice = speech.available && speech.voices.find(v => /^zh(?:-|$)/i.test(v.locale))
  if (!voice) {
    if (process.env.MANMU_REQUIRE_SPEECH === '1') throw Error(speech.reason || '未安装中文音色')
    console.warn('Electron: 本地中文配音未验收：' + (speech.reason || '未安装中文音色'))
    return null
  }
  if (!await page.locator('.insTabs').isVisible()) await page.locator('.tile').first().click()
  await page.locator('.insTabs').getByText('配音', { exact: true }).click()
  await page.locator('.props textarea.prompt').fill('欢迎回家。')
  await page.locator('.props').getByLabel('音色').selectOption(voice.id)
  const [response, saved] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/jobs') && r.request().method() === 'POST'),
    page.waitForResponse(r =>
      r.request().method() === 'PUT' && /\/api\/projects\/[^/]+$/.test(r.url()) &&
      !!r.request().postDataJSON().data.episodes[0].shots[0].audio,
    ),
    page.getByRole('button', { name: '生成配音', exact: true }).click(),
  ])
  assert.ok(response.ok() && saved.ok())
  const job = await response.json()
  assert.equal(job.type, 'local-speech')
  assert.equal(job.source, 'local')
  assert.equal(job.cost, 0)
  const player = page.locator('.props audio')
  await player.evaluate(async audio => {
    audio.muted = true
    await audio.play()
  })
  await page.waitForFunction(() => document.querySelector('.props audio').currentTime > 0)
  const url = await player.getAttribute('src')
  return { voice: voice.id, project: job.projectId, url }
}

async function exportSample(page, speech) {
  return page.evaluate(async speech => {
    const api = async (path, body) => {
      const result = await fetch('/api/' + path, body ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      } : {})
      if (!result.ok) throw Error(await result.text())
      return result.json()
    }
    const [{ id, data }] = await api('projects')
    const episode = data.episodes[0]
    const shot = episode.shots[0]
    if (speech && (id !== speech.project || shot.audio !== speech.url || shot.audioMeta[shot.audio].voice !== speech.voice))
      throw Error('Generated speech was not saved on the selected shot')
    episode.shots = [{ ...shot, duration: speech ? 4 : 1 }]
    const copy = await api('projects', { data, copyFrom: id })
    const report = await api('projects/' + copy.id + '/episodes/' + episode.id + '/preflight?format=mp4')
    if (report.issues.some(issue => issue.severity === 'error')) throw Error(JSON.stringify(report.issues))
    let job = await api('jobs', {
      id: crypto.randomUUID(), projectId: copy.id, source: 'local', type: 'export',
      input: { format: 'mp4', confirmUnreviewed: true, height: 720, episodeId: episode.id, revision: report.revision },
    })
    for (let n = 0; n < 450 && ['running', 'queued'].includes(job.status); n++) {
      await new Promise(resolve => setTimeout(resolve, 200))
      job = await api('jobs/' + job.id)
    }
    if (job.status !== 'success') throw Error(job.error || job.status)
    const movie = await fetch(job.result.url)
    const bytes = await movie.arrayBuffer()
    if (!movie.ok || movie.headers.get('content-type') !== 'video/mp4' || bytes.byteLength < 1000) {
      throw Error('Invalid video')
    }
    const preview = document.createElement('video')
    preview.muted = true
    preview.src = job.result.url
    try {
      await Promise.race([
        preview.play(),
        new Promise((_, reject) => setTimeout(() => reject(Error('MP4 playback timeout')), 15000)),
      ])
      if (preview.videoHeight !== 720 || preview.videoWidth !== 1280) throw Error('Unexpected MP4 dimensions')
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      ctx.drawImage(preview, 0, 0, 300, 150)
      const [red, green, blue] = ctx.getImageData(150, 75, 1, 1).data
      if (green - red < 50 || green - blue < 10) throw Error('Uploaded frame missing from MP4')
    } finally {
      preview.pause()
      preview.removeAttribute('src')
      preview.load()
    }
    if (speech) {
      const track = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(bytes)
      if (!track.getChannelData(0).some(sample => Math.abs(sample) > 0.001)) throw Error('Silent MP4')
    }
    return copy.id
  }, speech)
}

try {
  const { id, speech, edit } = await launch(async page => {
    const edit = await editShot(page)
    const speech = await recordSpeech(page)
    const id = await exportSample(page, speech)
    console.log('PASS: MP4 导出、播放及画面取样')
    return { id, speech, edit }
  })
  await launch(async page => {
    const projects = await page.evaluate(async () => (await fetch('/api/projects')).json())
    assert.ok(projects.some(project => project.id === id))
    const shot = projects.find(project => project.id === edit.id).data.episodes[0].shots[0]
    assert.equal(shot.image, edit.image)
    assert.equal(shot.description, edit.description)
    assert.equal(await page.evaluate(async url => {
      const img = new Image()
      img.src = url
      await img.decode()
      return img.naturalWidth
    }, edit.image), 640)
    console.log('PASS: 重启后读取项目和上传画面')
    if (!speech) return
    const restored = projects.find(project => project.id === speech.project)
    assert.equal(restored.data.episodes[0].shots[0].audio, speech.url)
    const duration = await page.evaluate(async url => {
      const response = await fetch(url, { cache: 'no-store' })
      if (!response.ok) throw Error('Restored recording not found')
      const audio = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await response.arrayBuffer())
      return audio.duration
    }, speech.url)
    assert.ok(duration > 0 && duration <= 4)
    console.log('Electron: local Chinese speech, playback, audible MP4 and restored recording OK:', speech.voice)
  })
  console.log('Electron: workspace, sandbox, MP4 export and restart persistence OK')
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 4 })
}
