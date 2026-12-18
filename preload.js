'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('projectBridge', {
  save: (contents, opts) => ipcRenderer.invoke('project:save', contents, opts),
  open: () => ipcRenderer.invoke('project:open'),
  setDirty: value => ipcRenderer.send('project:dirty', !!value),
  onSaveBeforeClose: callback => ipcRenderer.on('project:save-before-close', callback),
  closeSaveResult: value => ipcRenderer.send('project:close-save-result', !!value)
});
contextBridge.exposeInMainWorld('driveBridge', {
  status: () => ipcRenderer.invoke('google:status'),
  getConfig: () => ipcRenderer.invoke('google:config'),
  saveConfig: (clientId, clientSecret) => ipcRenderer.invoke('google:save-config', clientId, clientSecret),
  signIn: () => ipcRenderer.invoke('google:sign-in'),
  cancelSignIn: () => ipcRenderer.invoke('google:cancel-sign-in'),
  signOut: () => ipcRenderer.invoke('google:sign-out'),
  upload: opts => ipcRenderer.invoke('google:upload', opts)
});
contextBridge.exposeInMainWorld('localBridge', {
  info: () => ipcRenderer.invoke('local:info'),
  chooseFolder: () => ipcRenderer.invoke('local:choose'),
  openFolder: () => ipcRenderer.invoke('local:open'),
  write: opts => ipcRenderer.invoke('local:write', opts)
});
contextBridge.exposeInMainWorld('updateBridge', {
  check: () => ipcRenderer.invoke('update:check'),
  state: () => ipcRenderer.invoke('update:state'),
  onStatus: callback => ipcRenderer.on('update:status', (_e, st) => callback(st)),
  getAuto: () => ipcRenderer.invoke('update:get-auto'),
  setAuto: value => ipcRenderer.invoke('update:set-auto', !!value),
  restart: () => ipcRenderer.invoke('update:restart')
});
contextBridge.exposeInMainWorld('supportBridge', {
  send: data => ipcRenderer.invoke('support:send', data),
  configured: () => ipcRenderer.invoke('support:configured')
});
contextBridge.exposeInMainWorld('windowBridge', {
  setTitleBar: (color, symbolColor) => ipcRenderer.send('win:titlebar', { color, symbolColor }),
  close: () => ipcRenderer.send('win:close')
});
contextBridge.exposeInMainWorld('licenseBridge', {
  status: () => ipcRenderer.invoke('license:status'),
  activate: key => ipcRenderer.invoke('license:activate', key),
  open: () => ipcRenderer.invoke('license:open'),
  close: () => ipcRenderer.invoke('license:close'),
  onChange: callback => ipcRenderer.on('license:changed', (_e, st) => callback(st))
});
