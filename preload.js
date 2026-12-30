/* Narrow, safe bridge between renderer and main. No Node access leaks. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('biasBeatAPI', {
  isElectron: true,
  loadData: () => ipcRenderer.invoke('data:load'),
  saveData: (data) => ipcRenderer.invoke('data:save', data),
  saveAudio: (fileName, bytes) => ipcRenderer.invoke('audio:save', fileName, bytes),
  readAudio: (storedName) => ipcRenderer.invoke('audio:read', storedName),
  saveBackground: (fileName, bytes) => ipcRenderer.invoke('background:save', fileName, bytes),
  readBackground: (storedName) => ipcRenderer.invoke('background:read', storedName),
  exportFile: (fileName, content) => ipcRenderer.invoke('file:export', fileName, content),
  importFile: () => ipcRenderer.invoke('file:import'),
  exportBinaryFile: (fileName, bytes) => ipcRenderer.invoke('file:export-binary', fileName, bytes),
  toggleFullscreen: () => ipcRenderer.invoke('window:fullscreen'),
  setFullscreen: (on) => ipcRenderer.invoke('window:set-fullscreen', !!on),
  setPortraitWindow: (mode) => ipcRenderer.invoke('window:set-portrait', mode),
  openUserData: () => ipcRenderer.invoke('app:open-user-data'),
  rescanMaps: (force) => ipcRenderer.invoke('maps:rescan', !!force),
  openMapsFolder: () => ipcRenderer.invoke('maps:open-folder'),
  openLibrary: (path) => ipcRenderer.invoke('app:open-library', path),
  // Library auth token: safeStorage-encrypted in main, never in
  // data.json / settings exports. Renderer only passes it through.
  authStore: (token) => ipcRenderer.invoke('auth:store', token),
  authLoad: () => ipcRenderer.invoke('auth:load'),
  authClear: () => ipcRenderer.invoke('auth:clear'),
  setAutoCheckUpdates: (on) => ipcRenderer.invoke('update:set-auto-check', !!on),
  setAdminTestChannel: (on) => ipcRenderer.invoke('update:set-admin-channel', !!on),
  exportSettings: (content) => ipcRenderer.invoke('settings:export', content),
  importSettings: () => ipcRenderer.invoke('settings:import'),
  exportSkin: (fileName, content) => ipcRenderer.invoke('skin:export', fileName, content),
  importSkin: () => ipcRenderer.invoke('skin:import'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  relaunchApp: () => ipcRenderer.invoke('app:relaunch'),
  // v1.1: OS-opened files + auto-update status. Main reads the files;
  // the renderer only receives names/contents, never filesystem paths.
  rendererReady: () => ipcRenderer.invoke('renderer:ready'),
  // v1.4.3 flush-on-close handshake.
  onFlushSave: (cb) => ipcRenderer.on('app:flush-save', () => cb()),
  flushSaveDone: () => ipcRenderer.invoke('app:flush-save-done'),
  onOpenFiles: (cb) => ipcRenderer.on('files:open', (_e, payload) => cb(payload)),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  updateStatus: () => ipcRenderer.invoke('update:status'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus: (cb) => ipcRenderer.on('update:status', (_e, status) => cb(status))
});
