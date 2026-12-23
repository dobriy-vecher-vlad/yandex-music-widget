const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hotkeys', {
  list: () => ipcRenderer.invoke('hotkeys:list'),
  capture: (active) => ipcRenderer.invoke('hotkeys:capture', active),
  set: (action, accelerator) => ipcRenderer.invoke('hotkeys:set', action, accelerator),
});
