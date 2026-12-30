/* Persistence: Electron userData via preload IPC; localStorage fallback
 * only so the renderer can be smoke-tested in a plain browser. */
(function () {
  'use strict';
  const api = window.biasBeatAPI || null;
  const LS_KEY = 'biasbeat-data-v1';

  async function loadData() {
    if (api) return api.loadData();
    try { return JSON.parse(localStorage.getItem(LS_KEY)); } catch { return null; }
  }
  async function saveData(data) {
    if (api) return api.saveData(data);
    // Browser fallback has no maps folder: keep maps in the blob
    // even when the renderer sent an incremental/no-map payload.
    if (!Array.isArray(data.customMaps)) {
      try {
        const prev = JSON.parse(localStorage.getItem(LS_KEY));
        if (prev && Array.isArray(prev.customMaps)) {
          data = Object.assign({}, data, { customMaps: prev.customMaps });
        }
      } catch { /* first run */ }
    }
    localStorage.setItem(LS_KEY, JSON.stringify(data));
    return true;
  }

  function bytesToDataUrl(bytes, mime) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return 'data:' + (mime || 'application/octet-stream') + ';base64,' + btoa(binary);
  }
  function dataUrlToBytes(dataUrl) {
    const base64 = dataUrl.split(',')[1] || '';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /* Store an imported audio/background file. Returns a reference object
   * to keep on the map: {type:'file', fileName, storedName} in Electron,
   * or {type:'file', fileName, dataUrl} in browser fallback. */
  async function storeBytes(kind, fileName, bytes, mime) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (api) {
      const storedName = kind === 'background'
        ? await api.saveBackground(fileName, arr)
        : await api.saveAudio(fileName, arr);
      return { type: 'file', fileName, storedName };
    }
    return { type: 'file', fileName, dataUrl: bytesToDataUrl(arr, mime) };
  }

  async function storeFile(kind, file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return storeBytes(kind, file.name, bytes, file.type);
  }

  async function readFileBytes(kind, ref) {
    if (!ref) throw new Error('No file attached.');
    if (ref.dataUrl) return dataUrlToBytes(ref.dataUrl);
    if (api && ref.storedName) {
      const bytes = kind === 'background'
        ? await api.readBackground(ref.storedName)
        : await api.readAudio(ref.storedName);
      return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    }
    throw new Error('Audio file is missing — re-attach it in the editor.');
  }

  /* Maps folder (Electron only): rescan after Explorer edits and
   * open the folder. Browser fallback keeps maps in localStorage. */
  async function rescanMaps(force) {
    if (api && api.rescanMaps) return api.rescanMaps(!!force);
    return null;
  }
  async function openMapsFolder() {
    if (api && api.openMapsFolder) return api.openMapsFolder();
    return null;
  }

  window.BF = window.BF || {};
  window.BF.storage = { isElectron: !!api, loadData, saveData, storeFile, storeBytes, readFileBytes, bytesToDataUrl, rescanMaps, openMapsFolder };
})();
