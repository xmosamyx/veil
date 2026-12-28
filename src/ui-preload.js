'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('veil', {
  send: (cmd, arg) => ipcRenderer.invoke('veil', cmd, arg),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onSignal: (fn) => ipcRenderer.on('signal', (_e, name, arg) => fn(name, arg)),
});
