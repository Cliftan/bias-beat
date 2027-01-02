/* Electron main process. Secure defaults: contextIsolation on,
 * nodeIntegration off, sandboxed renderer, all file access via the
 * narrow preload bridge below. Saves/maps/audio live in userData so
 * they persist across restarts and app updates (the NSIS installer and
 * electron-updater never touch userData).
 *
 * v1.1: opening a .biasbeat/.osu/.qua beatmap or a song file with the
 * app launches/focuses it and auto-imports (single-instance + argv +
 * macOS open-file, queued until the renderer is ready), and installed
 * builds auto-update from GitHub Releases via electron-updater. */
const { app, BrowserWindow, ipcMain, dialog, shell, screen, safeStorage } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

// App name is centralized in src/core/config.js; package.json productName
// must match it when renaming.
const config = require('./src/core/config.js');
const fileImport = require('./src/core/fileImport.js');
const { createDataStore } = require('./src/core/dataStore.js');
const { createMapFileStore } = require('./src/core/mapFiles.js');
const logic = require('./src/core/logic.js');

let win = null;
let rendererReady = false;
let pendingOpenPaths = [];
let deliveringFiles = false;

/* Smoke runs get an isolated profile so they never touch real saves. */
if (process.env.BIASBEAT_SMOKE) {
  try {
    // Persistence smoke passes an explicit profile dir so it can
    // relaunch against the same userData; plain smoke is isolated.
    app.setPath('userData', process.env.BIASBEAT_USER_DATA ||
      fs.mkdtempSync(path.join(os.tmpdir(), 'biasbeat-smoke-')));
  } catch { /* fall back to default profile */ }
}

function dataDir() { return app.getPath('userData'); }
function audioDir() { return path.join(dataDir(), 'audio'); }
function mapsDir() { return path.join(dataDir(), 'maps'); }
function bgDir() { return path.join(dataDir(), 'backgrounds'); }
function dataFile() { return path.join(dataDir(), 'data.json'); }
let dataStore = null;
function getDataStore() {
  if (!dataStore) dataStore = createDataStore(dataFile());
  return dataStore;
}
/* Custom maps live as one .biasbeat file each in userData/maps/
 * (deletable in File Explorer); data.json keeps settings/scores/
 * favourites only. See src/core/mapFiles.js. */
let mapFileStore = null;
function getMapFileStore() {
  if (!mapFileStore) mapFileStore = createMapFileStore(mapsDir());
  return mapFileStore;
}

/* FPS cap (v1.4.5): rAF is vsync-capped unless Chromium launches
 * without the frame-rate limit / GPU vsync. The persisted setting
 * must be read synchronously here, before app ready; changing it
 * across the display<->uncapped boundary needs a relaunch (the
 * renderer prompts). Software pacing in frameLoop.js enforces the
 * exact cap; judgement stays on the audio clock either way. */
const FPS_CAP_OPTIONS = ['display', '120', '240', '360', 'unlimited'];
/* v1.7.3 launch fix: this used to readFileSync + JSON.parse the
 * ENTIRE data.json (every custom map's notes, skin images) before
 * the window existed — a visible launch freeze that grew with the
 * binder. Now: a tiny sidecar file written on every save, with a
 * regex scan (no parse, no object graph) as one-time fallback. */
function fpsCapFile() { return path.join(dataDir(), 'fps-cap.txt'); }
function writeFpsCapSidecar(cap) {
  if (!FPS_CAP_OPTIONS.includes(cap)) return;
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(fpsCapFile(), cap, 'utf8');
  } catch { /* best effort; regex fallback still works */ }
}
function readPersistedFpsCap() {
  try {
    const cap = fs.readFileSync(fpsCapFile(), 'utf8').trim();
    if (FPS_CAP_OPTIONS.includes(cap)) return cap;
  } catch { /* no sidecar yet: fall through */ }
  for (const file of [dataFile(), dataFile() + '.bak']) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      const m = text.match(/"fpsCap"\s*:\s*"(display|120|240|360|unlimited)"/);
      if (m) { writeFpsCapSidecar(m[1]); return m[1]; }
    } catch { /* missing/corrupt: try backup, then default */ }
  }
  return 'display';
}
const appliedFpsCap = FPS_CAP_OPTIONS.includes(process.env.BIASBEAT_FPS_CAP)
  ? process.env.BIASBEAT_FPS_CAP : readPersistedFpsCap();
if (appliedFpsCap !== 'display') {
  app.commandLine.appendSwitch('disable-frame-rate-limit');
  app.commandLine.appendSwitch('disable-gpu-vsync');
}

function sanitizeFileName(name) {
  const base = path.basename(String(name || 'file')).replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  return base || 'file';
}

/* ---------- opened files (file association / argv / open-file) ---------- */
/* Read one opened file in main (renderer never gets raw fs access).
 * Returns {name, kind, size, text} for maps, {name, kind, size, bytes}
 * for audio, or {name, error} for unsupported/oversized/unreadable. */
async function readOpenedFile(filePath) {
  const name = path.basename(String(filePath));
  const kind = fileImport.fileKind(name);
  if (kind === 'unsupported') {
    return { name, error: name + ' is not a beatmap (.biasbeat/.osu/.qua), map package (.biasbeatset/.osz/.qp) or song file.' };
  }
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) return { name, error: name + ' is not a file.' };
    const tooBig = fileImport.sizeError(name, stat.size);
    if (tooBig) return { name, error: tooBig };
    if (kind === 'map') {
      const text = await fs.promises.readFile(filePath, 'utf8');
      return { name, kind, size: stat.size, text };
    }
    if (kind === 'package') {
      const buf = await fs.promises.readFile(filePath);
      return { name, kind, size: stat.size, bytes: new Uint8Array(buf) };
    }
    const buf = await fs.promises.readFile(filePath);
    return { name, kind, size: stat.size, bytes: new Uint8Array(buf) };
  } catch (e) {
    return { name, error: 'Could not read ' + name + ': ' + e.message };
  }
}

async function flushPendingOpenFiles() {
  if (!win || !rendererReady || deliveringFiles || !pendingOpenPaths.length) return;
  deliveringFiles = true;
  const batch = pendingOpenPaths;
  pendingOpenPaths = [];
  try {
    const files = [];
    const errors = [];
    for (const p of batch) {
      const item = await readOpenedFile(p);
      if (item.error) errors.push(item);
      else files.push(item);
    }
    if (win && !win.isDestroyed()) {
      win.webContents.send('files:open', { files, errors });
    }
  } finally {
    deliveringFiles = false;
    if (pendingOpenPaths.length) flushPendingOpenFiles();
  }
}

function queueOpenFiles(paths) {
  const supported = (paths || []).filter(p => fileImport.isSupportedName(p));
  if (!supported.length) return;
  pendingOpenPaths.push(...supported);
  flushPendingOpenFiles();
}

function focusWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/* Single instance: opening a second file focuses the running app and
 * imports into it instead of launching a duplicate. */
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    focusWindow();
    queueOpenFiles(fileImport.extractFilePathsFromArgv(argv));
  });
  // macOS: files opened with the app arrive here (possibly pre-ready).
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    queueOpenFiles([filePath]);
    focusWindow();
  });
  queueOpenFiles(fileImport.extractFilePathsFromArgv(process.argv));
}

/* ---------- auto-update (electron-updater, GitHub Releases) ---------- */
let autoUpdater = null;
let autoCheckUpdates = true;
/* Admin test channel (prerelease updates): ADMIN BUILDS ONLY.
 * Default mirrors mergeSettings: on for an admin build running a
 * beta version with no explicit choice, off otherwise; renderer
 * sends the saved toggle via update:set-admin-channel on load and
 * on every change. In a public build (config.ADMIN_BUILD false)
 * the channel can never turn on — not via IPC, not via a
 * persisted setting, not via a prerelease-looking version — so
 * the updater is always on the stable config there. */
let adminTestChannel = config.ADMIN_BUILD === true &&
  app.getVersion().includes('-');
/* Admin betas live in the PRIVATE Cliftan/bias-beat-admin repo.
 * electron-updater needs a GitHub token to read it; the token is
 * read only on this PC (env var, or admin-update-token.txt in
 * userData) and is never baked into any build. A fine-grained
 * PAT scoped to bias-beat-admin with Contents: read-only is
 * enough. Public builds never read it. */
function readAdminUpdateToken() {
  if (config.ADMIN_BUILD !== true) return '';
  const env = process.env.BIASBEAT_ADMIN_TOKEN || process.env.GH_TOKEN || '';
  if (env.trim()) return env.trim();
  try {
    return fs.readFileSync(path.join(dataDir(), 'admin-update-token.txt'), 'utf8').trim();
  } catch (e) { return ''; }
}
function applyUpdateChannel(updater) {
  const cfg = logic.updateChannelConfig(adminTestChannel,
    app.getVersion(), config.ADMIN_BUILD);
  // Admin builds switch feeds at runtime: private repo while the
  // channel is on, public repo when off (roll onto stable).
  // Public builds get null and keep their baked-in public feed.
  const feed = logic.updateFeedConfig(adminTestChannel,
    config.ADMIN_BUILD, readAdminUpdateToken());
  if (feed && updater.setFeedURL) {
    try { updater.setFeedURL(feed); } catch (e) { console.error('update feed', e); }
  }
  // channel setter forces allowDowngrade=true; set it after.
  updater.channel = cfg.channel;
  updater.allowPrerelease = cfg.allowPrerelease;
  updater.allowDowngrade = cfg.allowDowngrade;
  return cfg;
}
let updateState = { state: 'idle', version: app.getVersion(), message: '' };

function sendUpdateState() {
  if (win && !win.isDestroyed()) win.webContents.send('update:status', updateState);
}
function setUpdateState(patch) {
  updateState = Object.assign({}, updateState, patch, { version: app.getVersion() });
  sendUpdateState();
  return updateState;
}

/* Why updates may be unavailable in this build, or null if they can run.
 * Dev runs and the portable zip have no update feed; fail soft. */
function updateUnavailableReason() {
  if (!app.isPackaged) return 'Updates only run in the installed app (this is a dev build).';
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return 'This is the portable build — install Bias Beat to get automatic updates.';
  }
  const feed = path.join(process.resourcesPath || '', 'app-update.yml');
  if (!fs.existsSync(feed)) {
    return 'This build has no update feed (portable zip). Install Bias Beat to get automatic updates.';
  }
  return null;
}

function initUpdater() {
  const reason = updateUnavailableReason();
  if (reason) {
    setUpdateState({ state: 'unavailable', message: reason });
    return null;
  }
  try {
    autoUpdater = require('electron-updater').autoUpdater;
  } catch (e) {
    console.error('updater unavailable', e); setUpdateState({ state: 'error', message: 'Updater unavailable in this build.' });
    return null;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  applyUpdateChannel(autoUpdater);
  autoUpdater.on('checking-for-update', () =>
    setUpdateState({ state: 'checking', message: 'Checking for updates…' }));
  autoUpdater.on('update-available', info =>
    setUpdateState({ state: 'available', newVersion: info.version, message: 'Update ' + info.version + ' found — downloading…' }));
  autoUpdater.on('update-not-available', () =>
    setUpdateState({ state: 'up-to-date', message: 'You are on the latest version.' }));
  autoUpdater.on('download-progress', progress =>
    setUpdateState({ state: 'downloading', percent: Math.round(progress.percent || 0),
      message: 'Downloading update… ' + Math.round(progress.percent || 0) + '%' }));
  autoUpdater.on('update-downloaded', info =>
    setUpdateState({ state: 'downloaded', newVersion: info.version,
      message: 'Update ' + info.version + ' is ready — restart to install.' }));
  autoUpdater.on('error', err => {
    console.error('update error', err);
    setUpdateState({ state: 'error', message: logic.friendlyUpdateError(err) });
  });
  return autoUpdater;
}

async function checkForUpdates() {
  const updater = autoUpdater || initUpdater();
  if (!updater) return updateState;
  if (config.ADMIN_BUILD === true && adminTestChannel && !readAdminUpdateToken()) {
    setUpdateState({ state: 'error',
      message: 'Admin channel needs a GitHub token: save a fine-grained PAT (bias-beat-admin, Contents read-only) as admin-update-token.txt in the Bias Beat app-data folder.' });
    return updateState;
  }
  try {
    await updater.checkForUpdates();
  } catch (e) {
    console.error('update check failed', e); setUpdateState({ state: 'error', message: logic.friendlyUpdateError(e) });
  }
  return updateState;
}

ipcMain.handle('update:check', () => checkForUpdates());
ipcMain.handle('update:status', () => updateState);
ipcMain.handle('update:install', () => {
  if (autoUpdater && updateState.state === 'downloaded') {
    // Silent install + relaunch: no NSIS screens during updates.
    autoUpdater.quitAndInstall(true, true);
    return true;
  }
  return false;
});

/* ---------- window ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 980, minHeight: 620,
    show: false,
    backgroundColor: '#0d0a1a',
    title: config.APP_NAME,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  // Dragging files in must never navigate the window to the file.
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => { if (win && !win.isDestroyed()) win.show(); });
  // Safety: never leave a hidden window if ready-to-show misfires.
  setTimeout(() => {
    if (win && !win.isDestroyed() && !win.isVisible()) win.show();
  }, 3000);
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  // v1.4.3: never lose a just-changed setting to the save debounce.
  // Intercept the first close, ask the renderer to flush its pending
  // save, and only then actually close (4s fallback if it can't).
  let closeFlushed = false;
  let closeFlushTimer = null;
  win.on('close', event => {
    if (closeFlushed || process.env.BIASBEAT_SMOKE === '1') return;
    event.preventDefault();
    if (closeFlushTimer) return; // flush already in flight
    closeFlushTimer = setTimeout(() => {
      closeFlushed = true;
      if (win && !win.isDestroyed()) win.destroy();
    }, 4000);
    win.webContents.send('app:flush-save');
  });
  win.on('closed', () => { win = null; rendererReady = false; });
  if (process.env.BIASBEAT_SMOKE_PERF) runPerfSmoke(win);
  else if (process.env.BIASBEAT_SMOKE_FPS) runFpsSmoke(win);
  else if (process.env.BIASBEAT_SMOKE_PERSIST) runPersistSmoke(win);
  else if (process.env.BIASBEAT_SMOKE) runSmoke(win);
}



/* Dense-chart perf smoke (dev only): BIASBEAT_SMOKE=1
 * BIASBEAT_SMOKE_PERF=1. Synthetic worst case — 150 BPM 16th
 * streams, chords and overlapping holds at Comeback+ density —
 * autoplayed by synthetic key events, reporting frame-interval and
 * draw-time percentiles (avg FPS hides the stutter players feel). */
function runPerfSmoke(window) {
  const errors = [];
  window.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) errors.push(message);
  });
  window.webContents.once('did-finish-load', async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    try {
      await wait(1500);
      await window.webContents.executeJavaScript(`(() => {
        const notes = [];
        const step = 100; // 150 BPM 16ths
        for (let i = 0; i < 900; i++) {
          const t = 2000 + i * step;
          notes.push({ time: t, lane: i % 4 });
          if (i % 2 === 0) notes.push({ time: t, lane: (i + 2) % 4 }); // chords
          if (i % 4 === 0) notes.push({ time: t, lane: (i + 1) % 4, endTime: t + 700 }); // holds
        }
        notes.sort((a, b) => a.time - b.time);
        const map = { id: 'perf-dense', title: 'Perf Dense', artist: 'Synthetic',
          difficultyName: 'Comeback', keys: 4, bpm: 150, offsetMs: 0,
          durationMs: 95000, hue: 320, notes, sections: [], lyrics: [],
          timingPoints: [{ timeMs: 0, bpm: 150 }] };
        // Clifton's exact PC settings (2026-12-26): Unlimited
        // selected but restart not applied (applied=display/vsync),
        // Effects Low, reduce motion ON, big notes/lanes, Lightstick
        // Glow skin, scroll 1.15, judgement height 0.42.
        Object.assign(window.BF.state.settings, {
          effects: 'low', reduceMotion: true, showFps: true,
          fpsCap: 'unlimited', noteSize: 1.45, laneWidthScale: 1.30,
          scrollSpeed: 1.15, judgementY: 0.42, skin: 'lightstick' });
        window.BF.state.settings.activeSkin =
          window.BF.skin.presetSkin('lightstick');
        window.BF.game.start(map, {});
        // Autoplay: press every lane on a 50ms cadence so hitsounds,
        // particles and judgements fire at stream density.
        const codes = window.BF.state.settings.keybinds4;
        window.__perfTimer = setInterval(() => {
          for (const code of codes) {
            window.dispatchEvent(new KeyboardEvent('keydown', { code }));
            setTimeout(() => window.dispatchEvent(
              new KeyboardEvent('keyup', { code })), 40);
          }
        }, 100);
      })()`);
      await wait(9000);
      const stats = await window.webContents.executeJavaScript(`(() => {
        clearInterval(window.__perfTimer);
        return { stats: window.BF.game.frameStats(),
          fpsValue: window.BF.game.fpsValue(),
          dpr: window.devicePixelRatio, appliedFpsCap: window.BF.state.appliedFpsCap,
          heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
          canvas: [document.getElementById('game-canvas').width,
            document.getElementById('game-canvas').height] };
      })()`);
      console.log('PERF-SMOKE ' + JSON.stringify({ ...stats, errors }));
      app.exit(errors.length ? 1 : 0);
    } catch (err) {
      console.error('PERF-SMOKE FAIL ' + (err && err.stack || err));
      app.exit(1);
    }
  });
}

