const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('workspace', {
  context: () => ipcRenderer.invoke('workspace:context'),
  connect: target => ipcRenderer.invoke('workspace:connect', target),
  cancel: () => ipcRenderer.send('workspace:cancel'),
})
