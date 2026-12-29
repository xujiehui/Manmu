const { app, BrowserWindow, dialog, Menu, screen, session, shell, ipcMain } = require('electron')
const { readFileSync, writeFileSync, renameSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')

app.setName('Manmu Studio')
const userData = app.getPath('userData')
const stateFile = join(userData, 'window.json')
let state = {}
try { state = JSON.parse(readFileSync(stateFile, 'utf8')) || {} } catch {}
function saveState() {
  writeFileSync(stateFile + '.tmp', JSON.stringify(state), { mode: 0o600 })
  renameSync(stateFile + '.tmp', stateFile)
}

let runtime, studio, localStudio, window, picker, pickerContext, activeTarget
let switching = false
let starting = false
let shuttingDown = false
const configured = new WeakSet()

function windowBounds() {
  const saved = state.bounds
  const valid = saved && ['x', 'y', 'width', 'height'].every(key => Number.isInteger(saved[key]))
  const area = (valid ? screen.getDisplayMatching(saved) : screen.getPrimaryDisplay()).workArea
  const width = Math.min(valid ? Math.max(900, saved.width) : 1480, area.width)
  const height = Math.min(valid ? Math.max(600, saved.height) : 940, area.height)
  if (!valid) return { width, height }
  return {
    width, height, x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
  }
}

function configureSession(profile, origin) {
  if (configured.has(profile)) return
  configured.add(profile)
  profile.setPermissionCheckHandler(() => false)
  profile.setPermissionRequestHandler((_webContents, _permission, reply) => reply(false))
  profile.webRequest.onBeforeRequest((request, reply) => {
    const url = new URL(request.url)
    reply({ cancel: url.origin !== origin && url.protocol !== 'data:' })
  })
  profile.on('will-download', (event, item) => {
    if (new URL(item.getURL()).origin !== origin) return event.preventDefault()
    item.setSaveDialogOptions({
      title: '保存漫幕素材',
      defaultPath: join(state.downloads || app.getPath('downloads'), basename(item.getFilename())),
    })
    item.on('updated', () => {
      if (item.getTotalBytes() > 0) window?.setProgressBar(item.getReceivedBytes() / item.getTotalBytes())
    })
    item.once('done', (_event, status) => {
      window?.setProgressBar(-1)
      if (status === 'completed') {
        state.downloads = dirname(item.getSavePath())
        saveState()
      } else if (status !== 'cancelled') dialog.showErrorBox('下载失败', '请检查可用磁盘空间或重新下载。')
    })
  })
}

function menu(profile) {
  const mac = process.platform === 'darwin'
  const template = [
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: '文件', submenu: [
      { label: '打开下载目录', click: () => shell.openPath(state.downloads || app.getPath('downloads')) },
      { label: '清理缓存', click: async () => {
        await profile.clearCache()
        dialog.showMessageBox({ message: '已清理网页缓存，项目及登录信息保留。' })
      }},
      { type: 'separator' },
      { role: mac ? 'close' : 'quit' },
    ] },
    { role: 'editMenu' },
    { label: '视图', submenu: [
      { role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { role: 'togglefullscreen' },
    ] },
    { label: studio.partition === 'persist:standalone' ? '本机工作区' : '在线工作区', submenu: [
      { label: studio.origin, enabled: false },
      { id: 'switch-workspace', label: '切换工作区…', click: () => openPicker() },
    ] },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function saveWindowBounds(win) {
  state.bounds = win.getNormalBounds()
  state.maximized = win.isMaximized()
  saveState()
}

async function createWindow(connection) {
  const { partition, origin } = connection
  const win = new BrowserWindow({
    ...windowBounds(), minWidth: 900, minHeight: 600,
    title: '漫幕 Manmu Studio', backgroundColor: '#131416', show: false,
    webPreferences: {
      partition, nodeIntegration: false, sandbox: true,
      preload: join(__dirname, 'studio-preload.cjs'),
      additionalArguments: partition === 'persist:standalone' ? ['--manmu-local'] : [],
      contextIsolation: true, webSecurity: true, webviewTag: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const restrict = (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault()
  }
  win.webContents.on('will-navigate', restrict)
  win.webContents.on('will-redirect', restrict)
  win.on('close', () => saveWindowBounds(win))
  win.on('closed', () => { if (win === window) window = null })
  try {
    await win.loadURL(origin)
    return win
  } catch (error) {
    win.destroy()
    throw error
  }
}

function from(event, win) {
  return win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame
}

let saveRequest = 0
function saveBeforeSwitch(win) {
  const token = ++saveRequest
  return new Promise((resolve, reject) => {
    const finish = ok => {
      clearTimeout(timeout)
      ipcMain.off('studio:saved', saved)
      if (ok) resolve()
      else reject(Error('原项目未能保存。请取消切换，检查连接或处理保存冲突。'))
    }
    const saved = (event, id, ok) => {
      if (id === token && from(event, win)) finish(ok === true)
    }
    const timeout = setTimeout(() => finish(false), 12000)
    ipcMain.on('studio:saved', saved)
    win.webContents.send('studio:save', token)
  })
}

async function connect(target, remember = false) {
  const old = window
  if (old) {
    await saveBeforeSwitch(old)
    saveWindowBounds(old)
  }
  // Leave the local queue alive while working on a different server.
  const connection = target.kind === 'local'
    ? (localStudio ??= await runtime.connectStudio(userData, target))
    : await runtime.connectStudio(userData, target)
  const profile = session.fromPartition(connection.partition)
  configureSession(profile, connection.origin)
  const next = await createWindow(connection)
  try {
    if (old) {
      // An in-flight task can finish and update a shot while the new page loads.
      await saveBeforeSwitch(old)
      const previous = old.webContents.session
      previous.flushStorageData()
      await previous.cookies.flushStore()
    }
    if (remember) {
      const previous = state.workspace
      state.workspace = target
      try { saveState() } catch (error) {
        state.workspace = previous
        throw error
      }
    }
  } catch (error) {
    next.destroy()
    throw error
  }
  studio = connection
  activeTarget = target
  window = next
  menu(profile)
  picker?.destroy()
  old?.destroy()
  if (state.maximized) next.maximize()
  next.show()
}

function openPicker(message = '') {
  if (picker) return picker.focus()
  pickerContext = {
    mode: message ? 'offline' : 'picker', target: activeTarget, message, canCancel: !!window,
  }
  const win = picker = new BrowserWindow({
    parent: window || undefined, modal: !!window, width: 480, height: 430, useContentSize: true,
    show: false, resizable: false, autoHideMenuBar: true, backgroundColor: '#1a1b1e',
    title: '漫幕 · 工作区',
    webPreferences: {
      partition: 'workspace-picker', preload: join(__dirname, 'workspace-preload.cjs'),
      nodeIntegration: false, sandbox: true, contextIsolation: true,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.on('close', event => { if (switching) event.preventDefault() })
  win.on('closed', () => { picker = null })
  win.loadFile(join(__dirname, 'workspace.html')).then(() => win.show()).catch(report)
}

ipcMain.on('studio:choose', event => {
  if (from(event, window)) openPicker()
})
ipcMain.handle('workspace:context', event => {
  if (from(event, picker)) return pickerContext
})
ipcMain.on('workspace:cancel', event => {
  if (from(event, picker) && !switching) picker.close()
})
ipcMain.handle('workspace:connect', async (event, value) => {
  if (!from(event, picker) || switching) return '工作区正在连接。'
  switching = true
  try {
    await connect(runtime.workspaceTarget(value), true)
    return null
  } catch (error) {
    return error.message
  } finally {
    switching = false
  }
})

async function start() {
  if (starting || switching || shuttingDown) return
  starting = true
  try {
    await connect(activeTarget)
  } catch (error) {
    openPicker(error.message)
  } finally {
    starting = false
  }
}

function report(error) {
  dialog.showErrorBox('漫幕启动失败', error.message)
  app.quit()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (picker) return picker.focus()
    if (!window && activeTarget) return start()
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  app.whenReady().then(async () => {
    runtime = await import('./runtime.mjs')
    activeTarget = runtime.startupTarget(state.workspace)
    await start()
    app.on('activate', () => { if (!window && !picker) start() })
  }).catch(report)
  // A failed load destroys its hidden window before the recovery picker opens.
  app.on('window-all-closed', () => {
    if (!starting && process.platform !== 'darwin') app.quit()
  })
  app.on('will-quit', event => {
    if (shuttingDown || (!studio && !localStudio)) return
    event.preventDefault()
    shuttingDown = true
    const profile = studio && session.fromPartition(studio.partition)
    profile?.flushStorageData()
    Promise.allSettled([profile?.cookies.flushStore(), localStudio?.close()]).finally(() => app.quit())
  })
}
