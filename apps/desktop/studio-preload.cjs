const { contextBridge, ipcRenderer } = require('electron')

// The studio (which can be remote) receives no generic IPC or local credentials.
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('manmuDesktop', {
    local: process.argv.includes('--manmu-local'),
    choose: () => ipcRenderer.send('studio:choose'),
    onSave(save) {
      const listener = async (_event, token) => {
        try {
          await save()
          ipcRenderer.send('studio:saved', token, true)
        } catch {
          ipcRenderer.send('studio:saved', token, false)
        }
      }
      ipcRenderer.on('studio:save', listener)
      return () => ipcRenderer.removeListener('studio:save', listener)
    },
  })
}