/* FPS smoke (dev only): BIASBEAT_SMOKE=1 BIASBEAT_SMOKE_FPS=1
 * BIASBEAT_FPS_CAP=360 BIASBEAT_USER_DATA=<seeded profile>
 * Starts Tutorial 1 and measures real frame intervals at the launch
 * cap, then live-switches caps (uncapped-to-uncapped is software
 * paced) and paused (must drop to display rate). Prints JSON. */
function runFpsSmoke(window) {
  const errors = [];
  window.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) errors.push(message);
  });
  window.webContents.once('did-finish-load', async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    try {
      await wait(1500);
      const measure = async (label, setup, ms) => {
        await window.webContents.executeJavaScript(setup);
        const before = await window.webContents.executeJavaScript(
          'window.BF.game.frameStats().frames');
        const t0 = Date.now();
        await wait(ms);
        const stats = await window.webContents.executeJavaScript(
          '({stats: window.BF.game.frameStats(), fpsValue: window.BF.game.fpsValue(), ' +
          'applied: window.BF.state.appliedFpsCap, selected: window.BF.state.settings.fpsCap})');
        const secs = (Date.now() - t0) / 1000;
        return { label, fps: Math.round((stats.stats.frames - before) / secs),
          avgIntervalMs: stats.stats.avgIntervalMs, fpsCounter: stats.fpsValue,
          applied: stats.applied, selected: stats.selected };
      };
      // Pacing proof independent of canvas draw cost: trivial frame
      // callback paced at each cap (switches applied at launch).
      const loopResults = await window.webContents.executeJavaScript(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const out = [];
        for (const cap of ['120', '240', '360', 'unlimited', 'display']) {
          let frames = 0;
          const cv = document.createElement('canvas');
          cv.width = 64; cv.height = 64;
          cv.style.cssText = 'position:fixed;left:0;top:0;z-index:99';
          document.body.appendChild(cv);
          const cx = cv.getContext('2d');
          const loop = window.BF.frameLoop.createLoop({
            // Dirty a tiny canvas each frame: with nothing to present
            // Chromium throttles rAF to vsync even when uncapped.
            onFrame: () => { frames++; cx.fillStyle = frames % 2 ? '#f0f' : '#0ff';
              cx.fillRect(0, 0, 64, 64); },
            getCap: () => cap });
          loop.start();
          await sleep(2000);
          loop.stop();
          cv.remove();
          out.push({ cap, fps: Math.round(frames / 2),
            avgIntervalMs: loop.stats().avgIntervalMs });
        }
        return out;
      })()`);
      await window.webContents.executeJavaScript(`(() => {
        const map = window.BF.state.maps.find(m => m.id === 'tutorial-1');
        window.BF.state.settings.showFps = true;
        window.BF.game.start(map, {});
      })()`);
      await wait(800);
      const results = [];
      results.push(await measure('launch-cap', 'void 0', 2500));
      results.push(await measure('live-120',
        "window.BF.state.settings.fpsCap = '120'", 2000));
      results.push(await measure('live-360',
        "window.BF.state.settings.fpsCap = '360'", 2000));
      results.push(await measure('live-unlimited',
        "window.BF.state.settings.fpsCap = 'unlimited'", 2000));
      results.push(await measure('paused',
        'window.BF.game.pause()', 2000));
      console.log('FPS-SMOKE ' + JSON.stringify({ loopResults, results, errors }));
      app.exit(errors.length ? 1 : 0);
    } catch (err) {
      console.error('FPS-SMOKE FAIL ' + (err && err.stack || err));
      app.exit(1);
    }
  });
}

/* Persistence smoke (dev only): BIASBEAT_SMOKE=persist
 * BIASBEAT_SMOKE_PERSIST=write-close|write-kill|read
 * BIASBEAT_USER_DATA=<dir> electron . --no-sandbox
 * write-close changes settings across every tab then closes the
 * window immediately (inside the save debounce) to prove the
 * flush-on-close handshake; write-kill waits for the debounced
 * save to land then exits abruptly; read relaunches on the same
 * profile and asserts every value came back. */
function runPersistSmoke(window) {
  const phase = process.env.BIASBEAT_SMOKE_PERSIST;
  const errors = [];
  window.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) errors.push(message);
  });
  window.webContents.once('did-finish-load', async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    try {
      await wait(1200);
      if (phase.startsWith('write')) {
        const variant = phase === 'write-kill' ? 2 : 1;
        await window.webContents.executeJavaScript(`(async () => {
          const s = window.BF.state.settings;
          const v = ${variant};
          // Gameplay
          s.scrollSpeed = 1.9; s.offsetMs = -72; s.judgementY = 0.35;
          s.comboSize = 1.4; s.judgementSize = 0.8; s.laneCover = 0.25;
          s.countdownMs = 2500; s.countInBeats = 8; s.countInVolume = 0.31;
          s.showEarlyLate = false; s.showHitError = false; s.showCombo = false;
          s.noFail = true; s.rate = 1.1; s.mirror = true; s.random = true;
          // Graphics
          s.effects = 'high'; s.bgDim = 0.61; s.bgBlur = 7; s.noteSize = 1.3;
          s.laneWidthScale = 1.15; s.uiScale = 1.1; s.showFps = true;
          s.reduceMotion = true; s.fullscreen = false;
          // Skin (preset + custom colors/shape + saved skin)
          s.skin = 'sky-pop'; s.activeSkin.basePreset = 'sky-pop';
          s.activeSkin.laneColors4 = ['#00ff00', '#ff00ff', '#ffff00', '#00ffff'];
          s.activeSkin.noteShape = 'diamond'; s.activeSkin.receptorStyle = 'ring';
          s.activeSkin.name = 'Persist Smoke';
          s.customSkins = [{ id: 'skin-persist', skin: JSON.parse(JSON.stringify(s.activeSkin)) }];
          s.activeCustomSkinId = 'skin-persist';
          // Audio (via the same path pause sliders/hotkeys use)
          s.previewVolume = 0.22; s.hitsoundStyle = 'soft'; s.muteOnBlur = true;
          // Controls + general
          s.keybinds4 = ['KeyA', 'KeyS', 'KeyK', 'KeyL'];
          s.keybinds7 = ['KeyA', 'KeyS', 'KeyD', 'Space', 'KeyJ', 'KeyK', 'KeyL'];
          s.pauseKey = 'KeyP'; s.restartKey = 'KeyR';
          s.autoCheckUpdates = false;
          window.BF.applySettingsGlobal();
          // Volume changes last: they schedule the debounced save.
          window.BF.setVolume('music', v === 2 ? 0.37 : 0.33, { toast: false });
          window.BF.setVolume('sfx', 0.44, { toast: false });
          window.BF.setVolume('master', 0.66, { toast: false });
          return true;
        })()`);
        if (phase === 'write-close') {
          console.log('PERSIST WRITE-CLOSE closing inside debounce window');
          window.close(); // must flush via handshake, then quit
        } else {
          await wait(1000); // debounced save lands
          console.log('PERSIST WRITE-KILL exiting abruptly');
          app.exit(0);
        }
        return;
      }
      // read phase
      const checks = await window.webContents.executeJavaScript(`(() => {
        const s = window.BF.state.settings;
        return {
          scrollSpeed: s.scrollSpeed, offsetMs: s.offsetMs,
          judgementY: s.judgementY, comboSize: s.comboSize,
          judgementSize: s.judgementSize, laneCover: s.laneCover,
          countdownMs: s.countdownMs, countInBeats: s.countInBeats,
          countInVolume: s.countInVolume, showEarlyLate: s.showEarlyLate,
          showHitError: s.showHitError, showCombo: s.showCombo,
          noFail: s.noFail, rate: s.rate, mirror: s.mirror, random: s.random,
          effects: s.effects, bgDim: s.bgDim, bgBlur: s.bgBlur,
          noteSize: s.noteSize, laneWidthScale: s.laneWidthScale,
          uiScale: s.uiScale, showFps: s.showFps, reduceMotion: s.reduceMotion,
          skin: s.skin, lane0: s.activeSkin.laneColors4[0],
          noteShape: s.activeSkin.noteShape, receptorStyle: s.activeSkin.receptorStyle,
          customSkins: s.customSkins.length, activeCustomSkinId: s.activeCustomSkinId,
          musicVolume: s.musicVolume, sfxVolume: s.sfxVolume,
          masterVolume: s.masterVolume, previewVolume: s.previewVolume,
          hitsoundStyle: s.hitsoundStyle, muteOnBlur: s.muteOnBlur,
          keybinds4: s.keybinds4.join(','), keybinds7: s.keybinds7.join(','),
          pauseKey: s.pauseKey, restartKey: s.restartKey,
          autoCheckUpdates: s.autoCheckUpdates,
          // UI reflects restored values too:
          musicSlider: Number(document.querySelector('#set-music-vol').value),
          scrollSlider: Number(document.querySelector('#set-scroll').value)
        };
      })()`);
      const expectedMusic = Number(process.env.BIASBEAT_EXPECT_MUSIC || '0.33');
      const ok = checks.scrollSpeed === 1.9 && checks.offsetMs === -72 &&
        checks.countdownMs === 2500 && checks.countInBeats === 8 &&
        checks.countInVolume === 0.31 && checks.showCombo === false &&
        checks.noFail === true && checks.rate === 1.1 && checks.mirror === true &&
        checks.effects === 'high' && checks.bgDim === 0.61 && checks.bgBlur === 7 &&
        checks.noteSize === 1.3 && checks.uiScale === 1.1 && checks.showFps === true &&
        checks.skin === 'photocard-binder' && checks.lane0 === '#ff8fb8' &&
        checks.noteShape === 'bar' && checks.receptorStyle === 'bar' &&
        checks.customSkins === 1 && checks.activeCustomSkinId === null &&
        checks.musicVolume === expectedMusic && checks.sfxVolume === 0.44 &&
        checks.masterVolume === 0.66 && checks.previewVolume === 0.22 &&
        checks.hitsoundStyle === 'pop' && checks.muteOnBlur === true &&
        checks.keybinds4 === 'KeyA,KeyS,KeyK,KeyL' &&
        checks.keybinds7 === 'KeyA,KeyS,KeyD,Space,KeyJ,KeyK,KeyL' &&
        checks.pauseKey === 'KeyP' && checks.restartKey === 'KeyR' &&
        checks.autoCheckUpdates === false &&
        Math.abs(checks.musicSlider - expectedMusic) <= 0.025 && checks.scrollSlider === 1.9 &&
        errors.length === 0;
      console.log('PERSIST CHECKS ' + JSON.stringify(checks));
      console.log('PERSIST ' + (ok ? 'PASS' : 'FAIL') +
        ' consoleErrors=' + JSON.stringify(errors));
      app.exit(ok ? 0 : 1);
    } catch (err) {
      console.error('PERSIST FAIL ' + (err && err.stack || err));
      app.exit(1);
    }
  });
}

/* Headless smoke test (dev only): BIASBEAT_SMOKE=1 electron .
 * Drives song select -> gameplay -> editor plus the v1.1 import
 * pipeline (corrupt file, map+audio pair, audio alone, map alone via
 * the attach prompt, drop overlay) through the renderer's public BF
 * API. Exits non-zero on console errors or failed checks. */
function runSmoke(window) {
  const errors = [];
  window.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3) errors.push(message);
  });
  window.webContents.once('did-finish-load', async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    try {
      await wait(1200);
      const checks = await window.webContents.executeJavaScript(`(async () => {
        const out = {};
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        out.title = document.title;
        out.songCards = document.querySelectorAll('.song-card').length;
        out.hasMapKpopButton = !!document.querySelector('#btn-map-kpop');
        out.builtinCount = window.BF.state.maps.filter(m => m.source === 'builtin').length;
        out.tutorialCount = window.BF.state.maps.filter(m => m.source === 'tutorial').length;
        out.tutorialsFirst = window.BF.state.maps.slice(0, 3).map(m => m.id).join(',') ===
          'tutorial-1,tutorial-2,tutorial-3';
        out.firstLaunchPromptShown = !document.querySelector('#modal').hidden &&
          /Tutorial 1/.test(document.querySelector('#modal-body').textContent);
        const skipBtn = [...document.querySelectorAll('#modal-actions button')]
          .find(b => /skip/i.test(b.textContent));
        if (skipBtn) skipBtn.click();
        await sleep(200);
        out.versionShown = (document.querySelector('#update-version') || {}).textContent || '';

        // --- v1.1 import pipeline ---
        const wavBytes = (() => {
          const rate = 8000, secs = 2, n = rate * secs;
          const buf = new ArrayBuffer(44 + n * 2);
          const v = new DataView(buf);
          const wstr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
          wstr(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); wstr(8, 'WAVEfmt ');
          v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
          v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
          v.setUint16(32, 2, true); v.setUint16(34, 16, true);
          wstr(36, 'data'); v.setUint32(40, n * 2, true);
          for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(i / 20) * 8000), true);
          return new Uint8Array(buf);
        })();
        const sampleMapText = title => {
          const map = window.BF.newCustomMap({ type: 'file', fileName: 'Smoke Song.wav' }, 'Smoke Song.wav');
          map.title = title; map.artist = 'Smoke Artist'; map.durationMs = 2000;
          map.notes = [{ time: 500, lane: 0 }, { time: 1000, lane: 1, endTime: 1500 }, { time: 1500, lane: 2 }];
          return window.BF.parsers.serializeNative(map);
        };
        const before = window.BF.state.customMaps.length;

        // Corrupt map: error, nothing imported.
        const corrupt = await window.BF.importFiles([{ name: 'bad.biasbeat', text: 'not json at all' }]);
        out.corruptRejected = corrupt.ok === false && window.BF.state.customMaps.length === before;
        out.corruptToast = document.querySelector('#toast').textContent;

        // Unsupported file: error, nothing imported.
        const unsupported = await window.BF.importFiles([{ name: 'notes.txt', text: 'hello' }]);
        out.unsupportedRejected = unsupported.ok === false && window.BF.state.customMaps.length === before;

        // Map + audio together: paired automatically, stage selected.
        const pair = await window.BF.importFiles([
          { name: 'smoke-song.biasbeat', text: sampleMapText('Smoke Paired Stage') },
          { name: 'Smoke Song.wav', bytes: wavBytes }
        ]);
        out.pairImported = pair.ok === true && window.BF.state.customMaps.length === before + 1;
        const pairedMap = window.BF.state.customMaps[window.BF.state.customMaps.length - 1];
        out.pairAudioAttached = !!(pairedMap.audio && pairedMap.audio.type === 'file' && pairedMap.audio.storedName);
        out.pairSelected = window.BF.state.selectedId === pairedMap.id &&
          document.querySelector('#screen-stage').classList.contains('active');

        // Legacy .biasbeat.json still imports (pair it to skip the prompt).
        const legacy = await window.BF.importFiles([
          { name: 'legacy.biasbeat.json', text: sampleMapText('Smoke Legacy Stage') },
          { name: 'Smoke Song.wav', bytes: wavBytes }
        ]);
        out.legacyImported = legacy.ok === true;

        // Audio alone: new map in the editor, title guessed from filename.
        const audioOnly = await window.BF.importFiles([{ name: 'Smoke Artist - Solo Song.wav', bytes: wavBytes }]);
        out.audioOnlyEditor = audioOnly.ok === true &&
          document.querySelector('#screen-editor').classList.contains('active');
        out.audioOnlyTitle = window.BF.editor.currentMap().title;
        window.BF.showScreen('stage'); window.BF.renderSongList();

        // Map alone: attach prompt appears; choose the tutorial track.
        const lonePromise = window.BF.importFiles([{ name: 'lone.biasbeat', text: sampleMapText('Smoke Lone Stage') }]);
        await sleep(600);
        out.lonePromptShown = !document.querySelector('#modal').hidden;
        const builtinBtn = [...document.querySelectorAll('#modal-actions button')]
          .find(b => /tutorial track/i.test(b.textContent));
        if (builtinBtn) builtinBtn.click();
        const lone = await lonePromise;
        out.loneImported = lone.ok === true &&
          window.BF.state.customMaps.some(m => m.title === 'Smoke Lone Stage');

        // Drop overlay shows/hides.
        window.BF.showDropOverlay(true);
        out.dropOverlayShown = !document.querySelector('#drop-overlay').hidden;
        window.BF.showDropOverlay(false);
        out.dropOverlayHidden = document.querySelector('#drop-overlay').hidden;

        // Package (.biasbeatset) import: chart + song inside, no prompt.
        const pkgBytes = window.BF.packages.buildBiasBeatSet({
          charts: [{ fileName: 'Smoke Package [Comeback].biasbeat',
                     text: sampleMapText('Smoke Package Stage') }],
          audio: { fileName: 'Smoke Song.wav', bytes: wavBytes },
          title: 'Smoke Package Stage', artist: 'Smoke Artist'
        });
        const pkgResult = await window.BF.importFiles(
          [{ name: 'smoke-package.biasbeatset', bytes: pkgBytes }]);
        const pkgMap = window.BF.state.customMaps.find(m => m.title === 'Smoke Package Stage');
        out.packageImported = pkgResult.ok === true && !!pkgMap &&
          pkgMap.audio.type === 'file' && !!pkgMap.audio.storedName &&
          document.querySelector('#modal').hidden;

        // Maps folder: imported maps are .biasbeat files on disk,
        // rescan sees the same set, Settings buttons exist.
        window.BF.ensureSettingsInit();
        out.mapsFolderButtons = !!document.querySelector('#btn-open-maps') &&
          !!document.querySelector('#btn-refresh-maps');
        const rescanned = await window.biasBeatAPI.rescanMaps(true);
        const rescannedCached = await window.biasBeatAPI.rescanMaps();
        out.mapsRescanUnchangedCached = !!rescannedCached &&
          rescannedCached.unchanged === true && !rescannedCached.maps;
        out.mapsRescanMatches = !!rescanned &&
          rescanned.maps.length === window.BF.state.customMaps.length &&
          rescanned.maps.some(m => m.title === 'Smoke Package Stage') &&
          /maps$/.test(rescanned.dir);
        out.mapsRescanNoChange = (await window.BF.rescanMaps({ force: true })) === false;

        // --- tutorial stages ---
        const t1 = window.BF.state.maps.find(m => m.id === 'tutorial-1');
        out.tutorialBadge = document.body.textContent.includes('🎓');
        await window.BF.startGame(t1, {});
        await sleep(700);
        out.tutorialPlayable = window.BF.game.isRunning() &&
          document.querySelector('#screen-game').classList.contains('active') &&
          document.querySelector('#modal').hidden;
        window.BF.game.pause();
        out.tutorialPaused = window.BF.game.isPaused();
        window.BF.game.resume();
        window.BF.game.quit();
        await sleep(300);
        // Completion persists + Next tutorial offered.
        window.BF.showResults({ mapId: 'tutorial-1', title: t1.title, artist: t1.artist,
          difficultyName: 'Tutorial', keys: 4, rate: 1, grade: 'S', score: 12345,
          accuracy: 95.5, maxCombo: 40, counts: { Marvelous: 30, Perfect: 10 },
          errors: [0, 10, -12] }, false);
        await sleep(200);
        out.tutorialCompletionPersisted = !!window.BF.state.tutorialDone['tutorial-1'];
        out.nextTutorialOffered = !document.querySelector('#res-next-tutorial').hidden;
        document.querySelector('#res-next-tutorial').click();
        await sleep(700);
        out.nextTutorialStarts = window.BF.game.isRunning() &&
          window.BF.state.selectedId === 'tutorial-2';
        window.BF.game.quit();
        await sleep(300);
        window.BF.renderSongList();
        out.tutorialCheckmark = document.body.textContent.includes('✓ Completed');
        // Editing a tutorial creates a custom copy; default remains.
        window.BF.state.selectedId = 'tutorial-1';
        window.BF.renderSongList();
        document.querySelector('#detail-remix').click();
        await sleep(600);
        const remix = window.BF.editor.currentMap();
        out.tutorialRemixIsCopy = remix.source === 'custom' && remix.id !== 'tutorial-1' && !remix.tutorial;
        window.BF.showScreen('stage'); window.BF.renderSongList();
        out.tutorialDefaultRemains = window.BF.state.maps.some(m => m.id === 'tutorial-1' && m.source === 'tutorial');

        // --- v1.2 settings tabs ---
        document.querySelector('#nav-settings').click();
        await sleep(300);
        out.settingsActive = document.querySelector('#screen-settings').classList.contains('active');
        out.settingsTabs = document.querySelectorAll('.settings-tab').length;
        out.settingsPreview = !!document.querySelector('#settings-preview-canvas');
        out.libraryButton = !!document.querySelector('#btn-open-library');
        out.calibrationButton = !!document.querySelector('#btn-calibrate');
        out.noNavFullscreen = !document.querySelector('#btn-fullscreen') &&
          !document.querySelector('#topbar #set-fullscreen');
        out.settingsFullscreenToggle = !!document.querySelector(
          '.settings-panel[data-panel="graphics"] #set-fullscreen');
        // FPS cap UI (v1.4.5): select exists in Graphics, choosing an
        // uncapped value from a display launch shows restart prompt.
        const fpsCapSel = document.querySelector(
          '.settings-panel[data-panel="graphics"] #set-fps-cap');
        out.fpsCapUi = !!fpsCapSel && fpsCapSel.options.length === 5 &&
          window.BF.state.appliedFpsCap === 'display';
        if (fpsCapSel) {
          fpsCapSel.value = '240';
          fpsCapSel.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(150);
          out.fpsCapRestartPrompt = !document.querySelector('#fps-cap-restart-row').hidden &&
            window.BF.state.settings.fpsCap === '240';
          fpsCapSel.value = 'display';
          fpsCapSel.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(150);
          out.fpsCapPromptClears = document.querySelector('#fps-cap-restart-row').hidden &&
            window.BF.state.settings.fpsCap === 'display';
        }
        const tabPanels = [];
        for (const tab of document.querySelectorAll('.settings-tab')) {
          tab.click();
          await sleep(120);
          const panel = document.querySelector('.settings-panel.active');
          tabPanels.push(panel ? panel.dataset.panel : 'none');
        }
        out.settingsPanels = tabPanels.join(',');
        // Hit sounds: Stream Pop default + Creamy Keyboard picker,
        // same sound per style for taps/holds, custom import present.
        out.hitsoundDefault = window.BF.state.settings.hitsoundStyle === 'pop' &&
          window.BF.hitsound.HITSOUND_STYLES.join(',') === 'pop,creamy' &&
          document.querySelector('#set-hitsound') &&
          document.querySelector('#set-hitsound').options.length === 2 &&
          document.querySelector('#set-hitsound').value === 'pop' &&
          !!document.querySelector('#btn-import-hitsound') &&
          !!document.querySelector('#hitsound-file');
        try {
          window.BF.audio.ensureCtx();
          // Deterministic voice check. The old version asserted
          // hitBurst >= 3 after sleep(10) spacing: hitBurst resets
          // whenever the gap between hits reaches 18ms (and hits
          // within 6ms are chord-deduped, suspended-ctx hits are
          // dropped), so timer jitter under load flaked it. Now:
          // poll until the ctx is actually running, space hits by
          // the AUDIO clock (past the 6ms dedupe window, however
          // long that takes in wall time), and assert the exact
          // number of voices started via the monotonic counter.
          for (let i = 0; i < 100 &&
               window.BF.audio.ctx.state !== 'running'; i++) {
            await window.BF.audio.ctx.resume().catch(() => {});
            await sleep(20);
          }
          window.BF.audio.setVolumes(0.8, 0.5, 1);
          out.builtinHitsoundDecoded =
            await window.BF.audio.whenBuiltinHitsoundReady(3000);
          window.BF.audio.setHitsoundStyle('creamy');
          const voicesBefore = window.BF.audio.hitVoiceCount;
          const hitArgs = [
            { judgement: 'Marvelous', combo: 100 },
            { judgement: 'Bad' },
            { kind: 'hold-tick' },
            { kind: 'hold-release' },
            true,
            { judgement: 'Perfect' }, { judgement: 'Perfect' },
            { judgement: 'Perfect' }, { judgement: 'Perfect' }
          ];
          for (const arg of hitArgs) {
            const lastAt = window.BF.audio.lastHitAt;
            // Wait (bounded) until the audio clock is >25ms past
            // the previous hit so this one cannot be deduped.
            for (let i = 0; i < 200 &&
                 window.BF.audio.ctx.currentTime - lastAt < 0.025; i++) {
              await sleep(5);
            }
            window.BF.audio.hitSound(arg);
          }
          // hitArgs includes one hold-tick, which must stay silent
          // (press/release only) — voices = args minus that tick.
          out.holdTickSilent =
            window.BF.audio.hitVoiceCount - voicesBefore ===
              hitArgs.length - 1;
          out.hitsoundVoicesFire =
            window.BF.audio.ctx.state === 'running' &&
            out.holdTickSilent;
          // Stream Pop synth voices fire too, then restore default.
          window.BF.audio.setHitsoundStyle('pop');
          for (let i = 0; i < 3; i++) {
            const lastAt = window.BF.audio.lastHitAt;
            for (let j = 0; j < 200 &&
                 window.BF.audio.ctx.currentTime - lastAt < 0.025; j++) {
              await sleep(5);
            }
            window.BF.audio.hitSound({ judgement: 'Perfect' });
          }
          out.hitsoundVoicesFire = out.hitsoundVoicesFire &&
            window.BF.audio.hitVoiceCount - voicesBefore ===
              hitArgs.length - 1 + 3;
          out.hitsoundVoiceDelta =
            window.BF.audio.hitVoiceCount - voicesBefore;
          // Custom hitsound: 0.1s 44.1kHz mono WAV generated inline.
          const sr = 44100, n = 4410, buf = new ArrayBuffer(44 + n * 2);
          const dv = new DataView(buf);
          const wstr = (o, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
          wstr(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); wstr(8, 'WAVEfmt ');
          dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
          dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true);
          dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
          wstr(36, 'data'); dv.setUint32(40, n * 2, true);
          for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.round(12000 * Math.sin(i / 8) * (1 - i / n)), true);
          let bin = ''; const bytes = new Uint8Array(buf);
          for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
          window.BF.audio.setCustomHitsound({ name: 'smoke.wav',
            dataUrl: 'data:audio/wav;base64,' + btoa(bin) });
          await sleep(600);
          out.customHitsoundDecoded = !!window.BF.audio.customHitsoundBuffer;
          const customVoicesBefore = window.BF.audio.hitVoiceCount;
          window.BF.audio.hitSound({ judgement: 'Perfect' });
          window.BF.audio.hitSound({ kind: 'hold-tick' });
          out.holdTickSilent = out.holdTickSilent &&
            window.BF.audio.hitVoiceCount - customVoicesBefore === 1;
          window.BF.audio.setCustomHitsound(null);
          out.customHitsoundCleared = !window.BF.audio.customHitsoundBuffer;
        } catch (e) { out.hitsoundVoicesFire = false; out.hitsoundError = String(e); }
        document.querySelector('[data-tab="audio"]').click();
        document.querySelector('#btn-test-hitsound').click();
        await sleep(900);
        out.hitsoundTestButton = true;
        // Change representative controls across tabs.
        const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
        const scroll = document.querySelector('#set-scroll');
        scroll.value = '1.6'; fire(scroll, 'input');
        const offset = document.querySelector('#set-offset');
        offset.value = '-45'; fire(offset, 'input');
        document.querySelector('[data-tab="graphics"]').click();
        const effects = document.querySelector('#set-effects');
        effects.value = 'high'; fire(effects, 'change');
        const noteSize = document.querySelector('#set-note-size');
        noteSize.value = '1.25'; fire(noteSize, 'input');
        const skin = document.querySelector('#set-skin');
        skin.value = 'sky-pop'; fire(skin, 'change');
        document.querySelector('[data-tab="audio"]').click();
        const master = document.querySelector('#set-master-vol');
        master.value = '0.7'; fire(master, 'input');
        await sleep(200);
        const st = window.BF.state.settings;
        out.settingsApplied = st.scrollSpeed === 1.6 && st.offsetMs === -45 &&
          st.effects === 'high' && st.noteSize === 1.25 && st.skin === 'photocard-binder' &&
          st.masterVolume === 0.7 && st.hitsoundStyle === 'pop';
        await window.BF.saveData();
        const persisted = await window.biasBeatAPI.loadData();
        out.settingsPersisted = !!(persisted && persisted.settings &&
          persisted.settings.effects === 'high' && persisted.settings.offsetMs === -45 &&
          persisted.settings.skin === 'photocard-binder' && persisted.settings.countdownMs === 1800 &&
          persisted.settings.pauseKey === 'Escape');
        // Reset back to defaults for the rest of the smoke run.
        window.BF.state.settings = window.BF.logic.mergeSettings(null);
        await window.BF.saveData();
        window.BF.showScreen('stage'); window.BF.renderSongList();
        await sleep(200);


        // --- v1.3 song select / preview / volume ---
        // Two difficulties of one set group into a single list row.
        const setBase = window.BF.newCustomMap({ type: 'builtin', trackId: 'tutorial-1' });
        for (const [diffName, n] of [['Debut', 40], ['Comeback', 90]]) {
          const m = JSON.parse(JSON.stringify(setBase));
          m.id = 'smoke-set-' + diffName.toLowerCase();
          m.title = 'Smoke Set Song'; m.artist = 'Smoke Artist'; m.creator = 'Smoke Mapper';
          m.difficultyName = diffName; m.durationMs = 180000; m.bpm = 120;
          m.sections = [{ time: 0, label: 'Intro' }, { time: 60000, label: 'Chorus' }];
          // Comeback denser per second so its standardized rating sorts
          // above Debut (equal spacing would rate both the same).
          m.notes = Array.from({ length: n }, (_, i) => ({
            time: 1000 + i * (diffName === 'Comeback' ? 250 : 500), lane: i % 4 }));
          window.BF.state.customMaps.push(m);
        }
        window.BF.state.selectedId = 'smoke-set-debut';
        window.BF.renderSongList();
        [...document.querySelectorAll('.song-card')]
          .find(c => c.textContent.includes('Smoke Set Song')).click();
        await sleep(700); // preview debounce + start
        const setRows = [...document.querySelectorAll('.song-card')]
          .filter(c => c.textContent.includes('Smoke Set Song'));
        out.setGrouped = setRows.length === 1 &&
          setRows[0].textContent.includes('2 difficulties');
        out.difficultyRows = document.querySelectorAll('.difficulty-row').length;
        out.detailPanel = !!document.querySelector('.detail-cover') &&
          !!document.querySelector('#preview-bar');
        const pv = window.BF.previewState();
        out.previewHighlight = !!pv && pv.startMs === 60000 && pv.label === 'Chorus';
        out.previewUi = document.querySelector('#preview-label').textContent.includes('Chorus');
        // ArrowRight switches difficulty within the set.
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight', bubbles: true }));
        await sleep(150);
        out.difficultyNav = window.BF.state.selectedId === 'smoke-set-comeback' &&
          document.querySelector('.difficulty-row.active').textContent.includes('Comeback');
        // ArrowDown moves to another set.
        const beforeSet = window.BF.state.selectedSetKey;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown', bubbles: true }));
        await sleep(150);
        out.setNav = window.BF.state.selectedSetKey !== beforeSet;
        // --- preview latency: decoded-buffer LRU + neighbor preload ---
        const previewWavBytes = (() => {
          const rate = 22050, secs = 8, n = rate * secs;
          const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
          const wstr = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
          wstr(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); wstr(8, 'WAVEfmt ');
          v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
          v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
          v.setUint16(32, 2, true); v.setUint16(34, 16, true); wstr(36, 'data');
          v.setUint32(40, n * 2, true);
          for (let i = 0; i < n; i++) v.setInt16(44 + i * 2,
            Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 8000), true);
          return new Uint8Array(buf);
        })();
        for (const name of ['Cache A', 'Cache B', 'Cache C']) {
          const m = JSON.parse(JSON.stringify(setBase));
          m.id = 'smoke-' + name.toLowerCase().replace(' ', '-');
          m.title = 'Smoke ' + name; m.artist = 'Smoke Artist'; m.creator = 'Smoke Mapper';
          m.difficultyName = 'Debut'; m.durationMs = 8000; m.bpm = 120;
          m.sections = [{ time: 0, label: 'Intro' }, { time: 1000, label: 'Chorus' }];
          m.notes = Array.from({ length: 20 }, (_, i) => ({ time: 1000 + i * 250, lane: i % 4 }));
          m.audio = await window.BF.storage.storeBytes("audio", name + ".wav", previewWavBytes, 'audio/wav');
          window.BF.state.customMaps.push(m);
        }
        window.BF.renderSongList();
        const clickCard = title => [...document.querySelectorAll('.song-card')]
          .find(c => c.textContent.includes(title)).click();
        const stats0 = window.BF.previewStats();
        clickCard('Smoke Cache B'); // cold: read + decode
        await sleep(600);
        const statsCold = window.BF.previewStats();
        // Neighbor preload may already have decoded B before the
        // click (that's the point); accept decode/cache/inflight.
        out.previewColdDecode = statsCold.decodes >= stats0.decodes &&
          ['decode', 'cache', 'inflight'].includes(statsCold.lastSource);
        out.previewColdLatencyMs = statsCold.lastLatencyMs;
        await sleep(1600); // idle neighbor preload (A + C)
        const statsPre = window.BF.previewStats();
        out.previewNeighborPreload = statsPre.preloads >= 1 && statsPre.cacheSize >= 2;
        clickCard('Smoke Cache A'); // preloaded neighbor: cache hit
        await sleep(300);
        const statsHit = window.BF.previewStats();
        out.previewCacheHit = statsHit.lastSource === 'cache' &&
          statsHit.decodes === statsPre.decodes;
        out.previewCacheLatencyMs = statsHit.lastLatencyMs;
        clickCard('Smoke Cache B'); // revisit: still cached, no decode
        await sleep(300);
        const statsRevisit = window.BF.previewStats();
        out.previewRevisitNoDecode = statsRevisit.lastSource === 'cache' &&
          statsRevisit.decodes === statsPre.decodes &&
          statsRevisit.lastLatencyMs < 100;
        // Rapid arrow navigation must not decode every passed set.
        const decodesBeforeNav = window.BF.previewStats().decodes;
        for (let i = 0; i < 5; i++) {
          window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown', bubbles: true }));
          await sleep(10);
        }
        await sleep(40); // still inside the 150ms settle debounce
        out.previewRapidNavNoDecode =
          window.BF.previewStats().decodes === decodesBeforeNav;
        await sleep(600); // settled preview starts
        // Clip cache: several sets cached, bytes stay clip-sized
        // (full-song buffers would be ~10x this for 8s wav; real
        // 3min songs were ~63MB each and evicted each other).
        const statsClip = window.BF.previewStats();
        out.previewClipCacheSmall = statsClip.cacheSize >= 3 &&
          statsClip.cacheBytes < 24 * 1024 * 1024;
        // Hover preload: mousing over a card decodes its clip
        // before any click/selection.
        const hoverMap = JSON.parse(JSON.stringify(setBase));
        hoverMap.id = 'smoke-cache-d'; hoverMap.title = 'Smoke Cache D';
        hoverMap.artist = 'Smoke Artist'; hoverMap.creator = 'Smoke Mapper';
        hoverMap.difficultyName = 'Debut'; hoverMap.durationMs = 8000; hoverMap.bpm = 120;
        hoverMap.sections = [{ time: 0, label: 'Intro' }, { time: 1000, label: 'Chorus' }];
        hoverMap.notes = Array.from({ length: 20 }, (_, i) => ({ time: 1000 + i * 250, lane: i % 4 }));
        hoverMap.audio = await window.BF.storage.storeBytes("audio", "Cache D.wav", previewWavBytes, 'audio/wav');
        window.BF.state.customMaps.push(hoverMap);
        window.BF.renderSongList();
        const decodesBeforeHover = window.BF.previewStats().decodes;
        const hoverCard = [...document.querySelectorAll('.song-card')]
          .find(c => c.textContent.includes('Smoke Cache D'));
        out.previewHoverCardDebug = [hoverCard.isConnected,
          typeof hoverCard.onmouseenter,
          document.querySelectorAll('.song-card').length].join('/');
        hoverCard.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        hoverCard.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        for (let i = 0; i < 30 &&
          window.BF.previewStats().decodes === decodesBeforeHover; i++) await sleep(100);
        out.previewHoverDecodeDelta =
          window.BF.previewStats().decodes - decodesBeforeHover;
        // Hover (or neighbor) preload means clicking the card now
        // previews from cache with no fresh decode.
        const decodesBeforeClick = window.BF.previewStats().decodes;
        hoverCard.click();
        await sleep(500);
        out.previewHoverDebug = [decodesBeforeHover, decodesBeforeClick,
          window.BF.previewStats().decodes,
          window.BF.previewStats().lastSource,
          window.BF.previewStats().preloads,
          window.BF.previewStats().cacheSize].join('/');
        out.previewHoverPreload =
          window.BF.previewStats().decodes === decodesBeforeClick &&
          ['cache', 'already-playing'].includes(
            window.BF.previewStats().lastSource);
        // Volume hotkeys + pause sliders, persisted.
        window.BF.state.settings.countdownMs = 0; // Skip: lead-in must still cover first note
        const early = JSON.parse(JSON.stringify(setBase));
        early.id = 'smoke-early'; early.title = 'Smoke Early'; early.durationMs = 30000;
        early.notes = [{ time: 300, lane: 0 }, { time: 1000, lane: 1 }, { time: 2000, lane: 2 }];
        window.BF.state.customMaps.push(early);
        window.BF.state.settings.musicVolume = 0.8;
        window.BF.state.settings.sfxVolume = 0.5;
        await window.BF.startGame(early, {});
        await sleep(400);
        out.leadInCoversFirstNote = window.BF.game.leadInMs() >= 1200 &&
          window.BF.game.positionMs() < 0;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'BracketRight', bubbles: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Semicolon', bubbles: true }));
        await sleep(150);
        out.volumeHotkeys = window.BF.state.settings.musicVolume === 0.85 &&
          window.BF.state.settings.sfxVolume === 0.45 &&
          document.querySelector('#toast').textContent.includes('Hit sound');
        window.BF.game.pause();
        await sleep(200);
        const pauseSlider = document.querySelector('#pause-music-vol');
        out.pauseSlidersShown = !document.querySelector('#pause-overlay').hidden &&
          !!pauseSlider && Number(pauseSlider.value) === 0.85;
        pauseSlider.value = '0.4';
        pauseSlider.dispatchEvent(new Event('input', { bubbles: true }));
        const sfxSlider = document.querySelector('#pause-sfx-vol');
        sfxSlider.value = '0.9';
        sfxSlider.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(700); // save debounce
        const persistedVol = await window.biasBeatAPI.loadData();
        out.pauseSlidersPersist = window.BF.state.settings.musicVolume === 0.4 &&
          window.BF.state.settings.sfxVolume === 0.9 &&
          persistedVol.settings.musicVolume === 0.4 &&
          persistedVol.settings.sfxVolume === 0.9;
        window.BF.game.quit();
        await sleep(300);
        window.BF.state.settings = window.BF.logic.mergeSettings(null);
        await window.BF.saveData();
        window.BF.showScreen('stage'); window.BF.renderSongList();
        await sleep(200);


        // --- v1.4 skin editor + count-in ---
        document.querySelector('#nav-settings').click();
        document.querySelector('[data-tab="skin"]').click();
        await sleep(300);
        out.skinPanelActive = document.querySelector('.settings-panel.active').dataset.panel === 'skin' &&
          getComputedStyle(document.querySelector('[data-tab="skin"]')).display === 'none';
        out.skinPresetButtons = document.querySelectorAll('#skin-preset-row button').length;
        out.skinLaneColorInputs = document.querySelectorAll('#skin-lane-colors input[type="color"]').length;
        const lane0 = document.querySelector('#skin-lane-colors input[type="color"]');
        lane0.value = '#00ff00';
        lane0.dispatchEvent(new Event('input', { bubbles: true }));
        const shapeSel = document.querySelector('#skin-note-shape');
        shapeSel.value = 'diamond';
        shapeSel.dispatchEvent(new Event('change', { bubbles: true }));
        const recSel = document.querySelector('#skin-receptor-style');
        recSel.value = 'ring';
        recSel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(150);
        out.skinEdited = window.BF.state.settings.activeSkin.laneColors4[0] === '#00ff00' &&
          window.BF.state.settings.activeSkin.noteShape === 'diamond' &&
          window.BF.state.settings.activeSkin.receptorStyle === 'ring';
        // 7K editing shows 7 lane pickers.
        document.querySelector('#skin-keys-7').click();
        await sleep(150);
        out.skin7kPickers = document.querySelectorAll('#skin-lane-colors input[type="color"]').length === 7;
        document.querySelector('#skin-keys-4').click();
        // Import a generated PNG as the tap-note image.
        const pngDataUrl = (() => {
          const c = document.createElement('canvas'); c.width = 64; c.height = 32;
          const g = c.getContext('2d');
          g.fillStyle = '#ff00ff'; g.beginPath(); g.arc(32, 16, 14, 0, Math.PI * 2); g.fill();
          return c.toDataURL('image/png');
        })();
        const pngBlob = new Blob([Uint8Array.from(atob(pngDataUrl.split(',')[1]),
          ch => ch.charCodeAt(0))], { type: 'image/png' });
        document.querySelector('#skin-image-slot').value = 'tap';
        const imgOk = await window.BF.skinEditor.importImageFile(
          new File([pngBlob], 'smoke-note.png', { type: 'image/png' }));
        await sleep(200);
        out.skinImageImported = imgOk === true &&
          !!window.BF.state.settings.activeSkin.images.tap &&
          document.querySelectorAll('.skin-image-row').length === 1;
        // Save as named skin, persist, export -> reset -> import.
        document.querySelector('#skin-name').value = 'Garish Smoke';
        document.querySelector('#skin-save').click();
        await sleep(200);
        // 2.0: Binder is the skin; saving a custom skin is blocked.
        out.skinSaved = window.BF.state.settings.customSkins.length === 0 &&
          !window.BF.state.settings.activeCustomSkinId;
        await window.BF.saveData();
        const persistedSkin = await window.biasBeatAPI.loadData();
        out.skinPersisted = persistedSkin.settings.skin === 'photocard-binder' &&
          persistedSkin.settings.customSkins.length === 0;
        const exported = window.BF.skinEditor.exportText();
        window.BF.skinEditor.reset();
        await sleep(150);
        out.skinReset = window.BF.state.settings.activeSkin.laneColors4[0] !== '#00ff00' &&
          !window.BF.state.settings.activeSkin.images.tap;
        let importBlocked = false;
        try { window.BF.skinEditor.importText(exported); }
        catch (e) { importBlocked = /Photocard Binder is the skin/.test(String(e)); }
        await sleep(200);
        out.skinExportImport = importBlocked &&
          window.BF.state.settings.activeSkin.basePreset === 'photocard-binder' &&
          window.BF.state.settings.customSkins.length === 0;
        // Garish it up for the screenshots + gameplay render check.
        const garish = window.BF.state.settings.activeSkin;
        garish.laneColors4 = ['#00ff00', '#ff00ff', '#ffff00', '#00ffff'];
        garish.laneColors7 = ['#00ff00', '#ff00ff', '#ffff00', '#00ffff', '#ff6600', '#6600ff', '#ffffff'];
        garish.playfield = { color: '#220044', opacity: 0.55 };
        garish.judgementLine = { show: true, style: 'glow', color: '#ffff00', opacity: 0.9 };
        garish.comboColor = '#00ff00';
        garish.hitEffect = 'ring';
        window.BF.state.settings.effects = 'high';
        window.BF.skinEditor.render();
        window.BF.drawSettingsPreview();

        // Count-in: clicks on the grid, scheduled, restart replays, Off disables.
        window.BF.state.settings.countInBeats = 4;
        window.BF.state.settings.countdownMs = 0;
        const earlyMap = window.BF.state.customMaps.find(m => m.id === 'smoke-early');
        await window.BF.startGame(earlyMap, {});
        await sleep(700);
        const clicks = window.BF.game.countIn();
        out.countInSchedule = clicks.length === 4 &&
          clicks.map(c => c.songMs).join(',') === '-2000,-1500,-1000,-500' &&
          clicks[3].accent === 'final' && window.BF.game.leadInMs() >= 2300;
        out.countInScheduled = window.BF.audio.countInState().total === 4 &&
          window.BF.audio.countInState().scheduled >= 1;
        out.countInGameplaySkin = document.querySelector('#screen-game').classList.contains('active');
        window.BF.game.restart();
        await sleep(700);
        out.countInRestartReplays = window.BF.game.countIn().length === 4 &&
          window.BF.audio.countInState().scheduled >= 1;
        window.BF.game.quit();
        await sleep(250);
        window.BF.state.settings.countInBeats = 0;
        await window.BF.startGame(earlyMap, {});
        await sleep(400);
        out.countInOff = window.BF.game.countIn().length === 0 &&
          window.BF.audio.countInState().total === 0;
        window.BF.game.quit();
        await sleep(250);
        window.BF.state.settings.countInBeats = 4;

        // Stale-background regression: play a red-bg stage, quit, then
        // start a blue-hue stage and sample the canvas in the SAME
        // synchronous turn (before audio/bg decode). The placeholder
        // must already be painted — never the previous song's frame.
        const solidBg = color => {
          const c = document.createElement('canvas'); c.width = c.height = 8;
          const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, 8, 8);
          return { dataUrl: c.toDataURL('image/png') };
        };
        const bgMapA = Object.assign({}, earlyMap, { id: 'smoke-bg-a', hue: 0, background: solidBg('#ff0000') });
        const bgMapB = Object.assign({}, earlyMap, { id: 'smoke-bg-b', hue: 240, background: solidBg('#0000ff') });
        await window.BF.startGame(bgMapA, {});
        for (let i = 0; i < 30 && !window.BF.game.bgState().hasImage; i++) await sleep(100);
        out.bgLoadedA = window.BF.game.bgState().hasImage;
        window.BF.game.quit();
        await sleep(200);
        const startB = window.BF.startGame(bgMapB, {}); // not awaited: sample mid-load
        const cv = document.getElementById('game-canvas');
        const px = cv.getContext('2d').getImageData(
          Math.floor(cv.width / 2), Math.floor(cv.height / 2), 1, 1).data;
        out.noStaleBackground = px[1] > 100; // binder placeholder; red frame green ~0
        await startB;
        for (let i = 0; i < 30 && !window.BF.game.bgState().hasImage; i++) await sleep(100);
        out.bgLoadedB = window.BF.game.bgState().hasImage;
        window.BF.game.quit();
        await sleep(200);

        // Lobby-images + album-open regression: stored-background
        // covers load, PLAY flips the album cover (even with
        // Reduce motion on, Clifton's setting), and returning to
        // the lobby shows every cover immediately (cache-warm
        // cards used to be dropped while detached).
        const coverPngBytes = await (async () => {
          const c = document.createElement('canvas'); c.width = 320; c.height = 180;
          const x = c.getContext('2d');
          const g = x.createLinearGradient(0, 0, 320, 180);
          g.addColorStop(0, '#ff4fa3'); g.addColorStop(1, '#38b6ff');
          x.fillStyle = g; x.fillRect(0, 0, 320, 180);
          const blob = await new Promise(r => c.toBlob(r, 'image/png'));
          return new Uint8Array(await blob.arrayBuffer());
        })();
        for (let i = 0; i < 4; i++) {
          const m = JSON.parse(JSON.stringify(setBase));
          m.id = 'smoke-cover-' + i; m.title = 'Smoke Cover ' + 'ABCD'[i];
          m.artist = 'Smoke Artist'; m.creator = 'Smoke Mapper';
          m.difficultyName = 'Debut'; m.durationMs = 30000; m.bpm = 120;
          m.notes = [{ time: 500, lane: 0 }, { time: 1000, lane: 1 }];
          m.background = await window.BF.storage.storeBytes(
            'background', 'smoke-cover-' + i + '.png', coverPngBytes, 'image/png');
          window.BF.state.customMaps.push(m);
        }
        window.BF.state.selectedId = 'smoke-cover-0';
        document.querySelector('#search').value = 'Smoke Cover';
        window.BF.showScreen('stage'); window.BF.renderSongList();
        const coverCards = () => [...document.querySelectorAll('.song-card')]
          .filter(c => c.textContent.includes('Smoke Cover'));
        const coversWithBg = () => coverCards()
          .filter(c => c.querySelector('.song-cover.has-bg')).length;
        for (let i = 0; i < 40 && coversWithBg() < 4; i++) await sleep(150);
        out.lobbyCoverDebug = [coverCards().length, coversWithBg(),
          window.BF.coverStats()];
        out.lobbyCoversLoad = coverCards().length === 4 && coversWithBg() === 4;
        for (let i = 0; i < 40 && window.BF.coverStats().thumbs < 4; i++) await sleep(150);
        out.coverThumbsCached = window.BF.coverStats().thumbs >= 4;
        window.BF.state.settings.reduceMotion = true;
        document.body.classList.add('reduce-motion');
        const coverMap = window.BF.state.customMaps.find(m => m.id === 'smoke-cover-0');
        window.BF.startGame(coverMap, {});
        await sleep(200);
        const album1 = window.BF.albumOpenState();
        await sleep(250);
        const album2 = window.BF.albumOpenState();
        out.albumOpenPlays = album1.playing && !album1.hidden && album1.opacity > 0;
        out.albumOpenFrames = album1.coverTransform !== album2.coverTransform ||
          (album2.coverAnimMs != null && album1.coverAnimMs != null &&
           album2.coverAnimMs > album1.coverAnimMs);
        out.albumCoverArt = album1.coverHasBg;
        // Reduce-motion flip is ~600ms: still playing at ~450ms.
        out.albumOpenGentleDuration = album1.coverAnimDurationMs === 600 &&
          album2.playing && !album2.hidden;
        await sleep(500);
        window.BF.game.quit();
        await sleep(200);
        // Normal flip is ~900ms: still playing at ~700ms, done after.
        window.BF.state.settings.reduceMotion = false;
        document.body.classList.remove('reduce-motion');
        window.BF.startGame(coverMap, {});
        await sleep(200);
        const album3 = window.BF.albumOpenState();
        await sleep(500);
        const album4 = window.BF.albumOpenState();
        out.albumOpenDuration = album3.coverAnimDurationMs === 900 &&
          album4.playing && !album4.hidden &&
          album3.coverTransform !== album4.coverTransform;
        await sleep(500);
        out.albumOpenEnds = window.BF.albumOpenState().hidden;
        window.BF.game.quit();
        // No sleep: quit() re-renders the lobby synchronously and
        // cache-warm covers must already be applied.
        out.lobbyCoversAfterPlay = coversWithBg() === 4 &&
          !!document.querySelector('.detail-cover.has-bg');
        window.BF.state.settings.reduceMotion = false;
        document.body.classList.remove('reduce-motion');
        document.querySelector('#search').value = '';
        window.BF.state.customMaps = window.BF.state.customMaps
          .filter(m => !m.id.startsWith('smoke-cover-'));
        window.BF.showScreen('stage'); window.BF.renderSongList();
        await sleep(200);

        // --- gameplay + editor regression ---
        const map = window.BF.state.maps[0];
        window.BF.startGame(map, {});
        await sleep(900);
        out.gameScreenActive = document.querySelector('#screen-game').classList.contains('active');
        out.gameRunning = !!(window.BF.game && window.BF.game.isRunning());
        window.BF.game.pause();
        out.paused = window.BF.game.isPaused();
        window.BF.game.resume();
        window.BF.game.quit();
        await sleep(300);
        await window.BF.editor.open(window.BF.newCustomMap());
        await sleep(500);
        out.editorActive = document.querySelector('#screen-editor').classList.contains('active');
        out.editorCanvas = !!document.querySelector('#editor-canvas');

        // --- v1.6 timing points + pattern tools ---
        const ed = window.BF.editor;
        const edMap = ed.currentMap();
        edMap.durationMs = 120000;
        ed._test.setViewTime(30000);
        document.querySelector('#ed-timing-bpm').value = '150';
        document.querySelector('#ed-add-timing').click();
        await sleep(150);
        const pts = ed._test.points();
        out.timingPointAdded = pts.length === 2 && pts[1].bpm === 150 &&
          pts[1].timeMs === 30000 &&
          document.querySelectorAll('#ed-timing-list li').length === 2;
        // Snap after the change uses 150 BPM grid (100ms 1/4 steps
        // from 30000), before it the original grid.
        out.timingSnapShifts = ed._test.snap(30160) === 30200 &&
          ed._test.snap(10160) !== 10200;
        // Pattern: place 3 notes, select, duplicate to playhead, mirror.
        const edState = ed._test.state();
        edState.addNotes([
          { time: 1000, lane: 0 }, { time: 1500, lane: 1, endTime: 2000 },
          { time: 2000, lane: 2 }]);
        ed._test.setSelectionNotes(edState.notes.filter(n => n.time <= 2000));
        ed._test.setViewTime(31000);
        ed._test.duplicateSelectionToPlayhead();
        await sleep(100);
        out.patternDuplicated = edState.notes.some(n => n.time === 31000 && n.lane === 0) &&
          edState.notes.some(n => n.time === 32000 && n.lane === 2);
        ed._test.mirrorSelection();
        await sleep(100);
        out.patternMirrored = edState.notes.some(n => n.time === 31000 && n.lane === 3);
        // Undo mirror, duplicate, then the timing point itself.
        edState.undo(); edState.undo();
        out.patternUndo = !edState.notes.some(n => n.time >= 31000);
        // Loop toggle over selection range.
        ed._test.setSelectionNotes(edState.notes.filter(n => n.time <= 2000));
        ed._test.toggleLoop();
        out.loopOn = ed._test.loop().enabled === true &&
          ed._test.loop().startMs === 1000;
        ed._test.toggleLoop();
        out.loopOff = ed._test.loop().enabled === false;
        out.shortcutsButton = !!document.querySelector('#ed-shortcuts');

        // --- v1.6.1 editor friction fixes ---
        // Scrub bar seeks across the whole song (120s map).
        const scrub = document.querySelector('#ed-scrub');
        scrub.value = '500';
        scrub.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(80);
        out.scrubSeek = Math.abs(ed._test.playheadMs() - 60000) < 1500;
        // Seek-to-time box: 0:34.3 -> 34300ms.
        document.querySelector('#ed-seek-time').value = '0:34.3';
        document.querySelector('#ed-seek-go').click();
        await sleep(80);
        out.seekTimeInput = Math.abs(ed._test.playheadMs() - 34300) < 100;
        // Zoom presets: 1 bar is more zoomed than 4 bars.
        ed._test.fitBars(4);
        const zoom4 = ed._test.zoom();
        ed._test.fitBars(1);
        out.zoomPresets = ed._test.zoom() > zoom4 * 2;
        // Sticky actions visible without scrolling the sidebar.
        out.stickyActions = !!document.querySelector('.editor-sticky-actions #ed-testplay') &&
          !!document.querySelector('.editor-sticky-actions #ed-save') &&
          !!document.querySelector('#ed-testplay-selection');
        // Flip half beat shifts the section grid by half a beat.
        // Playhead is in section 2 (150 BPM point at 30s): flip
        // shifts that section's anchor by half its beat (200ms).
        const flipIdx = ed._test.points().length - 1;
        const beforeFlip = ed._test.points()[flipIdx].timeMs;
        document.querySelector('#ed-flip-halfbeat').click();
        await sleep(80);
        out.flipHalfBeat = ed._test.points()[flipIdx].timeMs - beforeFlip ===
          Math.round(30000 / ed._test.points()[flipIdx].bpm);
        edState.undo();
        // Filename metadata: SPOTISAVER junk stripped.
        const meta = window.BF.fileImport.parseFileNameMeta('IVE_-_XOXZ__SPOTISAVER.mp3');
        out.filenameMeta = meta.artist === 'IVE' && meta.title === 'XOXZ';
        // Test play from playhead (34.3s): game starts there, notes
        // before are skipped, quit returns to the same editor spot.
        ed._test.setViewTime(34300);
        await ed._test.testPlayFrom(34300);
        await sleep(700);
        out.testPlayFromPlayhead = window.BF.game.isRunning() &&
          window.BF.game.startAtMs() === 34300 &&
          window.BF.game.positionMs() > 30000;
        window.BF.game.quit();
        await sleep(250);
        out.testPlayReturnsToSpot =
          document.querySelector('#screen-editor').classList.contains('active') &&
          Math.abs(ed._test.playheadMs() - 34300) < 100;
        // osu!-style volume: Alt+scroll = master, Alt+arrows pick +
        // adjust channel, overlay shows. Editor Alt+drag grid is a
        // drag, not a scroll, so no conflict.
        window.BF.state.settings.masterVolume = 0.5;
        window.BF.state.settings.sfxVolume = 0.5;
        window.dispatchEvent(new WheelEvent('wheel',
          { deltaY: -120, altKey: true, bubbles: true, cancelable: true }));
        await sleep(60);
        out.altScrollMaster = window.BF.state.settings.masterVolume === 0.55 &&
          !document.querySelector('#volume-overlay').hidden;
        window.dispatchEvent(new KeyboardEvent('keydown',
          { code: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }));
        window.dispatchEvent(new KeyboardEvent('keydown',
          { code: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
        await sleep(60);
        out.altArrowChannel = window.BF.volumeChannel() === 'sfx' &&
          window.BF.state.settings.sfxVolume === 0.55;
        // --- v1.7 Photocard Stage ---
        window.BF.state.settings = window.BF.logic.mergeSettings(null);
        window.BF.showScreen('stage'); window.BF.renderSongList();
        await sleep(250);
        out.photocardHero = !!document.querySelector('.photocard .detail-cover') &&
          document.querySelector('.now-eyebrow').textContent.includes('Now on stage') &&
          !!document.querySelector('#detail-favourite');
        out.binderIdentity = document.querySelector('#screen-stage h1').textContent.includes('Song select') &&
          !!document.querySelector('#daily-spotlight') &&
          document.querySelector('#daily-title').textContent.length > 0 &&
          !!document.querySelector('#nav-library') && !!document.querySelector('#profile-card');
        out.noBottomLightsOrTicker = !document.getElementById('lightstick-ocean') &&
          !document.querySelector('.fanchant-ticker');
        out.albumTint = getComputedStyle(document.documentElement)
          .getPropertyValue('--album').trim().length > 0;
        out.defaultSkinA2 = window.BF.state.settings.skin === 'photocard-binder' &&
          window.BF.state.settings.activeSkin.basePreset === 'photocard-binder' &&
          window.BF.state.settings.activeSkin.judgementLine.show === true &&
          window.BF.state.settings.hitsoundStyle === 'pop';
        document.querySelector('#nav-settings').click();
        document.querySelector('[data-tab="audio"]').click();
        await sleep(200);
        out.hitsoundPills = !!document.querySelector('#set-hitsound') &&
          document.querySelector('#set-hitsound').options.length === 2 &&
          !!document.querySelector('#btn-import-hitsound');
        // Admin test channel is ADMIN-BUILD ONLY. Smoke runs the
        // committed public config, so here: toggle + hint hidden,
        // persisted true ignored/reset (even with a beta version),
        // updater forced to the stable config, and main refuses
        // the IPC. Admin-simulated visibility is checked with the
        // Shorts gate below (renderer flag flip; main stays
        // public, so its IPC refusal above is the real behaviour).
        const adminRow = document.querySelector('#admin-channel-row');
        const adminHint = document.querySelector('#admin-channel-hint');
        out.adminChannelToggle = !!document.querySelector('#set-admin-channel') &&
          document.querySelector('#set-admin-channel').checked ===
            window.BF.state.settings.adminTestChannel &&
          window.BF.state.settings.adminTestChannel === false &&
          window.BF.logic.updateChannelConfig(true, '1.7.3', true).allowPrerelease === true &&
          window.BF.logic.updateChannelConfig(false, '1.7.4-beta.42', true).channel === 'latest';
        out.adminChannelHiddenPublic =
          window.BF.config.ADMIN_BUILD === false &&
          !!adminRow && adminRow.hidden &&
          getComputedStyle(adminRow).display === 'none' &&
          !!adminHint && adminHint.hidden &&
          getComputedStyle(adminHint).display === 'none';
        const persistedPublic = window.BF.logic.mergeSettings(
          { adminTestChannel: true, shortsMode: true },
          '1.7.4-beta.42', window.BF.config.ADMIN_BUILD);
        out.adminChannelPersistedIgnoredPublic =
          persistedPublic.adminTestChannel === false &&
          persistedPublic.shortsMode === false &&
          window.BF.logic.mergeSettings({ adminTestChannel: true },
            '1.7.3', false).adminTestChannel === false;
        const publicUpdater = window.BF.logic.updateChannelConfig(
          true, '1.7.4-beta.42', false);
        out.adminUpdaterStablePublic =
          publicUpdater.allowPrerelease === false &&
          publicUpdater.channel === 'latest' &&
          window.BF.logic.updateChannelConfig(true, '1.7.3')
            .allowPrerelease === false;
        out.adminChannelIpcRefusedPublic =
          await window.biasBeatAPI.setAdminTestChannel(true) === false &&
          (await window.biasBeatAPI.appInfo()).adminTestChannel === false;
        // Admin behaviour preserved (pure logic): beta defaults
        // on, explicit off returns to stable with downgrade.
        out.adminChannelAdminLogic =
          window.BF.logic.mergeSettings({}, '1.7.4-beta.42', true)
            .adminTestChannel === true &&
          window.BF.logic.mergeSettings({ adminTestChannel: false },
            '1.7.4-beta.42', true).adminTestChannel === false &&
          window.BF.logic.updateChannelConfig(false, '1.7.4-beta.42', true)
            .allowDowngrade === true;
        // --- favourites + bias pick ---
        window.BF.showScreen('stage'); window.BF.renderSongList();
        await sleep(200);
        const favCard = [...document.querySelectorAll('.song-card')]
          .find(c => c.textContent.includes('Smoke Paired Stage'));
        const favBtn = favCard && favCard.querySelector('.fav-btn');
        if (favBtn) favBtn.click();
        await sleep(120);
        out.favouriteToggle = window.BF.state.favourites.length === 1 &&
          favBtn.classList.contains('active') && favBtn.textContent === '♥' &&
          document.querySelector('#profile-sub').textContent.includes('1 fav');
        const srcSel = document.querySelector('#filter-source');
        srcSel.value = 'favourites';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(120);
        out.favouriteFilter = document.querySelectorAll('.song-card').length === 1 &&
          document.querySelector('.song-card').textContent.includes('Smoke Paired Stage');
        // F key unfavourites the selected set; filter empties.
        window.dispatchEvent(new KeyboardEvent('keydown',
          { code: 'KeyF', bubbles: true, cancelable: true }));
        await sleep(120);
        out.favouriteKeyToggle = window.BF.state.favourites.length === 0 &&
          document.querySelectorAll('.song-card').length === 0 &&
          document.querySelector('#song-empty').textContent.includes('No favourites');
        srcSel.value = 'all';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(120);
        // Daily Spotlight must NOT move when favouriting/setting
        // bias (beta.33 bug: favourites hijacked the pick).
        const dailyBefore = document.querySelector('#daily-title').textContent;
        // Re-favourite via detail button, then pick the bias from
        // the detail "set as my bias" button.
        const paired = window.BF.state.customMaps.find(m => m.title === 'Smoke Paired Stage');
        window.BF.state.selectedId = paired.id;
        window.BF.renderSongList();
        document.querySelector('#detail-favourite').click();
        await sleep(120);
        const setBiasBtn = document.querySelector('#detail-set-bias');
        if (setBiasBtn) setBiasBtn.click();
        await sleep(200);
        out.biasPick = window.BF.state.settings.biasArtist === 'Smoke Artist' &&
          window.BF.effectiveBias() === 'Smoke Artist' &&
          !!document.querySelector('.bias-pick-badge') &&
          document.querySelector('#profile-sub').textContent.includes('bias: Smoke Artist') &&
          document.querySelector('#daily-title').textContent === dailyBefore;
        srcSel.value = 'bias';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(120);
        out.biasFilter = document.querySelectorAll('.song-card').length >= 1 &&
          [...document.querySelectorAll('.song-card')]
            .every(c => c.textContent.includes('Smoke Artist'));
        srcSel.value = 'all';
        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
        // Picker lists binder artists; custom text sets a new bias.
        document.querySelector('#nav-settings').click();
        await sleep(200);
        const biasSel = document.querySelector('#bias-artist-select');
        out.biasPicker = !!biasSel &&
          [...biasSel.options].some(o => o.value === 'Smoke Artist') &&
          biasSel.value === 'Smoke Artist';
        document.querySelector('#bias-artist-custom').value = 'tripleS';
        document.querySelector('#bias-artist-apply').click();
        await sleep(200);
        out.biasCustom = window.BF.state.settings.biasArtist === 'tripleS' &&
          document.querySelector('#bias-pick-title').textContent.includes('tripleS');
        // Persistence: favourites + bias land in saved data.
        await window.BF.flushSave();
        const savedData = await window.BF.storage.loadData();
        out.favBiasPersisted = Array.isArray(savedData.favourites) &&
          savedData.favourites.length === 1 &&
          savedData.settings.biasArtist === 'tripleS';
        window.BF.showScreen('stage'); window.BF.renderSongList();
        await sleep(150);
        window.BF.showResults({ mapId: 'tutorial-1', title: 'Tutorial 1', artist: 'Bias Beat',
          difficultyName: 'Tutorial', keys: 4, rate: 1, grade: 'S', score: 999999,
          accuracy: 98.42, maxCombo: 1058,
          counts: { Marvelous: 742, Perfect: 18, Great: 2, Good: 0, Bad: 0, Miss: 0 },
          errors: [0, 8, -11], isPersonalBest: true }, false);
        await sleep(200);
        out.encoreResults = document.querySelector('#res-eyebrow').textContent.includes('Encore') &&
          !document.querySelector('#res-pb').hidden &&
          document.querySelectorAll('#res-judgements .res-judge-row').length === 6 &&
          !!document.querySelector('#res-best-card .res-best-cover');
        // --- Leaderboards: mock library, never the real network ---
        const lbEntries = [
          { rank: 1, username: 'RivalOne', score: 990000, accuracy: 98.1, max_combo: 760, grade: 'S' },
          { rank: 2, username: 'SmokeUser', score: 900000, accuracy: 96.5, max_combo: 700, grade: 'S' },
          { rank: 3, username: 'RivalTwo', score: 850000, accuracy: 94.2, max_combo: 650, grade: 'A' }];
        const lbCalls = [];
        let lbMode = 'ok';
        window.BF.leaderboardClient._test.setFetch(async (url, init) => {
          const path = String(url).replace(window.BF.config.LIBRARY_URL, '');
          lbCalls.push({ path, method: (init && init.method) || 'GET',
            auth: init && init.headers && init.headers.Authorization,
            body: init && init.body ? JSON.parse(init.body) : null });
          const json = (status, obj) => ({ ok: status >= 200 && status < 300,
            status, json: async () => obj });
          if (path.startsWith('/api/auth/login')) {
            return json(200, { token: 'smoke-token-secret',
              username: 'SmokeUser', is_admin: false });
          }
          if (path.startsWith('/api/me')) return json(200, { username: 'SmokeUser', is_admin: false });
          if (path.startsWith('/api/auth/logout')) return json(200, { ok: true });
          if (path.startsWith('/api/scores')) {
            if (lbMode === 'offline') throw new Error('network down');
            if (lbMode === 'unmatched') return json(404, { error: 'unmatched map' });
            return json(200, { matched: true, accepted: true, improved: true,
              rank: 2, total: 3, entries: lbEntries });
          }
          if (path.startsWith('/api/leaderboard')) {
            if (lbMode === 'unmatched') {
              return json(200, { matched: false, entries: [], total: 0, me: null });
            }
            return json(200, { matched: true, total: 3,
              me: lbEntries[1], entries: lbEntries });
          }
          return json(404, { error: 'unknown path' });
        });
        out.lbAccountUi = !!document.querySelector(
            '[data-panel="general"] #account-card') &&
          !!document.querySelector('#btn-account-signin') &&
          !!document.querySelector('#btn-account-register') &&
          /Not signed in/.test(document.querySelector('#account-status').textContent);
        const lbMap = window.BF.state.maps.find(m => m.source === 'custom');
        document.querySelector('#search').value = '';
        document.querySelector('#filter-source').value = 'all';
        document.querySelector('#filter-keys').value = 'all';
        window.BF.state.selectedId = lbMap.id;
        window.BF.showScreen('stage'); window.BF.renderSongList();
        await sleep(800); // detail debounce + mock fetch
        const detailLb = document.querySelector('#detail-leaderboard');
        out.lbGuestDetail = !detailLb.hidden &&
          detailLb.querySelectorAll('.lb-row').length === 3 &&
          /Viewing as guest/.test(detailLb.textContent) &&
          lbCalls.some(c => c.path.startsWith('/api/leaderboard') && !c.auth);
        // Sign in through the Settings > General account card.
        window.BF.ensureSettingsInit();
        window.BF.showScreen('settings');
        document.querySelector('[data-tab="general"]').click();
        document.querySelector('#account-username').value = 'SmokeUser';
        document.querySelector('#account-password').value = 'smoke-password';
        document.querySelector('#btn-account-signin').click();
        await sleep(500);
        out.lbSignIn = window.BF.state.account &&
          window.BF.state.account.username === 'SmokeUser' &&
          !document.querySelector('#account-signed-in').hidden &&
          document.querySelector('#account-password').value === '' &&
          document.querySelector('#profile-name').textContent === 'SmokeUser' &&
          lbCalls.some(c => c.path === '/api/auth/login' &&
            c.body.username === 'SmokeUser');
        await window.BF.flushSave();
        await sleep(600); // let any in-flight debounced write land
        const lbSaved = await window.BF.storage.loadData();
        out.lbTokenNotInData = !JSON.stringify(lbSaved).includes('smoke-token-secret') &&
          lbSaved.account && lbSaved.account.username === 'SmokeUser' &&
          Array.isArray(lbSaved.scoreQueue);
        // safeStorage IPC roundtrip (or graceful unavailable).
        const authStoreRes = await window.biasBeatAPI.authStore('smoke-ipc-token');
        if (authStoreRes && authStoreRes.ok) {
          const loaded = await window.biasBeatAPI.authLoad();
          await window.biasBeatAPI.authClear();
          const cleared = await window.biasBeatAPI.authLoad();
          await window.biasBeatAPI.authStore('smoke-token-secret');
          out.lbAuthIpc = loaded === 'smoke-ipc-token' && cleared === null;
        } else {
          out.lbAuthIpc = !!(authStoreRes && authStoreRes.reason === 'unavailable');
        }
        window.BF.showScreen('stage'); window.BF.renderSongList();
        await sleep(800);
        out.lbDetailMe = !!detailLb.querySelector('.lb-row.lb-me') &&
          /#2 of 3/.test(detailLb.textContent);
        const lbResult = (score, extra) => Object.assign({
          mapId: lbMap.id, title: lbMap.title, artist: lbMap.artist,
          creator: lbMap.creator, difficultyName: lbMap.difficultyName,
          keys: lbMap.keys, noteCount: lbMap.notes.length, rate: 1,
          mods: { mirror: false, random: false, noFail: false },
          grade: 'S', score, accuracy: 96.5, maxCombo: 700,
          counts: { Marvelous: 700, Perfect: 90, Great: 20, Good: 2, Bad: 0, Miss: 0 },
          errors: [0, 5], isPersonalBest: false }, extra || {});
        window.BF.showResults(lbResult(900000), false);
        await sleep(600);
        const resLb = document.querySelector('#res-leaderboard');
        const scoreCall = lbCalls.find(c => c.path === '/api/scores');
        out.lbResultsSubmit = !resLb.hidden &&
          resLb.querySelectorAll('.lb-row').length === 3 &&
          !!resLb.querySelector('.lb-row.lb-me') &&
          /#2 of 3/.test(resLb.textContent) &&
          /Score submitted/.test(resLb.textContent) &&
          window.BF.leaderboardClient._test.state().queueLength === 0 &&
          !!scoreCall && scoreCall.auth === 'Bearer smoke-token-secret' &&
          scoreCall.body.mapper === lbMap.creator &&
          scoreCall.body.note_count === lbMap.notes.length &&
          scoreCall.body.max_combo === 700;
        // Offline: score queues persistently, then flushes on retry.
        lbMode = 'offline';
        window.BF.showResults(lbResult(950000), false);
        await sleep(600);
        await window.BF.flushSave();
        await sleep(600);
        const lbQueued = await window.BF.storage.loadData();
        out.lbQueueOffline = lbQueued.scoreQueue.length === 1 &&
          lbQueued.scoreQueue[0].payload.score === 950000 &&
          lbQueued.scoreQueue[0].username === 'SmokeUser' &&
          /queued/.test(resLb.textContent);
        lbMode = 'ok';
        await window.BF.leaderboardClient.flushQueue({ force: true });
        out.lbQueueFlush =
          window.BF.leaderboardClient._test.state().queueLength === 0;
        // Unmatched map: 404 drops the queue entry, panel explains.
        lbMode = 'unmatched';
        window.BF.showResults(lbResult(800000, { title: 'No Such Song XYZ' }), false);
        await sleep(600);
        out.lbUnmatched = /Not in the library yet/.test(resLb.textContent) &&
          window.BF.leaderboardClient._test.state().queueLength === 0;
        lbMode = 'ok';
        // Rate plays never submit.
        const scoreCallsBefore = lbCalls.filter(c => c.path === '/api/scores').length;
        window.BF.showResults(lbResult(999999, { rate: 1.1 }), false);
        await sleep(600);
        out.lbIneligible = /1\.00x only/.test(resLb.textContent) &&
          lbCalls.filter(c => c.path === '/api/scores').length === scoreCallsBefore;
        // Sign out through the account card.
        window.BF.showScreen('settings');
        document.querySelector('[data-tab="general"]').click();
        document.querySelector('#btn-account-signout').click();
        await sleep(500);
        out.lbSignOut = window.BF.state.account === null &&
          !document.querySelector('#account-signed-out').hidden &&
          lbCalls.some(c => c.path === '/api/auth/logout');
        window.BF.leaderboardClient._test.setFetch(null);
        window.BF.showScreen('stage'); window.BF.renderSongList();
        await sleep(150);
        // --- 2.0 public build: redesign default, SV/swing public,
        // Shorts + admin channel still admin-only ---
        window.BF.applySettingsGlobal();
        out.redesignPublicDefault = window.BF.config.ADMIN_BUILD === false &&
          document.body.classList.contains('admin-redesign') &&
          window.BF.adminRedesign() === true &&
          window.BF.state.settings.skin === 'photocard-binder' &&
          !document.querySelector('#row-binder-dark').hidden &&
          !document.querySelector('#row-binder-note-shape').hidden;
        out.svSwingPublic = !!(window.BF.editor && window.BF.editor._test) &&
          window.BF.editor._test.adminEditorFeatures() === true;
        // --- Shorts admin-only gate: public build hides it ---
        out.shortsHiddenPublic = window.BF.config.ADMIN_BUILD === false &&
          document.querySelector('#nav-shorts').hidden &&
          document.querySelector('#shorts-card').hidden &&
          !window.BF.shortsAllowed();
        await window.BF.setShortsMode(true, null);
        out.shortsBlockedPublic = window.BF.state.settings.shortsMode === false &&
          !document.body.classList.contains('shorts-mode');
        // Simulate admin build + channel on (stamp flips the flag
        // in CI; smoke runs the committed public config).
        window.BF.config.ADMIN_BUILD = true;
        window.BF.state.settings.adminTestChannel = true;
        window.BF.applySettingsGlobal();
        // --- Shorts / portrait mode + touch lanes (admin) ---
        out.shortsToggle = !!document.querySelector('#set-shorts') &&
          !document.querySelector('#nav-shorts').hidden &&
          !document.querySelector('#shorts-card').hidden &&
          !!document.querySelector('#btn-shorts-1080');
        // Simulated admin build: channel toggle + hint appear,
        // checked, and the setting survives applySettingsGlobal.
        out.adminChannelShownAdminSim =
          !document.querySelector('#admin-channel-row').hidden &&
          !document.querySelector('#admin-channel-hint').hidden &&
          document.querySelector('#set-admin-channel').checked === true &&
          window.BF.state.settings.adminTestChannel === true &&
          window.BF.shortsAllowed();
        await window.BF.setShortsMode(true, null);
        await sleep(150);
        out.shortsLayout = document.body.classList.contains('shorts-mode') &&
          document.body.classList.contains('portrait-layout') &&
          document.querySelector('#nav-shorts').getAttribute('aria-pressed') === 'true' &&
          window.BF.state.settings.shortsMode === true;
        // Portrait settings: no tab/card/control may overflow its
        // box horizontally (bias dropdown/input clipped, 2026-12-29).
        document.querySelector('#nav-settings').click();
        await sleep(200);
        out.portraitSettingsNoOverflow = (() => {
          const bad = [];
          for (const tab of document.querySelectorAll('.settings-tab')) {
            tab.click();
            const els = document.querySelectorAll(
              '#screen-settings .settings-rail, #screen-settings .bias-pick-card,' +
              '#bias-artist-select, #bias-artist-custom,' +
              '#screen-settings .settings-panel.active,' +
              '#screen-settings .settings-panel.active label.row,' +
              '#screen-settings .settings-panel.active .btn-row');
            for (const el of els) {
              if (el.scrollWidth > el.clientWidth + 1) {
                bad.push(tab.dataset.tab + ':' + (el.id || el.className) +
                  ' ' + el.scrollWidth + '>' + el.clientWidth);
              }
            }
          }
          if (bad.length) console.warn('settings overflow', bad.join(', '));
          return bad.length === 0;
        })();
        // Portrait scroll: binder/settings/editor/results must
        // actually move (wheel/touch/drag all ride on this).
        out.portraitScroll = (() => {
          const targets = [['stage', '#song-list'],
            ['settings', '#screen-settings'], ['editor', '#screen-editor'],
            ['results', '#screen-results']];
          const results = {};
          for (const [screen, sel] of targets) {
            window.BF.showScreen(screen);
            const el = document.querySelector(sel);
            const spacer = document.createElement('div');
            // The portrait shelf is a horizontal row of toploaders;
            // settings/editor/results still scroll vertically.
            const horizontal = screen === 'stage' &&
              document.body.classList.contains('admin-redesign');
            spacer.style.cssText = horizontal
              ? 'width:2400px;flex:none' : 'height:2400px;flex:none';
            el.appendChild(spacer);
            el.scrollTop = 0; el.scrollLeft = 0;
            if (horizontal) el.scrollLeft = 320; else el.scrollTop = 320;
            const cs = getComputedStyle(el);
            results[screen] = horizontal
              ? el.scrollLeft > 200 && cs.overflowX === 'auto' &&
                cs.touchAction === 'pan-x'
              : el.scrollTop > 200 &&
                cs.overflowY === 'auto' && cs.touchAction === 'pan-y';
            results[screen + 'Debug'] = [el.scrollTop, el.scrollHeight,
              el.clientHeight, cs.overflowY, cs.touchAction].join('/');
            el.scrollTop = 0; el.scrollLeft = 0;
            spacer.remove();
          }
          window.BF.showScreen('stage');
          out.portraitScrollDebug = results;
          const pass = targets.every(([screen]) => results[screen]);
          if (!pass) console.warn('portrait scroll', JSON.stringify(results));
          return pass;
        })();
        const t1b = window.BF.state.maps.find(m => m.id === 'tutorial-1');
        await window.BF.startGame(t1b, {});
        await sleep(600);
        const gameCv = document.querySelector('#game-canvas');
        const rect = gameCv.getBoundingClientRect();
        const layout = window.BF.game.layout();
        const laneX = rect.left + layout.fieldX + layout.laneW * 1.5;
        gameCv.dispatchEvent(new PointerEvent('pointerdown',
          { pointerId: 77, pointerType: 'touch', clientX: laneX,
            clientY: rect.top + layout.receptorY, bubbles: true, cancelable: true }));
        await sleep(80);
        out.touchLaneDown = window.BF.game.keysDown().includes(1);
        gameCv.dispatchEvent(new PointerEvent('pointerup',
          { pointerId: 77, pointerType: 'touch', clientX: laneX,
            clientY: rect.top + layout.receptorY, bubbles: true, cancelable: true }));
        await sleep(80);
        out.touchLaneUp = !window.BF.game.keysDown().includes(1);
        // Portrait gameplay centring (2026-12-29): lane centre is
        // the 1080x1920 frame centre, field balanced in clear zone.
        const pl1080 = window.BF.logic.portraitLayout(1080, 1920, 4, 1.3);
        out.shortsGameplayCentered =
          Math.abs(pl1080.centerX - 540) < 0.01 &&
          pl1080.fieldX >= pl1080.safe.left &&
          pl1080.fieldX + pl1080.fieldW <= 1080 - pl1080.safe.rightRail + 1 &&
          pl1080.fieldTop >= pl1080.safe.top &&
          pl1080.fieldBottom <= 1920 - pl1080.safe.bottom &&
          Math.abs(pl1080.centerY -
            (pl1080.safe.top + 1920 - pl1080.safe.bottom) / 2) < 40;
        window.BF.game.quit();
        await window.BF.flushSave();
        const savedShorts = await window.BF.storage.loadData();
        out.shortsPersisted = savedShorts.settings.shortsMode === true;
        await window.BF.setShortsMode(false, null);
        await sleep(100);
        out.shortsExit = !document.body.classList.contains('shorts-mode') &&
          window.BF.state.settings.shortsMode === false;
        window.BF.showScreen('stage'); window.BF.renderSongList();
        return out;
      })()`);
      console.log('SMOKE CHECKS ' + JSON.stringify(checks));
      const pngPath = process.env.BIASBEAT_SMOKE_PNG;
      if (pngPath) {
        // v1.7 visual captures: seed a mockup-like binder (titles/
        // artists + gradient photocards only — no song audio or
        // photos), then shoot select/settings/results/editor/
        // gameplay at 1600x1000 into the target directory.
        const shotDir = path.dirname(pngPath);
        fs.mkdirSync(shotDir, { recursive: true });
        /* BIASBEAT_SMOKE_SHORTS=1: same captures at native
         * 1080x1920 content size with Shorts mode on. */
        const shortsShots = !!process.env.BIASBEAT_SMOKE_SHORTS;
        // Optional WxH override (narrow-portrait captures, dev only).
        const sizeOverride = /^(\d+)x(\d+)$/.exec(
          process.env.BIASBEAT_SMOKE_SIZE || '');
        if (sizeOverride) {
          window.setMinimumSize(320, 480);
          window.setContentSize(Number(sizeOverride[1]), Number(sizeOverride[2]));
        } else if (shortsShots) window.setContentSize(1080, 1920);
        else window.setSize(1600, 1000);
        const shot = async name => {
          // Software rendering can starve the screen-in animation;
          // wait long enough that captures are never mid-fade.
          await wait(1500);
          const img = await window.webContents.capturePage();
          const file = (shortsShots ? 'shorts-' : '') + name;
          fs.writeFileSync(path.join(shotDir, file), img.toPNG());
          console.log('SMOKE SCREENSHOT ' + path.join(shotDir, file) +
            ' ' + img.getSize().width + 'x' + img.getSize().height);
        };
        await window.webContents.executeJavaScript(`(async () => {
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const S = window.BF.state;
          S.settings = window.BF.logic.mergeSettings(null);
          window.BF.config.ADMIN_BUILD = ${shortsShots ? 'true' : 'false'};
          S.settings.adminTestChannel = ${shortsShots ? 'true' : 'false'};
          S.settings.shortsMode = ${shortsShots ? 'true' : 'false'};
          const mk = (id, title, artist, diff, bpm, hue, n, dur, grade, acc) => {
            const m = window.BF.newCustomMap({ type: 'builtin', trackId: 'tutorial-1' });
            Object.assign(m, { id, title, artist, creator: 'Cliftan', difficultyName: diff,
              genre: 'K-Pop', bpm, hue, durationMs: dur, keys: 4, offsetMs: 20,
              timingPoints: [{ timeMs: 20, bpm }],
              sections: [{ time: 0, label: 'Intro' }, { time: 12000, label: 'Verse' },
                { time: 34000, label: 'Chorus' }, { time: 70000, label: 'Verse' },
                { time: 98000, label: 'Chorus' }],
              lyrics: [{ time: 34000, text: artist + '! ' + title + '!' }],
              notes: Array.from({ length: n }, (_, i) => {
                const note = { time: 800 + i * Math.floor((dur - 4000) / n), lane: [0,1,2,3,1,2,0,3][i % 8] };
                if (i % 17 === 8) note.endTime = note.time + 700;
                return note;
              }) });
            // Synthetic cover art (gradient, no photos) so lobby
            // screenshots prove covers render, incl. after play.
            const cv = document.createElement('canvas'); cv.width = 640; cv.height = 360;
            const cx = cv.getContext('2d');
            const gr = cx.createLinearGradient(0, 0, 640, 360);
            gr.addColorStop(0, 'hsl(' + hue + ',85%,55%)');
            gr.addColorStop(1, 'hsl(' + ((hue + 60) % 360) + ',85%,40%)');
            cx.fillStyle = gr; cx.fillRect(0, 0, 640, 360);
            cx.fillStyle = 'rgba(255,255,255,.85)';
            cx.font = '900 120px sans-serif'; cx.fillText(title.charAt(0), 40, 180);
            m.background = { dataUrl: cv.toDataURL('image/png') };
            S.customMaps.push(m);
            if (grade) S.scores[id] = { mapId: id, title, artist, difficultyName: diff,
              keys: 4, rate: 1, grade, score: 900000 + n * 100, accuracy: acc, maxCombo: n };
            return m;
          };
          S.customMaps = []; S.scores = {};
          document.querySelector('#volume-overlay').hidden = true;
          document.querySelector('#toast').hidden = true;
          mk('shot-antifragile', 'ANTIFRAGILE', 'LE SSERAFIM', 'Comeback', 130, 24, 640, 164000, 'B', 91.2);
          mk('shot-bp-debut', 'Bloody Paradise', 'ENHYPEN', 'Debut', 130, 344, 380, 131000, 'S', 98.42);
          mk('shot-bp-spot', 'Bloody Paradise', 'ENHYPEN', 'Spotlight', 130, 344, 560, 131000, 'A', 96.10);
          mk('shot-bp-come', 'Bloody Paradise', 'ENHYPEN', 'Comeback', 130, 344, 760, 131000, 'A', 94.87);
          mk('shot-magnetic', 'Magnetic', 'ILLIT', 'Comeback', 124, 262, 700, 160000, 'A', 95.4);
          mk('shot-litpop', 'Lit Pop', 'tripleS', 'Comeback', 128, 292, 720, 150000, 'S', 97.8);
          mk('shot-xoxz', 'XOXZ', 'IVE', 'Comeback', 98, 212, 617, 151000, null, 0);
          mk('shot-voices', 'Voices', 'Stray Kids', 'Comeback', 132, 168, 700, 170000, 'A', 95.9);
          S.selectedId = 'shot-bp-come';
          S.settings.biasArtist = 'ENHYPEN';
          S.favourites = ['bloody paradise|enhypen|cliftan|tutorial-1',
            'lit pop|triples|cliftan|tutorial-1'];
          window.BF.applySettingsGlobal();
          window.BF.showScreen('stage');
          window.BF.renderSongList();
          const list = document.querySelector('#song-list');
          list.style.scrollBehavior = 'auto'; list.scrollTop = 0;
          await sleep(300);
          document.querySelector('#toast').hidden = true;
        })()`);
        await shot('select.png');
        await window.webContents.executeJavaScript(
          "document.querySelector('#nav-settings').click(); document.querySelector('[data-tab=audio]').click();");
        await shot('settings.png');
        await window.webContents.executeJavaScript(
          "document.querySelector('#screen-settings').scrollTop = 900;");
        await shot('settings-scrolled.png');
        await window.webContents.executeJavaScript(
          "document.querySelector('#screen-settings').scrollTop = 0;");
        await window.webContents.executeJavaScript(`window.BF.showResults({
          mapId: 'shot-bp-come', title: 'Bloody Paradise', artist: 'ENHYPEN',
          difficultyName: 'Comeback', keys: 4, rate: 1, grade: 'S', score: 1248530,
          accuracy: 98.42, maxCombo: 1058,
          counts: { Marvelous: 742, Perfect: 18, Great: 2, Good: 0, Bad: 0, Miss: 0 },
          errors: Array.from({ length: 120 }, (_, i) => Math.round(Math.sin(i) * 28)),
          isPersonalBest: true }, false);`);
        await shot('results.png');
        await window.webContents.executeJavaScript(`(async () => {
          const m = JSON.parse(JSON.stringify(
            window.BF.state.customMaps.find(x => x.id === 'shot-xoxz')));
          m.audio = { type: 'file', fileName: 'IVE - XOXZ.mp3' };
          await window.BF.editor.open(m);
          window.BF.editor._test.fitBars(2);
          window.BF.editor._test.seek(34300);
          document.querySelector('#toast').hidden = true;
          window.BF.editor._test.setSelectionNotes(
            window.BF.editor._test.state().notes.filter(n => n.time >= 30000 && n.time <= 38000));
        })()`);
        await shot('editor.png');
        await window.webContents.executeJavaScript(`(async () => {
          const m = window.BF.state.customMaps.find(x => x.id === 'shot-bp-come');
          window.BF.state.settings.countdownMs = 0;
          window.BF.state.settings.countInBeats = 0;
          window.BF.state.settings.noFail = true;
          await window.BF.startGame(m, {});
        })()`);
        await wait(1600);
        await shot('gameplay.png');
        await window.webContents.executeJavaScript('window.BF.game.quit();');
        await shot('lobby-after-play.png');
      }
      // Maps folder on disk: data.json holds no customMaps, maps/
      // holds one readable .biasbeat file per custom map.
      try {
        const onDisk = JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
        checks.dataJsonHasNoMaps = !('customMaps' in onDisk);
        checks.mapFilesOnDisk = fs.readdirSync(mapsDir())
          .filter(n => n.endsWith('.biasbeat')).length >= 3;
      } catch (e) {
        checks.dataJsonHasNoMaps = false;
        checks.mapFilesOnDisk = false;
      }
      const ok = checks.songCards === 3 && checks.builtinCount === 0 && checks.tutorialCount === 3 &&
        checks.tutorialsFirst && checks.firstLaunchPromptShown && checks.tutorialBadge &&
        checks.tutorialPlayable && checks.tutorialPaused && checks.tutorialCompletionPersisted &&
        checks.nextTutorialOffered && checks.nextTutorialStarts && checks.tutorialCheckmark &&
        checks.tutorialRemixIsCopy && checks.tutorialDefaultRemains && checks.gameScreenActive && checks.gameRunning &&
        checks.paused && checks.editorActive && errors.length === 0 &&
        checks.corruptRejected && checks.unsupportedRejected && checks.pairImported &&
        checks.pairAudioAttached && checks.pairSelected && checks.legacyImported &&
        checks.audioOnlyEditor && checks.audioOnlyTitle === 'Solo Song' &&
        checks.lonePromptShown && checks.loneImported && checks.packageImported &&
        checks.dropOverlayShown && checks.dropOverlayHidden &&
        checks.settingsActive && checks.settingsTabs === 6 && checks.settingsPreview &&
        checks.libraryButton && checks.calibrationButton && checks.noNavFullscreen &&
        checks.settingsFullscreenToggle &&
        checks.settingsPanels === 'gameplay,graphics,skin,audio,controls,general' &&
        checks.settingsApplied && checks.settingsPersisted &&
        checks.setGrouped && checks.difficultyRows === 2 && checks.detailPanel &&
        checks.previewHighlight && checks.previewUi && checks.difficultyNav &&
        checks.setNav && checks.previewColdDecode && checks.previewNeighborPreload &&
        checks.previewCacheHit && checks.previewRevisitNoDecode &&
        checks.previewRapidNavNoDecode && checks.leadInCoversFirstNote && checks.volumeHotkeys &&
        checks.pauseSlidersShown && checks.pauseSlidersPersist &&
        checks.skinPanelActive && checks.skinPresetButtons === 1 &&
        checks.skinLaneColorInputs === 4 && checks.skinEdited && checks.skin7kPickers &&
        checks.skinImageImported && checks.skinSaved && checks.skinPersisted &&
        checks.skinReset && checks.skinExportImport && checks.countInSchedule &&
        checks.countInScheduled && checks.countInGameplaySkin &&
        checks.countInRestartReplays && checks.countInOff &&
        checks.fpsCapUi && checks.fpsCapRestartPrompt && checks.fpsCapPromptClears &&
        checks.bgLoadedA && checks.noStaleBackground && checks.bgLoadedB &&
        checks.previewClipCacheSmall && checks.previewHoverPreload &&
        checks.lobbyCoversLoad && checks.coverThumbsCached &&
        checks.albumOpenPlays && checks.albumOpenFrames && checks.albumCoverArt &&
        checks.lobbyCoversAfterPlay &&
        checks.hitsoundDefault && checks.builtinHitsoundDecoded &&
        checks.hitsoundVoicesFire && checks.holdTickSilent &&
        checks.hitsoundTestButton &&
        checks.customHitsoundDecoded && checks.customHitsoundCleared &&
        checks.redesignPublicDefault && checks.svSwingPublic &&
        checks.shortsHiddenPublic && checks.shortsBlockedPublic &&
        checks.shortsToggle && checks.shortsLayout &&
        checks.portraitSettingsNoOverflow && checks.portraitScroll &&
        checks.touchLaneDown &&
        checks.touchLaneUp && checks.shortsGameplayCentered &&
        checks.shortsPersisted && checks.shortsExit &&
        checks.timingPointAdded && checks.timingSnapShifts &&
        checks.patternDuplicated && checks.patternMirrored && checks.patternUndo &&
        checks.loopOn && checks.loopOff && checks.shortcutsButton &&
        checks.scrubSeek && checks.seekTimeInput && checks.zoomPresets &&
        checks.stickyActions && checks.flipHalfBeat && checks.filenameMeta &&
        checks.testPlayFromPlayhead && checks.testPlayReturnsToSpot &&
        checks.altScrollMaster && checks.altArrowChannel &&
        checks.photocardHero && checks.binderIdentity && checks.noBottomLightsOrTicker &&
        checks.albumTint && checks.defaultSkinA2 && checks.hitsoundPills &&
        checks.adminChannelToggle && checks.adminChannelHiddenPublic &&
        checks.adminChannelPersistedIgnoredPublic &&
        checks.adminUpdaterStablePublic &&
        checks.adminChannelIpcRefusedPublic &&
        checks.adminChannelAdminLogic &&
        checks.adminChannelShownAdminSim &&
        checks.favouriteToggle && checks.favouriteFilter && checks.favouriteKeyToggle &&
        checks.biasPick && checks.biasFilter && checks.biasPicker && checks.biasCustom &&
        checks.favBiasPersisted &&
        checks.encoreResults &&
        checks.lbAccountUi && checks.lbGuestDetail && checks.lbSignIn &&
        checks.lbTokenNotInData && checks.lbAuthIpc && checks.lbDetailMe &&
        checks.lbResultsSubmit && checks.lbQueueOffline &&
        checks.lbQueueFlush && checks.lbUnmatched && checks.lbIneligible &&
        checks.lbSignOut &&
        checks.mapsFolderButtons && checks.mapsRescanMatches &&
        checks.mapsRescanUnchangedCached &&
        checks.mapsRescanNoChange && checks.dataJsonHasNoMaps &&
        checks.mapFilesOnDisk;
      console.log('SMOKE ' + (ok ? 'PASS' : 'FAIL') + ' consoleErrors=' + JSON.stringify(errors));
      app.exit(ok ? 0 : 1);
    } catch (err) {
      console.error('SMOKE FAIL ' + (err && err.stack || err) + ' consoleErrors=' + JSON.stringify(errors));
      app.exit(1);
    }
  });
}

/* ---------- IPC: data, files, window ---------- */
/* Load: data.json (settings/scores/favourites) + maps folder scan.
 * Legacy data.json customMaps are migrated into maps/ once, with a
 * timestamped backup of the pre-migration data.json; only after
 * every file is written is customMaps stripped from data.json, so
 * a failed/interrupted migration retries next launch instead of
 * losing maps. Corrupt map files are skipped and reported to the
 * renderer via mapFileErrors (never persisted). */
ipcMain.handle('data:load', async () => {
  const data = await getDataStore().load();
  const legacy = data && Array.isArray(data.customMaps) ? data.customMaps : [];
  try {
    let result;
    if (legacy.length) {
      const backup = dataFile() + '.pre-maps-folder-' +
        new Date().toISOString().replace(/[:.]/g, '-');
      try { await fs.promises.copyFile(dataFile(), backup); }
      catch { /* data.json may not exist if load came from .bak */ }
      result = await getMapFileStore().migrate(legacy);
      const stripped = Object.assign({}, data);
      delete stripped.customMaps;
      await getDataStore().save(stripped);
    } else {
      result = await getMapFileStore().scan();
    }
    const out = Object.assign({}, data || {});
    out.customMaps = result.maps;
    out.mapFileErrors = result.errors;
    return out;
  } catch (e) {
    // Folder unavailable (permissions etc.): fall back to whatever
    // data.json held so the game still opens with its maps.
    const out = Object.assign({}, data || {});
    out.customMaps = legacy;
    out.mapFileErrors = [{ fileName: 'maps', message: e.message }];
    return out;
  }
});
ipcMain.handle('data:save', async (_e, data) => {
  if (data && data.settings) writeFpsCapSidecar(String(data.settings.fpsCap));
  // Defense in depth: an auth token must never persist in data.json
  // (it belongs in the safeStorage file below), even if a renderer
  // bug ever put one in the payload.
  if (data && typeof data === 'object') {
    delete data.token; delete data.authToken;
    if (data.account && typeof data.account === 'object') {
      delete data.account.token; delete data.account.authToken;
    }
  }
  // Maps go to the maps folder (create/edit/import write a file,
  // in-game delete removes it); data.json never stores them again.
  const payload = Object.assign({}, data);
  const maps = Array.isArray(payload.customMaps) ? payload.customMaps : null;
  const changed = Array.isArray(payload.customMapsChanged)
    ? payload.customMapsChanged : null;
  const deleted = Array.isArray(payload.customMapsDeleted)
    ? payload.customMapsDeleted : null;
  delete payload.customMaps;
  delete payload.customMapsChanged;
  delete payload.customMapsDeleted;
  delete payload.mapFileErrors;
  try {
    // Settings/score-only saves carry no maps: skip the folder
    // entirely. Map edits arrive incrementally (changed/deleted);
    // a full customMaps array is the legacy/first-save path.
    if (maps) await getMapFileStore().sync(maps);
    else if (changed || deleted) {
      await getMapFileStore().applyChanges(changed || [], deleted || []);
    }
  } catch (e) {
    // A maps-folder failure (disk full, permissions) must not also
    // lose settings/scores: persist data.json, then surface the
    // error so the renderer marks the save dirty and retries.
    await getDataStore().save(payload);
    throw e;
  }
  return getDataStore().save(payload);
});
/* Rescan the maps folder (Explorer deletes/adds/edits) and open it. */
ipcMain.handle('maps:rescan', async (_e, force) => {
  const result = await getMapFileStore().scan();
  // Unchanged folder (the common window-focus path): don't IPC
  // 145 maps to the renderer just to compare them.
  if (result.unchanged && !force) {
    return { unchanged: true, errors: result.errors, dir: mapsDir() };
  }
  return { maps: result.maps, errors: result.errors,
    unchanged: !!result.unchanged, dir: mapsDir() };
});
ipcMain.handle('maps:open-folder', async () => {
  await fs.promises.mkdir(mapsDir(), { recursive: true });
  const err = await shell.openPath(mapsDir());
  return err || true;
});
/* Library auth token, encrypted with Electron safeStorage (DPAPI on
 * Windows, Keychain on macOS, libsecret/kwallet on Linux) into a
 * dedicated userData file. If OS encryption is unavailable we refuse
 * to persist rather than write a plaintext token; the renderer then
 * keeps the session in memory only. */
function authTokenFile() { return path.join(dataDir(), 'auth-token.bin'); }
ipcMain.handle('auth:store', async (_e, token) => {
  const value = String(token || '');
  if (!value || value.length > 4096) return { ok: false, reason: 'invalid' };
  if (!safeStorage.isEncryptionAvailable()) {
    return { ok: false, reason: 'unavailable' };
  }
  await fs.promises.mkdir(dataDir(), { recursive: true });
  const tmp = authTokenFile() + '.tmp-' + process.pid;
  await fs.promises.writeFile(tmp, safeStorage.encryptString(value),
    { mode: 0o600 });
  await fs.promises.rename(tmp, authTokenFile());
  return { ok: true, encrypted: true };
});
ipcMain.handle('auth:load', async () => {
  try {
    const buf = await fs.promises.readFile(authTokenFile());
    if (!safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(buf) || null;
  } catch {
    return null; // missing or undecryptable: treated as signed out
  }
});
ipcMain.handle('auth:clear', async () => {
  try { await fs.promises.unlink(authTokenFile()); } catch { /* already gone */ }
  return true;
});
/* Renderer finished flushing its pending save during close:
 * wait for the write queue to drain, then let the window close. */
ipcMain.handle('app:flush-save-done', async () => {
  await getDataStore().flush();
  if (win && !win.isDestroyed()) win.destroy();
  return true;
});

async function saveBinary(dir, fileName, bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (arr.length > fileImport.MAX_AUDIO_BYTES) throw new Error('File is too large (80 MB limit).');
  await fs.promises.mkdir(dir, { recursive: true });
  const storedName = Date.now().toString(36) + '-' + sanitizeFileName(fileName);
  await fs.promises.writeFile(path.join(dir, storedName), Buffer.from(arr));
  return storedName;
}
async function readBinary(dir, storedName) {
  const safe = sanitizeFileName(storedName);
  const buf = await fs.promises.readFile(path.join(dir, safe));
  return new Uint8Array(buf);
}

ipcMain.handle('audio:save', (_e, fileName, bytes) => saveBinary(audioDir(), fileName, bytes));
ipcMain.handle('audio:read', (_e, storedName) => readBinary(audioDir(), storedName));
ipcMain.handle('background:save', (_e, fileName, bytes) => saveBinary(bgDir(), fileName, bytes));
ipcMain.handle('background:read', (_e, storedName) => readBinary(bgDir(), storedName));

ipcMain.handle('file:export', async (_e, fileName, content) => {
  const result = await dialog.showSaveDialog(win, {
    defaultPath: sanitizeFileName(fileName),
    filters: [
      { name: config.APP_NAME + ' beatmap', extensions: ['biasbeat'] },
      { name: 'Legacy JSON beatmap', extensions: ['json'] }
    ]
  });
  if (result.canceled || !result.filePath) return null;
  await fs.promises.writeFile(result.filePath, String(content), 'utf8');
  return result.filePath;
});

/* Multi-select import dialog: beatmaps and/or songs, read in main and
 * delivered in the same shape as OS-opened files. */
ipcMain.handle('file:import', async () => {
  const result = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Beatmaps, packages and songs', extensions: ['biasbeat', 'biasbeatset', 'osz', 'qp', 'osu', 'qua', 'json', 'mp3', 'ogg', 'wav', 'm4a', 'flac'] },
      { name: 'Map packages (charts + song)', extensions: ['biasbeatset', 'osz', 'qp'] },
      { name: 'Beatmap files', extensions: ['biasbeat', 'osu', 'qua', 'json'] },
      { name: 'Song files', extensions: ['mp3', 'ogg', 'wav', 'm4a', 'flac'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (result.canceled || !result.filePaths.length) return null;
  const files = [];
  const errors = [];
  for (const p of result.filePaths) {
    const item = await readOpenedFile(p);
    if (item.error) errors.push(item);
    else files.push(item);
  }
  return { files, errors };
});

ipcMain.handle('file:export-binary', async (_e, fileName, bytes) => {
  const result = await dialog.showSaveDialog(win, {
    defaultPath: sanitizeFileName(fileName),
    filters: [{ name: config.APP_NAME + ' map package', extensions: ['biasbeatset'] }]
  });
  if (result.canceled || !result.filePath) return null;
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  await fs.promises.writeFile(result.filePath, Buffer.from(arr));
  return result.filePath;
});

ipcMain.handle('renderer:ready', () => {
  rendererReady = true;
  flushPendingOpenFiles();
  sendUpdateState();
  return true;
});

ipcMain.handle('window:fullscreen', () => {
  if (win) win.setFullScreen(!win.isFullScreen());
  return win ? win.isFullScreen() : false;
});
ipcMain.handle('window:set-fullscreen', (_e, on) => {
  if (win) win.setFullScreen(!!on);
  return win ? win.isFullScreen() : false;
});
/* Shorts / portrait window presets. 'shorts' = native 1080x1920
 * content (the frame OBS/TikTok want; on a 1080p landscape monitor
 * the window extends past the display but window capture still
 * grabs the full surface), 'fit' = tallest 9:16 that fits the
 * work area, 'landscape' = restore the pre-Shorts bounds. */
let preShortsBounds = null;
ipcMain.handle('window:set-portrait', (_e, mode) => {
  if (!win || win.isDestroyed()) return null;
  // Shorts is admin-only, never public: portrait presets require
  // an admin build (build-time flag) + admin channel on.
  // 'landscape' (restore) is always allowed.
  if (mode !== 'landscape' &&
      !logic.shortsFeatureEnabled(config.ADMIN_BUILD, adminTestChannel)) {
    return null;
  }
  if (win.isFullScreen()) win.setFullScreen(false);
  if (win.isMaximized()) win.unmaximize();
  const work = screen.getDisplayMatching(win.getBounds()).workArea;
  if (mode === 'landscape') {
    win.setMinimumSize(980, 620);
    if (preShortsBounds) win.setBounds(preShortsBounds);
    else win.setContentSize(1360, 860);
    preShortsBounds = null;
  } else {
    if (!preShortsBounds) preShortsBounds = win.getBounds();
    win.setMinimumSize(360, 640);
    let w = logic.SHORTS_WIDTH, h = logic.SHORTS_HEIGHT;
    if (mode === 'fit') {
      h = Math.min(h, work.height);
      w = Math.round(h * 9 / 16);
      if (w > work.width) { w = work.width; h = Math.round(w * 16 / 9); }
    }
    win.setContentSize(w, h);
    const b = win.getBounds();
    win.setPosition(
      Math.round(work.x + Math.max(0, (work.width - b.width) / 2)),
      work.y);
  }
  const [cw, ch] = win.getContentSize();
  return { mode, contentWidth: cw, contentHeight: ch,
    bounds: win.getBounds() };
});
ipcMain.handle('app:open-user-data', async () => {
  await fs.promises.mkdir(dataDir(), { recursive: true });
  const err = await shell.openPath(dataDir());
  return err || true;
});
ipcMain.handle('app:open-library', async (_e, libraryPath) => {
  // Allowlisted external links only: library root + register page.
  const allowed = ['/', '/register'];
  const suffix = allowed.includes(libraryPath) ? libraryPath : '/';
  await shell.openExternal(config.LIBRARY_URL + (suffix === '/' ? '' : suffix));
  return true;
});
ipcMain.handle('update:set-auto-check', (_e, on) => {
  autoCheckUpdates = !!on;
  return autoCheckUpdates;
});
ipcMain.handle('update:set-admin-channel', (_e, on) => {
  // Public builds refuse the admin channel outright (toggle is
  // hidden there; this is the main-process backstop) and stay on
  // the stable updater config.
  adminTestChannel = config.ADMIN_BUILD === true && !!on;
  if (autoUpdater) applyUpdateChannel(autoUpdater);
  return adminTestChannel;
});
ipcMain.handle('settings:export', async (_e, content) => {
  const result = await dialog.showSaveDialog(win, {
    defaultPath: 'bias-beat-settings.json',
    filters: [{ name: 'Bias Beat settings', extensions: ['json'] }]
  });
  if (result.canceled || !result.filePath) return null;
  await fs.promises.writeFile(result.filePath, String(content), 'utf8');
  return result.filePath;
});
ipcMain.handle('settings:import', async () => {
  const result = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Bias Beat settings', extensions: ['json'] }]
  });
  if (result.canceled || !result.filePaths.length) return null;
  const stat = await fs.promises.stat(result.filePaths[0]);
  if (stat.size > 12 * 1024 * 1024) throw new Error('Settings file is too large.');
  return fs.promises.readFile(result.filePaths[0], 'utf8');
});
/* Skin export/import: JSON with embedded PNG data URLs, size-capped
 * in the renderer (core/skin.js) and again here. */
ipcMain.handle('skin:export', async (_e, fileName, content) => {
  const text = String(content || '');
  if (text.length > 10 * 1024 * 1024) throw new Error('Skin is too large to export.');
  const result = await dialog.showSaveDialog(win, {
    defaultPath: sanitizeFileName(fileName || 'skin.biasbeat-skin.json'),
    filters: [{ name: config.APP_NAME + ' skin', extensions: ['json'] }]
  });
  if (result.canceled || !result.filePath) return null;
  await fs.promises.writeFile(result.filePath, text, 'utf8');
  return result.filePath;
});
ipcMain.handle('skin:import', async () => {
  const result = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: config.APP_NAME + ' skin', extensions: ['json'] }]
  });
  if (result.canceled || !result.filePaths.length) return null;
  const stat = await fs.promises.stat(result.filePaths[0]);
  if (stat.size > 10 * 1024 * 1024) throw new Error('Skin file is too large.');
  return fs.promises.readFile(result.filePaths[0], 'utf8');
});
ipcMain.handle('app:info', () => ({
  name: config.APP_NAME, userData: dataDir(), version: app.getVersion(),
  packaged: app.isPackaged, updateState, appliedFpsCap, adminTestChannel,
  smoke: !!process.env.BIASBEAT_SMOKE
}));
/* Relaunch so a changed FPS cap's Chromium switches take effect.
 * Renderer flushes its save first; drain the write queue here too. */
ipcMain.handle('app:relaunch', async () => {
  await getDataStore().flush();
  app.relaunch(app.isPackaged ? undefined : { args: process.argv.slice(1) });
  app.exit(0);
  return true;
});

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    createWindow();
    // v1.7.3: updater require + network check deferred well past
    // first paint (was 4s, competing with cover/preview loads).
    if (!process.env.BIASBEAT_SMOKE) {
      setTimeout(() => { if (autoCheckUpdates) checkForUpdates(); }, 20000);
    }
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
