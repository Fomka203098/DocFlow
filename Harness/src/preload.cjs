const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('harness', {
  call: async (action, args) => {
    const res = await ipcRenderer.invoke('action', action, args)
    if (!res.ok) throw Error(res.error)
    return res.value
  },
  watch: (fn) => {
    ipcRenderer.on('update', (_event, data) => fn(data))
  },
})
